#!/usr/bin/env bash
set -euo pipefail

# A developer's ~/.curlrc can turn on `location` (follow redirects), rewrite
# the User-Agent, or inject a proxy. Any of those change what this gate
# observes: with redirects followed, `--write-out '%{http_code}'` reports the
# LAST hop instead of the 301 the retired-URL assertion is checking, and the
# gate fails on a Worker that behaves correctly. curl honours `-q` only as its
# FIRST argument, so it cannot be appended to an existing invocation — hence
# the wrapper, which every call below goes through.
curl() { command curl -q "$@"; }

# The build speaks the store's configured language (store.config.ts `locale`), so
# UI text these checks look for comes from the same catalog, HTML-escaped the way
# the page renders it.
ui_text() {
  node --experimental-strip-types --no-warnings --input-type=module -e '
    const root = process.cwd();
    const { storeOverrides } = await import(`${root}/src/store.config.ts`);
    const { createI18n, resolveLocale, escapeHtml } = await import(`${root}/src/i18n/core.ts`);
    process.stdout.write(escapeHtml(createI18n(resolveLocale(storeOverrides.locale)).t(process.argv[1])));
  ' "$1"
}

# Clean-room D1 integration gate: use an isolated Miniflare state directory so
# neither a developer's normal local database nor production can be touched.
state_dir="$(mktemp -d "${TMPDIR:-/tmp}/minshop-d1-integration.XXXXXX")"
worker_log="$state_dir/worker.log"
worker_pid=""
test_port="${D1_TEST_PORT:-8791}"

cleanup() {
  if [[ -n "$worker_pid" ]] && kill -0 "$worker_pid" 2>/dev/null; then
    kill "$worker_pid" 2>/dev/null || true
    wait "$worker_pid" 2>/dev/null || true
  fi
  rm -rf "$state_dir"
}
trap cleanup EXIT INT TERM

npx wrangler d1 migrations apply DB --local --persist-to "$state_dir" >/dev/null
npx wrangler d1 execute DB --local --persist-to "$state_dir" --file ./seed.sql >/dev/null
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "INSERT INTO settings (key, value) VALUES ('setup_complete', '1');" >/dev/null
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 30) INSERT INTO products (name, slug, description, price_cents, stock) SELECT 'Pagination Item ' || n, 'pagination-item-' || n, 'pagination fixture', 1000 + n, 10 FROM seq;" >/dev/null
# Rename an active product: the trigger records its old slug, and the public
# route must 301 the old URL to the current one.
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "INSERT INTO products (name, slug, description, price_cents, stock, active) VALUES ('Alias Fixture', 'alias-old', 'alias fixture', 100, 5, 1); UPDATE products SET slug = 'alias-new' WHERE slug = 'alias-old';" >/dev/null
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "INSERT INTO categories (name, slug) VALUES ('Apparel', 'apparel'); INSERT INTO categories (name, slug, robots_index) VALUES ('Hidden', 'hidden', 0); INSERT INTO categories (name, slug) VALUES ('Alias Category', 'alias-cat-old'); UPDATE categories SET slug = 'alias-cat-new' WHERE slug = 'alias-cat-old'; INSERT INTO product_categories (product_id, category_id) SELECT p.id, c.id FROM products p, categories c WHERE p.slug = 'sample-tee' AND c.slug = 'apparel';" >/dev/null
image_bucket="$(node -e '
  const config = require("node:fs").readFileSync("wrangler.jsonc", "utf8");
  const match = config.match(/"binding"\s*:\s*"BUCKET"[\s\S]*?"bucket_name"\s*:\s*"([^"]+)"/);
  if (!match) throw new Error("BUCKET binding is missing a bucket_name");
  process.stdout.write(match[1]);
')"
files_bucket="$(node -e '
  const config = require("node:fs").readFileSync("wrangler.jsonc", "utf8");
  const match = config.match(/"binding"\s*:\s*"FILES"[\s\S]*?"bucket_name"\s*:\s*"([^"]+)"/);
  if (!match) throw new Error("FILES binding is missing a bucket_name");
  process.stdout.write(match[1]);
')"
npx wrangler r2 object put "$image_bucket/media/cache-header-fixture.svg" \
  --local --persist-to "$state_dir" --file public/favicon.svg \
  --content-type image/svg+xml >/dev/null
npx wrangler r2 object put "$files_bucket/deliverables/integration/guide.txt" \
  --local --persist-to "$state_dir" --file README.md \
  --content-type text/plain --cache-control 'private, no-store' >/dev/null
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "UPDATE products SET file_key = 'deliverables/integration/guide.txt', file_name = 'integration-guide.txt', file_mime = 'text/plain', file_size_bytes = 1 WHERE slug = 'sample-tee';" >/dev/null
# Fixture rows need valid public_ids (hex ⊂ the Crockford alphabet) — the
# public serializers refuse rows without one.
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "UPDATE products SET public_id = 'prod_' || lower(substr(hex(randomblob(10)),1,10)) WHERE public_id IS NULL; UPDATE categories SET public_id = 'cat_' || lower(substr(hex(randomblob(10)),1,10)) WHERE public_id IS NULL;" >/dev/null

index_rows="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_orders_created', 'idx_orders_email_created', 'idx_products_active_created') ORDER BY name;")"
for index_name in idx_orders_created idx_orders_email_created idx_products_active_created; do
  if [[ "$index_rows" != *"$index_name"* ]]; then
    echo "D1 integration failed: missing query index $index_name" >&2
    exit 1
  fi
done

# The production build's generated Worker must resolve the same D1 binding. Boot
# it against the isolated state and exercise the public catalog end-to-end.
# Observability capture (on by default since wrangler 4.118) adds collector/tail
# services to the dev proxy; with it on, the proxy intermittently answered a
# request with its own bare 500 without ever invoking the Worker.
export X_LOCAL_OBSERVABILITY=false
npx wrangler dev \
  --config dist/server/wrangler.json \
  --persist-to "$state_dir" \
  --var CANONICAL_ORIGIN:https://canonical.example \
  --var AUTH_SECRET:integration-auth-secret \
  --var SECRETS_KEK:integration-secrets-kek \
  --ip 127.0.0.1 \
  --port "$test_port" >"$worker_log" 2>&1 &
worker_pid="$!"

# Every curl is bounded with --max-time. The readiness loop below bounds RETRIES,
# not individual requests: if wrangler accepts the connection and then never
# responds — which a cold CI runner can produce — an unbounded curl blocks
# forever, the liveness probe keeps passing because the process still exists,
# and the job dies at its 15-minute limit having printed nothing. A bound turns
# that into a fast, legible failure with the worker log attached.
catalog=""
for _ in {1..40}; do
  if catalog="$(curl --max-time 30 --fail --silent --show-error "http://127.0.0.1:$test_port/api/products?limit=1" 2>/dev/null)"; then
    break
  fi
  if ! kill -0 "$worker_pid" 2>/dev/null; then
    sed -n '1,160p' "$worker_log" >&2
    exit 1
  fi
  sleep 0.25
done

if [[ -z "$catalog" ]]; then
  sed -n '1,160p' "$worker_log" >&2
  echo "D1 integration failed: Worker did not become ready" >&2
  exit 1
fi

node -e '
  const body = JSON.parse(process.argv[1]);
  if (!Number.isInteger(body.total) || body.total < 1) throw new Error("seeded product total missing");
  if (!Array.isArray(body.products) || body.products.length !== 1) throw new Error("catalog did not read D1");
  if (!body.products[0].slug || !Number.isInteger(body.products[0].price?.cents)) {
    throw new Error("catalog product shape is invalid");
  }
  if (!body.products[0].url?.startsWith("https://canonical.example/products/")) {
    throw new Error("catalog product URL did not use CANONICAL_ORIGIN");
  }
  if (!body.products[0].image?.startsWith("https://canonical.example/")) {
    throw new Error("catalog image URL did not use CANONICAL_ORIGIN");
  }
' "$catalog"

# Search pagination must operate at the FTS query, not slice a fixed-size result.
search_page="$(curl --max-time 30 --fail --silent --show-error \
  "http://127.0.0.1:$test_port/api/products?q=pagination&limit=10&offset=10")"
node -e '
  const body = JSON.parse(process.argv[1]);
  if (body.total !== 30) throw new Error(`expected 30 search matches, got ${body.total}`);
  if (body.limit !== 10 || body.offset !== 10) throw new Error("search page metadata is wrong");
  if (!Array.isArray(body.products) || body.products.length !== 10) {
    throw new Error("search page did not return the requested window");
  }
' "$search_page"

# Catalog list serialization should fetch categories in bulk and preserve them.
sample_page="$(curl --max-time 30 --fail --silent --show-error \
  "http://127.0.0.1:$test_port/api/products?q=sample&limit=2")"
node -e '
  const body = JSON.parse(process.argv[1]);
  const tee = body.products.find((p) => p.slug === "sample-tee");
  if (!tee || !tee.categories.includes("Apparel")) {
    throw new Error("catalog list did not include the product category");
  }
' "$sample_page"
sample_id="$(node -e '
  const body = JSON.parse(process.argv[1]);
  const tee = body.products.find((p) => p.slug === "sample-tee");
  if (!tee?.id) process.exit(1);
  process.stdout.write(String(tee.id));
' "$sample_page")"

# Selective member access hides gated products from listings; checkout and
# /express must refuse them too, or the hidden product is still purchasable and
# /express still leaks its name and price. The cart below is filled while the
# product is still public: the gate must run on the RESOLVED lines, so a cookie
# written before the gate cannot smuggle a members-only line through.
gated_cart_jar="$state_dir/gated-cart-cookies.txt"
gated_add_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  --cookie-jar "$gated_cart_jar" \
  -H 'content-type: application/x-www-form-urlencoded' \
  -H "origin: http://127.0.0.1:$test_port" \
  -H 'x-partial: 1' \
  --data "_action=add&product_id=$sample_id" \
  "http://127.0.0.1:$test_port/api/cart")"
if [[ "$gated_add_status" != "204" ]]; then
  echo "D1 integration failed: pre-gate add-to-cart returned HTTP $gated_add_status" >&2
  exit 1
fi

npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "INSERT OR REPLACE INTO settings (key, value) VALUES ('member_access_mode', 'selective'); UPDATE products SET members_only = 1 WHERE slug = 'sample-tee';" >/dev/null

reservation_count() {
  npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
    --command "SELECT COUNT(*) AS n FROM checkout_reservations;" |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s)[0].results[0].n)))'
}
reservations_before="$(reservation_count)"
gated_checkout_body="$state_dir/gated-checkout.html"
gated_checkout="$(curl --max-time 30 --silent --output "$gated_checkout_body" \
  --write-out '%{http_code} %{redirect_url}' \
  "http://127.0.0.1:$test_port/checkout?method=demo&product_id=$sample_id")"
if [[ "$gated_checkout" != "303 http://127.0.0.1:$test_port/login?next=%2Fcheckout" ]]; then
  echo "D1 integration failed: gated buy-now checkout did not redirect to member login (got '$gated_checkout')" >&2
  exit 1
fi
reservations_after="$(reservation_count)"
if [[ "$reservations_after" != "$reservations_before" ]]; then
  echo "D1 integration failed: gated checkout created a reservation ($reservations_before -> $reservations_after)" >&2
  exit 1
fi

gated_express_body="$state_dir/gated-express.html"
gated_express="$(curl --max-time 30 --silent --output "$gated_express_body" \
  --write-out '%{http_code} %{redirect_url}' \
  "http://127.0.0.1:$test_port/express?product_id=$sample_id")"
if [[ "$gated_express" != "303 http://127.0.0.1:$test_port/login?next="* ]]; then
  echo "D1 integration failed: gated /express did not redirect to member login (got '$gated_express')" >&2
  exit 1
fi
if grep -qF 'Sample Tee' "$gated_express_body"; then
  echo "D1 integration failed: gated /express leaked the product name" >&2
  exit 1
fi

gated_cart_checkout="$(curl --max-time 30 --silent --output /dev/null \
  --cookie "$gated_cart_jar" \
  --write-out '%{http_code} %{redirect_url}' \
  "http://127.0.0.1:$test_port/checkout?method=demo")"
if [[ "$gated_cart_checkout" != "303 http://127.0.0.1:$test_port/login?next=%2Fcheckout" ]]; then
  echo "D1 integration failed: gated cart checkout did not redirect to member login (got '$gated_cart_checkout')" >&2
  exit 1
fi

# The cart page and drawer are the other display paths for the same cookie.
gated_cart_page="$state_dir/gated-cart-page.html"
gated_cart_page_result="$(curl --max-time 30 --silent --output "$gated_cart_page" \
  --cookie "$gated_cart_jar" \
  --write-out '%{http_code} %{redirect_url}' \
  "http://127.0.0.1:$test_port/cart")"
if [[ "$gated_cart_page_result" != "303 http://127.0.0.1:$test_port/login?next=%2Fcart" ]]; then
  echo "D1 integration failed: gated /cart did not redirect to member login (got '$gated_cart_page_result')" >&2
  exit 1
fi
gated_cart_partial="$state_dir/gated-cart-partial.html"
gated_cart_partial_result="$(curl --max-time 30 --silent --output "$gated_cart_partial" \
  --cookie "$gated_cart_jar" \
  --write-out '%{http_code}' \
  "http://127.0.0.1:$test_port/partials/cart")"
if [[ "$gated_cart_partial_result" != "200" ]]; then
  echo "D1 integration failed: gated cart drawer returned HTTP $gated_cart_partial_result" >&2
  exit 1
fi
if grep -qF 'Sample Tee' "$gated_cart_page" || grep -qF 'Sample Tee' "$gated_cart_partial"; then
  echo "D1 integration failed: gated cart display leaked the product name" >&2
  exit 1
fi
if ! grep -qF 'data-cart-count="0"' "$gated_cart_partial"; then
  echo "D1 integration failed: gated cart drawer count was not filtered" >&2
  exit 1
fi

# Restore so the real demo checkout below still buys the public product.
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "DELETE FROM settings WHERE key = 'member_access_mode'; UPDATE products SET members_only = 0 WHERE slug = 'sample-tee';" >/dev/null

# Checkout form bodies are bounded before parsing. An oversized urlencoded body
# must get 413 on both pages and the endpoint; multipart must be refused with
# 415 (these forms carry only text, so there is nothing to stream-parse); and
# ordinary urlencoded fields must still reach the handlers.
oversized_form="$state_dir/oversized-form.txt"
{
  printf 'email='
  head -c 70000 /dev/zero | tr '\0' 'a'
} >"$oversized_form"

for path in /checkout /express /api/checkout; do
  oversized_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
    -H 'content-type: application/x-www-form-urlencoded' \
    -H "origin: http://127.0.0.1:$test_port" \
    --data-binary "@$oversized_form" \
    "http://127.0.0.1:$test_port$path")"
  if [[ "$oversized_status" != "413" ]]; then
    echo "D1 integration failed: oversized form POST $path returned HTTP $oversized_status (expected 413)" >&2
    exit 1
  fi
done

multipart_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  -H "origin: http://127.0.0.1:$test_port" \
  -F 'email=integration@example.com' \
  "http://127.0.0.1:$test_port/checkout")"
if [[ "$multipart_status" != "415" ]]; then
  echo "D1 integration failed: multipart form POST /checkout returned HTTP $multipart_status (expected 415)" >&2
  exit 1
fi

normal_checkout_body="$state_dir/normal-checkout.html"
normal_checkout_status="$(curl --max-time 30 --silent --output "$normal_checkout_body" --write-out '%{http_code}' \
  -H 'content-type: application/x-www-form-urlencoded' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data "method=demo&product_id=$sample_id" \
  "http://127.0.0.1:$test_port/checkout")"
if [[ "$normal_checkout_status" != "200" ]] || ! grep -qF 'name="line1"' "$normal_checkout_body"; then
  echo "D1 integration failed: normal urlencoded /checkout POST returned HTTP $normal_checkout_status" >&2
  exit 1
fi

normal_express_body="$state_dir/normal-express.html"
normal_express_status="$(curl --max-time 30 --silent --output "$normal_express_body" --write-out '%{http_code}' \
  -H 'content-type: application/x-www-form-urlencoded' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data "product_id=$sample_id" \
  "http://127.0.0.1:$test_port/express")"
if [[ "$normal_express_status" != "200" ]] || ! grep -qF 'Sample Tee' "$normal_express_body"; then
  echo "D1 integration failed: normal urlencoded /express POST returned HTTP $normal_express_status" >&2
  exit 1
fi

normal_api_result="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code} %{redirect_url}' \
  -H 'content-type: application/x-www-form-urlencoded' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data "method=demo&product_id=$sample_id" \
  "http://127.0.0.1:$test_port/api/checkout")"
if [[ "$normal_api_result" != "303 http://127.0.0.1:$test_port/checkout?method=demo&product_id=$sample_id" ]]; then
  echo "D1 integration failed: normal urlencoded /api/checkout POST returned '$normal_api_result'" >&2
  exit 1
fi

# Buy-now for a product that sells by variant must require a REAL variant: a
# missing or forged variant_id would otherwise check out at the base price.
# Give the fixture its own product row and variant (valid public IDs) so the
# sample-tee demo below is untouched; remove both once the checks are done.
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "INSERT INTO products (name, slug, description, price_cents, stock, variant_label, public_id) VALUES ('Variant Fixture', 'variant-fixture', 'variant fixture', 1800, 5, 'Size', 'prod_000000000a'); INSERT INTO product_variants (product_id, label, price_cents, stock, public_id) SELECT id, 'Small', 1900, 4, 'var_000000000b' FROM products WHERE slug = 'variant-fixture';" >/dev/null
variant_product_id="prod_000000000a"
variant_id="var_000000000b"
variant_error="$(node --experimental-strip-types --no-warnings --input-type=module -e '
  const root = process.cwd();
  const { storeOverrides } = await import(`${root}/src/store.config.ts`);
  const { createI18n, resolveLocale } = await import(`${root}/src/i18n/core.ts`);
  const i18n = createI18n(resolveLocale(storeOverrides.locale));
  process.stdout.write(encodeURIComponent(i18n.t("checkout.error.chooseVariant", { label: "Size" })));
')"
variant_redirect="303 http://127.0.0.1:$test_port/products/variant-fixture?error=$variant_error"
reservations_before="$(reservation_count)"
for variant_query in "" "&variant_id=var_000000000c"; do
  variant_checkout="$(curl --max-time 30 --silent --output /dev/null \
    --write-out '%{http_code} %{redirect_url}' \
    "http://127.0.0.1:$test_port/checkout?method=demo&product_id=$variant_product_id$variant_query")"
  if [[ "$variant_checkout" != "$variant_redirect" ]]; then
    echo "D1 integration failed: buy-now '${variant_query:-without a variant}' did not redirect to the product page (got '$variant_checkout')" >&2
    exit 1
  fi
done
reservations_after="$(reservation_count)"
if [[ "$reservations_after" != "$reservations_before" ]]; then
  echo "D1 integration failed: variantless buy-now created a reservation ($reservations_before -> $reservations_after)" >&2
  exit 1
fi
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "DELETE FROM product_variants WHERE public_id = '$variant_id'; DELETE FROM products WHERE public_id = '$variant_product_id';" >/dev/null

# The media library must exist and already contain every product image key, so
# existing uploads are manageable without moving a single R2 object.
media_rows="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('media','pages','page_media') ORDER BY name;")"
for table in media page_media pages; do
  if [[ "$media_rows" != *"$table"* ]]; then
    echo "D1 integration failed: missing table $table" >&2
    exit 1
  fi
done

# Shipments are the fulfillment authority; the label tables must point at the
# local shipment, not back at the order, and keep the provider id separately.
shipment_rows="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('shipments','shipment_items') ORDER BY name;")"
for table in shipment_items shipments; do
  if [[ "$shipment_rows" != *"$table"* ]]; then
    echo "D1 integration failed: missing table $table" >&2
    exit 1
  fi
done
label_columns="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
  --command "SELECT COUNT(*) AS n FROM pragma_table_info('shipping_labels') WHERE name IN ('shipment_id','provider_shipment_id');" |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s)[0].results[0].n)))')"
if [[ "$label_columns" != "2" ]]; then
  echo "D1 integration failed: shipping_labels lost its shipment/provider id columns" >&2
  exit 1
fi

backfill="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "SELECT COUNT(*) AS missing FROM (SELECT image_key FROM product_images UNION SELECT image_key FROM products WHERE image_key IS NOT NULL AND image_key != '') refs LEFT JOIN media m ON m.image_key = refs.image_key WHERE m.id IS NULL;")"
if [[ "$backfill" != *"0"* ]]; then
  echo "D1 integration failed: product image keys missing from media" >&2
  exit 1
fi

# The public catalog routes are plural, and the retired singular URLs keep
# permanently redirecting so previously indexed links and sitemaps survive.
for pair in "product/sample-tee:/products/sample-tee" "category/apparel:/categories/apparel"; do
  old_path="${pair%%:*}"
  expected="${pair##*:}"
  redirect="$(curl --max-time 30 --silent --output /dev/null \
    --write-out '%{http_code} %{redirect_url}' \
    "http://127.0.0.1:$test_port/$old_path?sort=price")"
  if [[ "$redirect" != "301 http://127.0.0.1:$test_port$expected?sort=price" ]]; then
    echo "D1 integration failed: /$old_path did not redirect to $expected (got $redirect)" >&2
    exit 1
  fi
done

for path in /products/sample-tee /categories/apparel; do
  status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
    "http://127.0.0.1:$test_port$path")"
  if [[ "$status" != "200" ]]; then
    echo "D1 integration failed: $path returned $status" >&2
    exit 1
  fi
done

alias_redirect="$(curl --max-time 30 --silent --output /dev/null \
  --write-out '%{http_code} %{redirect_url}' \
  "http://127.0.0.1:$test_port/products/alias-old?sort=price")"
if [[ "$alias_redirect" != "301 http://127.0.0.1:$test_port/products/alias-new?sort=price" ]]; then
  echo "D1 integration failed: old product slug did not redirect to the current slug (got $alias_redirect)" >&2
  exit 1
fi
alias_cat_redirect="$(curl --max-time 30 --silent --output /dev/null \
  --write-out '%{http_code} %{redirect_url}' \
  "http://127.0.0.1:$test_port/categories/alias-cat-old?sort=name")"
if [[ "$alias_cat_redirect" != "301 http://127.0.0.1:$test_port/categories/alias-cat-new?sort=name" ]]; then
  echo "D1 integration failed: old category slug did not redirect to the current slug (got $alias_cat_redirect)" >&2
  exit 1
fi

hidden_body="$(curl --max-time 30 --silent "http://127.0.0.1:$test_port/categories/hidden")"
if [[ "$hidden_body" != *'name="robots" content="noindex"'* ]]; then
  echo "D1 integration failed: noindex category did not emit a robots noindex meta" >&2
  exit 1
fi
sitemap_body="$(curl --max-time 30 --silent "http://127.0.0.1:$test_port/sitemap.xml")"
if [[ "$sitemap_body" == *"/categories/hidden"* ]]; then
  echo "D1 integration failed: noindex category was listed in the sitemap" >&2
  exit 1
fi
llms_body="$(curl --max-time 30 --silent "http://127.0.0.1:$test_port/llms.txt")"
if [[ "$llms_body" == *"/categories/hidden"* ]]; then
  echo "D1 integration failed: noindex category was listed in llms.txt" >&2
  exit 1
fi

# Merchant-authored pages: published ones are public and discoverable, drafts are
# neither. Seeded directly because the integration harness has no admin session.
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "INSERT INTO pages (title, slug, body_markdown, published) VALUES ('Shipping Info', 'shipping', '## Shipping\n\nWe ship worldwide.', 1), ('Secret Draft', 'secret-draft', 'Not ready.', 0);" >/dev/null

# Navigation is explicit now: publishing a page no longer puts it in the footer
# by itself. The migration's seed only backfills pages that existed when it ran,
# and these were created after it, so link them the way a merchant would.
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "INSERT INTO menu_items (location, target_type, target_id, position) SELECT 'footer', 'page', id, 0 FROM pages WHERE slug = 'shipping';" >/dev/null

page_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  "http://127.0.0.1:$test_port/pages/shipping")"
if [[ "$page_status" != "200" ]]; then
  echo "D1 integration failed: published page returned $page_status" >&2
  exit 1
fi

page_body="$(curl --max-time 30 --fail --silent --show-error "http://127.0.0.1:$test_port/pages/shipping")"
if [[ "$page_body" != *"We ship worldwide."* ]]; then
  echo "D1 integration failed: published page did not render its Markdown" >&2
  exit 1
fi

# Workers Caching runs before the Worker and heuristically stores headerless
# responses. Crawl every GET/HEAD route class so only known public responses can
# ever leave with a shared directive; redirects, errors, and private routes must
# also be explicit.

# Restart the wrangler dev worker when the dev proxy reports the upstream as
# unreachable. State (D1 + R2) lives in $state_dir, so a restart is safe.
# Append to the log instead of truncating it: the previous failure is the
# evidence we need if the fresh worker also fails.
restart_worker() {
  echo "  (restarting wrangler dev — upstream became unreachable)" >&2
  if [[ -n "$worker_pid" ]] && kill -0 "$worker_pid" 2>/dev/null; then
    kill "$worker_pid" 2>/dev/null || true
    wait "$worker_pid" 2>/dev/null || true
  fi
  sleep 2
  echo "--- restarting wrangler dev at $(date -u +%H:%M:%S) ---" >>"$worker_log"
  npx wrangler dev \
    --config dist/server/wrangler.json \
    --persist-to "$state_dir" \
    --var CANONICAL_ORIGIN:https://canonical.example \
    --var AUTH_SECRET:integration-auth-secret \
    --ip 127.0.0.1 \
    --port "$test_port" >>"$worker_log" 2>&1 &
  worker_pid="$!"
  local i ready_status
  for i in $(seq 1 60); do
    ready_status="$(curl --max-time 5 --silent --output /dev/null --write-out '%{http_code}' \
      "http://127.0.0.1:$test_port/" 2>/dev/null)"
    if [[ "$ready_status" == "200" ]]; then
      return 0
    fi
    sleep 1
  done
  return 1
}

assert_cache_control() {
  local path="$1"
  local expected="$2"
  local method="${3:-GET}"
  local headers="$state_dir/cache-headers.txt"
  local body="$state_dir/cache-body.txt"

  local status curl_rc attempt last_restart=0
  for attempt in 1 2 3 4 5 6; do
    if [[ "$method" == "HEAD" ]]; then
      status="$(curl --max-time 30 --silent --head --output /dev/null --dump-header "$headers" \
        --write-out '%{http_code}' \
        "http://127.0.0.1:$test_port$path")" && curl_rc=0 || curl_rc=$?
      : >"$body"
    else
      status="$(curl --max-time 30 --silent --output "$body" --dump-header "$headers" \
        --write-out '%{http_code}' \
        "http://127.0.0.1:$test_port$path")" && curl_rc=0 || curl_rc=$?
    fi

    # Retry only wrangler-dev transport artifacts, never a genuine app error.
    # The app never emits 502/503/504 (those are the dev proxy), and a 500 is
    # retried only when its body carries a known transport signature.
    local transport_flake=0
    if [[ "$curl_rc" != 0 ]]; then
      transport_flake=1
    elif [[ "$status" =~ ^(502|503|504)$ ]]; then
      transport_flake=1
    elif [[ "$status" == "500" ]] && grep -Eq 'Network connection lost|upstream connect failed|os error|connection refused|ECONNREFUSED' "$body" 2>/dev/null; then
      transport_flake=1
    fi

    if (( transport_flake )); then
      if (( attempt < 6 )); then
        # Restart at most once per three attempts: a freshly booted worker gets
        # a real chance before we tear it down again.
        if (( attempt - last_restart >= 3 )); then
          echo "  (restarting wrangler dev — transport flake on $method $path: HTTP $status, curl $curl_rc)" >&2
          restart_worker || true
          last_restart="$attempt"
        else
          echo "  (retrying $method $path — wrangler dev transport flake: HTTP $status, curl $curl_rc)" >&2
        fi
        sleep 2
        continue
      fi
    fi
    break
  done

  if [[ "$curl_rc" != 0 ]]; then
    echo "D1 integration failed: $method $path — no response after 6 attempts (curl exit $curl_rc)." >&2
    echo "  A transport failure, not an HTTP status. See the wrangler log below." >&2
    echo "--- last 80 lines of wrangler dev log ---" >&2
    tail -n 80 "$worker_log" >&2
    exit 1
  fi

  local actual
  actual="$(tr -d '\r' <"$headers" | awk 'tolower($0) ~ /^cache-control:/ { sub(/^[^:]+:[[:space:]]*/, ""); print; exit }')"
  if [[ "$actual" != "$expected" ]]; then
    echo "D1 integration failed: $method $path cache-control was '$actual' (expected '$expected'; HTTP status $status, curl exit $curl_rc)" >&2
    echo "--- response headers ---" >&2
    tr -d '\r' <"$headers" >&2
    echo "--- response body (first 500 bytes) ---" >&2
    head -c 500 "$body" >&2; echo >&2
    echo "--- last 80 lines of wrangler dev log ---" >&2
    tail -n 80 "$worker_log" >&2
    exit 1
  fi
}

public_cache='public, max-age=0, s-maxage=600'
private_cache='private, no-store'

for path in \
  / /products /products/sample-tee /categories/apparel '/search?q=sample' \
  /pages/shipping /robots.txt /sitemap.xml /llms.txt \
  /api/products /api/products/sample-tee
do
  assert_cache_control "$path" "$public_cache"
done
assert_cache_control / "$public_cache" HEAD

for path in \
  /cart /checkout /express /payment-setup /partials/cart-count \
  /account /account/login /order/not-a-token /order/not-a-token/status \
  /order/not-a-token/download/itm_k7m2qx8vn6 /pay/not-an-id \
  /admin /api/admin/products /api/internal/cache-purge /api/cart /api/checkout
do
  assert_cache_control "$path" "$private_cache"
done

deploy_purge_headers="$state_dir/deploy-purge-headers.txt"
deploy_purge_status="$(curl --max-time 30 --silent --output /dev/null \
  --dump-header "$deploy_purge_headers" \
  --write-out '%{http_code}' \
  --request POST \
  --header 'content-type: application/json' \
  --header 'authorization: MinshopDeploy invalid' \
  --data '{}' \
  "http://127.0.0.1:$test_port/api/internal/cache-purge")"
if [[ "$deploy_purge_status" != "401" ]]; then
  echo "D1 integration failed: unsigned deploy purge returned $deploy_purge_status" >&2
  exit 1
fi
if ! tr -d '\r' <"$deploy_purge_headers" | grep -qi '^cache-control: private, no-store$'; then
  echo "D1 integration failed: deploy purge response was cacheable" >&2
  exit 1
fi

# The wrangler-dev proxy intermittently drops the FIRST request after a longer
# idle pause (the deploy-purge POST above). Fire a throwaway request to re-warm
# the proxy connection, then settle, so the real assertions below don't eat the
# first drop. A failed warm-up is ignored — it served its purpose either way.
curl --max-time 10 --silent --output /dev/null "http://127.0.0.1:$test_port/" || true
sleep 2

assert_cache_control /product/sample-tee "$public_cache"
assert_cache_control /category/apparel "$public_cache"
assert_cache_control /images/media/cache-header-fixture.svg \
  'public, max-age=31536000, immutable'
assert_cache_control /pages/no-such-page 'no-store'
assert_cache_control /not-a-route "$private_cache"

# Purge metadata follows the same allowlist. Product-bearing responses carry
# narrow product tags in addition to their family tags; private/error responses
# carry none.
# Fetch response headers into $1 for $2 (path). Retries and restarts the worker
# on wrangler-dev transport failures only; returns 0 once any response is
# received (a genuine non-5xx app response is then checked by the caller).
fetch_cache_headers() {
  local out_headers="$1"
  local path="$2"
  local status attempt last_restart=0 curl_rc
  for attempt in 1 2 3 4 5 6; do
    status="$(curl --max-time 30 --silent --output /dev/null --dump-header "$out_headers" \
      --write-out '%{http_code}' "http://127.0.0.1:$test_port$path")" && curl_rc=0 || curl_rc=$?
    local flake=0
    if [[ "$curl_rc" != 0 || "$status" =~ ^(502|503|504)$ ]]; then flake=1; fi
    if (( flake )); then
      if (( attempt < 6 )) && (( attempt - last_restart >= 3 )); then
        echo "  (restarting wrangler dev — transport flake on GET $path: HTTP $status, curl $curl_rc)" >&2
        restart_worker || true
        last_restart="$attempt"
      fi
      sleep 2
      continue
    fi
    return 0
  done
  return 1
}

assert_cache_tags() {
  local path="$1"
  local expected="$2"
  local headers="$state_dir/cache-tag-headers.txt"

  if ! fetch_cache_headers "$headers" "$path"; then
    echo "D1 integration failed: GET $path — no response after retries (worker unreachable)" >&2
    exit 1
  fi

  local actual
  actual="$(tr -d '\r' <"$headers" | awk 'tolower($0) ~ /^cache-tag:/ { sub(/^[^:]+:[[:space:]]*/, ""); print; exit }')"
  if [[ "$actual" != "$expected" ]]; then
    echo "D1 integration failed: GET $path cache-tag was '$actual' (expected '$expected')" >&2
    exit 1
  fi
}

assert_cache_tags_match() {
  local path="$1"
  local expected_pattern="$2"
  local headers="$state_dir/cache-tag-headers.txt"

  if ! fetch_cache_headers "$headers" "$path"; then
    echo "D1 integration failed: GET $path — no response after retries (worker unreachable)" >&2
    exit 1
  fi

  local actual
  actual="$(tr -d '\r' <"$headers" | awk 'tolower($0) ~ /^cache-tag:/ { sub(/^[^:]+:[[:space:]]*/, ""); print; exit }')"
  if [[ ! "$actual" =~ $expected_pattern ]]; then
    echo "D1 integration failed: GET $path cache-tag was '$actual' (expected pattern '$expected_pattern')" >&2
    exit 1
  fi
}

assert_cache_tags /pages/shipping 'catalog,shell'
assert_cache_tags /robots.txt 'catalog,shell'
assert_cache_tags_match /api/products/sample-tee '^catalog,product:prod_[0-9a-z]+$'
assert_cache_tags_match /products/sample-tee '^catalog,product:prod_[0-9a-z]+,shell$'
assert_cache_tags /cart ''
assert_cache_tags /not-a-route ''

# A draft must 404, and must say no-store so a browser or proxy cannot keep
# serving that 404 after the page is published.
draft_headers="$(curl --max-time 30 --silent --include --output /dev/null --write-out '%{http_code}' \
  --dump-header - "http://127.0.0.1:$test_port/pages/secret-draft")"
if [[ "$draft_headers" != *"404"* ]]; then
  echo "D1 integration failed: draft page did not 404" >&2
  exit 1
fi
if [[ "$draft_headers" != *"no-store"* ]]; then
  echo "D1 integration failed: draft 404 is missing cache-control: no-store" >&2
  exit 1
fi

missing_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  "http://127.0.0.1:$test_port/pages/no-such-page")"
if [[ "$missing_status" != "404" ]]; then
  echo "D1 integration failed: unknown page returned $missing_status" >&2
  exit 1
fi

# The footer renders what the merchant put in the menu, and hides a menu item
# whose target stops being published — the draft below is deliberately linked to
# prove the storefront drops it rather than rendering a dead link.
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "INSERT INTO menu_items (location, target_type, target_id, position) SELECT 'footer', 'page', id, 1 FROM pages WHERE slug = 'secret-draft';" >/dev/null

home="$(curl --max-time 30 --fail --silent --show-error "http://127.0.0.1:$test_port/")"
if [[ "$home" != *"/pages/shipping"* ]]; then
  echo "D1 integration failed: menu-linked page missing from the footer" >&2
  exit 1
fi
if [[ "$home" == *"/pages/secret-draft"* ]]; then
  echo "D1 integration failed: draft page leaked into the footer via a menu item" >&2
  exit 1
fi

# Discovery surfaces published pages and hides drafts.
for surface in sitemap.xml llms.txt; do
  body="$(curl --max-time 30 --fail --silent --show-error "http://127.0.0.1:$test_port/$surface")"
  if [[ "$body" != *"/pages/shipping"* ]]; then
    echo "D1 integration failed: published page missing from $surface" >&2
    exit 1
  fi
  if [[ "$body" == *"secret-draft"* ]]; then
    echo "D1 integration failed: draft page leaked into $surface" >&2
    exit 1
  fi
  if [[ "$body" != *"https://canonical.example/"* ]]; then
    echo "D1 integration failed: $surface did not use CANONICAL_ORIGIN" >&2
    exit 1
  fi
done

robots="$(curl --max-time 30 --fail --silent --show-error "http://127.0.0.1:$test_port/robots.txt")"
if [[ "$robots" != *"Sitemap: https://canonical.example/sitemap.xml"* ]]; then
  echo "D1 integration failed: robots.txt did not use CANONICAL_ORIGIN" >&2
  exit 1
fi

# A shopper's cart stays private while the catalog shell remains shared. The
# count fragment reads only the HttpOnly cookie, and the full drawer resolves
# all cart rows through the batched product/variant/extra path.
cookie_jar="$state_dir/cart-cookies.txt"
cart_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  --cookie-jar "$cookie_jar" \
  -H 'content-type: application/x-www-form-urlencoded' \
  -H "origin: http://127.0.0.1:$test_port" \
  -H 'x-partial: 1' \
  --data "_action=add&product_id=$sample_id" \
  "http://127.0.0.1:$test_port/api/cart")"
if [[ "$cart_status" != "204" ]]; then
  echo "D1 integration failed: add-to-cart returned HTTP $cart_status" >&2
  exit 1
fi

cart_count_json="$(curl --max-time 30 --fail --silent --show-error \
  --cookie "$cookie_jar" \
  "http://127.0.0.1:$test_port/partials/cart-count")"
node -e '
  const body = JSON.parse(process.argv[1]);
  if (body.count !== 1) throw new Error(`expected cart count 1, got ${body.count}`);
' "$cart_count_json"

cart_fragment="$(curl --max-time 30 --fail --silent --show-error \
  --cookie "$cookie_jar" \
  "http://127.0.0.1:$test_port/partials/cart")"
if [[ "$cart_fragment" != *"Sample Tee"* ]]; then
  echo "D1 integration failed: private cart fragment did not resolve its product" >&2
  exit 1
fi

storefront_headers="$state_dir/storefront-headers.txt"
storefront_body="$state_dir/storefront.html"
curl --max-time 30 --fail --silent --show-error \
  --cookie "$cookie_jar" \
  --dump-header "$storefront_headers" \
  --output "$storefront_body" \
  "http://127.0.0.1:$test_port/?utm_source=integration"
if ! tr -d '\r' <"$storefront_headers" | grep -qi '^cache-control: public, max-age=0, s-maxage=600$'; then
  echo "D1 integration failed: cookied storefront shell was not cacheable" >&2
  exit 1
fi
if ! grep -q '<link rel="canonical" href="https://canonical.example/"' "$storefront_body"; then
  echo "D1 integration failed: storefront canonical did not use CANONICAL_ORIGIN" >&2
  exit 1
fi
if grep -qF "$(ui_text storefront.header.cart) (1)" "$storefront_body"; then
  echo "D1 integration failed: shared storefront leaked a personalized cart count" >&2
  exit 1
fi

# Exercise a real application write through the binding: demo checkout creates a
# stock reservation + pending payment, settlement atomically writes the paid
# order + items without decrementing twice, and the confirmation page reads that
# committed state back.
stock_before_demo="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
  --command "SELECT stock FROM products WHERE slug = 'sample-tee';" |
  node -e 'let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s)[0].results[0].stock)))')"
checkout="$(curl --max-time 30 --fail --silent --show-error \
  -H 'content-type: application/json' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data '{"items":[{"slug":"sample-tee","quantity":1}],"method":"demo","ship_to":{"email":"integration@example.com","name":"Integration Test","line1":"1 Test St","city":"Testville","postal":"12345","country":"US"}}' \
  "http://127.0.0.1:$test_port/api/checkout")"
status_path="$(node -e 'const b=JSON.parse(process.argv[1]); if (!b.order_status_url) process.exit(1); process.stdout.write(new URL(b.order_status_url).pathname)' "$checkout")"
confirming="$(curl --max-time 30 --fail --silent --show-error -H 'Accept:' "http://127.0.0.1:$test_port$status_path")"
confirming_item_id="$(node -e '
  const b=JSON.parse(process.argv[1]);
  if (b.status !== "confirming") throw new Error(`expected confirming, got ${b.status}`);
  if (!b.items?.[0]?.item_public_id?.startsWith("itm_")) throw new Error("confirming item has no itm_ identity");
  process.stdout.write(b.items[0].item_public_id);
' "$confirming")"
stock_after_demo_hold="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
  --command "SELECT stock FROM products WHERE slug = 'sample-tee';" |
  node -e 'let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s)[0].results[0].stock)))')"
if [[ "$stock_after_demo_hold" -ne $((stock_before_demo - 1)) ]]; then
  echo "D1 integration failed: demo checkout did not reserve one unit of stock" >&2
  exit 1
fi

# In-app rails must be judged on the destination they SUBMIT, not on a preflight
# quote of the first configured zone. Zone 1 here is weight-only (and the seeded
# products carry no weights, so it can serve nothing); the catch-all zone 2 can.
# A demo order shipped to CA must therefore succeed — the pre-fix preflight 422'd
# it against zone 1 before ship_to was even read — while a US order still fails
# with the real missing_weight reason.
two_zone_config='{"schema":2,"revision":1,"enabled":true,"packageWeightGrams":0,"zones":[{"name":"United States","countries":["US"],"rates":[{"label":"By weight","pricing":{"type":"weight","bands":[{"upToGrams":1000,"amountCents":500}]}}],"freeOverCents":null},{"name":"Rest of world","countries":["*"],"rates":[{"label":"International","pricing":{"type":"flat","amountCents":3000}}],"freeOverCents":null}]}'
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "INSERT INTO settings (key, value) VALUES ('shipping_config', '$two_zone_config')" >/dev/null

ca_body="$state_dir/ca-checkout.json"
ca_status="$(curl --max-time 30 --silent --output "$ca_body" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data '{"items":[{"slug":"sample-tee","quantity":1}],"method":"demo","ship_to":{"email":"integration@example.com","name":"Integration Test","line1":"1 Test St","city":"Testville","postal":"12345","country":"CA"}}' \
  "http://127.0.0.1:$test_port/api/checkout")"
if [[ "$ca_status" != "200" ]]; then
  echo "D1 integration failed: catch-all destination refused (HTTP $ca_status): $(cat "$ca_body")" >&2
  exit 1
fi

us_body="$state_dir/us-checkout.json"
us_status="$(curl --max-time 30 --silent --output "$us_body" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data '{"items":[{"slug":"sample-tee","quantity":1}],"method":"demo","ship_to":{"email":"integration@example.com","name":"Integration Test","line1":"1 Test St","city":"Testville","postal":"12345","country":"US"}}' \
  "http://127.0.0.1:$test_port/api/checkout")"
if [[ "$us_status" != "422" ]]; then
  echo "D1 integration failed: weight-only zone with weightless products returned HTTP $us_status (expected 422)" >&2
  exit 1
fi
# The REASON matters: a destination 422 here would mean the zone was never
# matched, not that the missing weight was detected.
node -e '
  const b = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (b.reason !== "missing_weight") throw new Error(`expected reason missing_weight, got ${b.reason}`);
  if (!Array.isArray(b.items) || !b.items.some((i) => i.name === "Sample Tee")) {
    throw new Error("missing_weight response did not name the product");
  }
' "$us_body"

npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "DELETE FROM settings WHERE key = 'shipping_config'" >/dev/null

# Regional zones: a country can have a regional zone plus a country-wide fallback.
# The in-app checkout must require the region, price the matching one, and use the
# fallback for another region. The JSON API is the no-interaction path, so this
# exercises the same quote the browser uses.
regional_config='{"schema":5,"revision":1,"enabled":true,"packageWeightGrams":0,"zones":[{"name":"California","countries":["US"],"regions":["California"],"rates":[{"label":"CA flat","pricing":{"type":"flat","amountCents":700}}],"freeOverCents":null},{"name":"US fallback","countries":["US"],"rates":[{"label":"US flat","pricing":{"type":"flat","amountCents":1200}}],"freeOverCents":null}]}'
npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "INSERT INTO settings (key, value) VALUES ('shipping_config', '$regional_config')" >/dev/null

regional_body="$state_dir/regional-checkout.json"
regional_status="$(curl --max-time 30 --silent --output "$regional_body" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data '{"items":[{"slug":"sample-tee","quantity":1}],"method":"demo","ship_to":{"email":"integration@example.com","name":"Integration Test","line1":"1 Test St","city":"Testville","state":"California","postal":"12345","country":"US"}}' \
  "http://127.0.0.1:$test_port/api/checkout")"
if [[ "$regional_status" != "200" ]]; then
  echo "D1 integration failed: regional checkout returned HTTP $regional_status: $(cat "$regional_body")" >&2
  exit 1
fi
node -e '
  const body = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (body.shipping_cents !== 700) throw new Error(`expected California rate 700, got ${body.shipping_cents}`);
' "$regional_body"

regional_missing="$state_dir/regional-missing.json"
regional_missing_status="$(curl --max-time 30 --silent --output "$regional_missing" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data '{"items":[{"slug":"sample-tee","quantity":1}],"method":"demo","ship_to":{"email":"integration@example.com","name":"Integration Test","line1":"1 Test St","city":"Testville","postal":"12345","country":"US"}}' \
  "http://127.0.0.1:$test_port/api/checkout")"
if [[ "$regional_missing_status" != "422" ]]; then
  echo "D1 integration failed: regional checkout without a state returned HTTP $regional_missing_status (expected 422)" >&2
  exit 1
fi
node -e '
  const body = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (body.reason !== "region_required") throw new Error(`expected region_required, got ${body.reason}`);
' "$regional_missing"

regional_fallback="$state_dir/regional-fallback.json"
regional_fallback_status="$(curl --max-time 30 --silent --output "$regional_fallback" --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data '{"items":[{"slug":"sample-tee","quantity":1}],"method":"demo","ship_to":{"email":"integration@example.com","name":"Integration Test","line1":"1 Test St","city":"Testville","state":"Texas","postal":"12345","country":"US"}}' \
  "http://127.0.0.1:$test_port/api/checkout")"
if [[ "$regional_fallback_status" != "200" ]]; then
  echo "D1 integration failed: regional fallback checkout returned HTTP $regional_fallback_status: $(cat "$regional_fallback")" >&2
  exit 1
fi
node -e '
  const body = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (body.shipping_cents !== 1200) throw new Error(`expected fallback rate 1200, got ${body.shipping_cents}`);
' "$regional_fallback"

npx wrangler d1 execute DB --local --persist-to "$state_dir" \
  --command "DELETE FROM settings WHERE key = 'shipping_config'" >/dev/null

# A shipped in-app order without a destination must be refused, not quietly
# accepted with zero shipping (the pre-fix behaviour this test used to rely on).
no_ship_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  -H 'content-type: application/json' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data '{"items":[{"slug":"sample-tee","quantity":1}],"method":"demo"}' \
  "http://127.0.0.1:$test_port/api/checkout")"
if [[ "$no_ship_status" != "400" ]]; then
  echo "D1 integration failed: shipped demo checkout without ship_to returned HTTP $no_ship_status (expected 400)" >&2
  exit 1
fi

pay_path="$(node -e 'const b=JSON.parse(process.argv[1]); if (!b.checkout_url) process.exit(1); process.stdout.write(new URL(b.checkout_url).pathname)' "$checkout")"
order_id="$(node -e 'const b=JSON.parse(process.argv[1]); if (!b.order_public_id) process.exit(1); process.stdout.write(b.order_public_id)' "$checkout")"

# Some privacy-focused clients omit Origin on ordinary same-site form POSTs.
# The otk_ URL is already the bearer credential, so its demo form must remain
# usable without relaxing origin checks for any cookie-authenticated route.
originless_decline="$state_dir/originless-decline.html"
originless_status="$(curl --max-time 30 --silent --output "$originless_decline" --write-out '%{http_code}' \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data 'outcome=decline&email=integration%40example.com' \
  "http://127.0.0.1:$test_port$pay_path")"
if [[ "$originless_status" != "200" ]] || ! grep -qF "$(ui_text checkout.demo.declinedCard)" "$originless_decline"; then
  echo "D1 integration failed: originless capability payment returned HTTP $originless_status" >&2
  exit 1
fi

stock_before_demo_settle="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
  --command "SELECT stock FROM products WHERE slug = 'sample-tee';" |
  node -e 'let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s)[0].results[0].stock)))')"
settle_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  -H 'content-type: application/x-www-form-urlencoded' \
  -H "origin: http://127.0.0.1:$test_port" \
  --data 'outcome=approve&email=integration%40example.com' \
  "http://127.0.0.1:$test_port$pay_path")"
if [[ "$settle_status" != "303" ]]; then
  echo "D1 integration failed: demo settlement returned HTTP $settle_status" >&2
  exit 1
fi
stock_after_demo_settle="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
  --command "SELECT stock FROM products WHERE slug = 'sample-tee';" |
  node -e 'let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s)[0].results[0].stock)))')"
if [[ "$stock_after_demo_settle" -ne "$stock_before_demo_settle" ]]; then
  echo "D1 integration failed: demo settlement decremented reserved stock twice" >&2
  exit 1
fi
reservation_status="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
  --command "SELECT status FROM checkout_reservations WHERE public_id = '$order_id';" |
  node -e 'let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s)[0].results[0].status)))')"
if [[ "$reservation_status" != "settled" ]]; then
  echo "D1 integration failed: demo reservation ended as $reservation_status, expected settled" >&2
  exit 1
fi

status_headers="$state_dir/status-headers.txt"
paid_status="$(curl --max-time 30 --fail --silent --show-error --dump-header "$status_headers" "http://127.0.0.1:$test_port$status_path")"
download_path="$(node -e '
  const b=JSON.parse(process.argv[1]);
  if (b.status !== "paid") throw new Error(`expected paid, got ${b.status}`);
  if (b.items?.[0]?.item_public_id !== process.argv[2]) throw new Error("item identity changed at settlement");
  if (!b.items[0].download_url) throw new Error("paid deliverable has no download URL");
  process.stdout.write(new URL(b.items[0].download_url).pathname);
' "$paid_status" "$confirming_item_id")"
if ! tr -d '\r' <"$status_headers" | grep -qi '^cache-control: private, no-store$'; then
  echo "D1 integration failed: status response was cacheable" >&2
  exit 1
fi
download_headers="$state_dir/download-headers.txt"
curl --max-time 30 --fail --silent --show-error --dump-header "$download_headers" \
  --output "$state_dir/downloaded-guide.txt" "http://127.0.0.1:$test_port$download_path"
cmp README.md "$state_dir/downloaded-guide.txt"
if ! tr -d '\r' <"$download_headers" | grep -qi '^content-disposition: attachment; filename="integration-guide.txt"'; then
  echo "D1 integration failed: download did not use its snapshotted filename" >&2
  exit 1
fi
download_count="$(npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
  --command "SELECT downloads FROM order_items WHERE public_id = '$confirming_item_id';" |
  node -e 'let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s)[0].results[0].downloads)))')"
if [[ "$download_count" != "1" ]]; then
  echo "D1 integration failed: download counter was $download_count" >&2
  exit 1
fi

# The order page is a capability URL: the guest TOKEN (from checkout_url's
# /pay/<token>) reads it; the bare ord_ public id must NOT.
guest_token="${pay_path#/pay/}"
confirmation="$(curl --max-time 30 --fail --silent --show-error "http://127.0.0.1:$test_port/order/$guest_token")"
if [[ "$confirmation" != *"Sample Tee"* ]]; then
  echo "D1 integration failed: committed order was not readable via its guest token" >&2
  exit 1
fi

bare_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  "http://127.0.0.1:$test_port/order/$order_id")"
if [[ "$bare_status" != "404" ]]; then
  echo "D1 integration failed: bare order public id granted access (HTTP $bare_status)" >&2
  exit 1
fi

# ── Stripe webhook HTTP integration ──────────────────────────────────────────
# Configure Stripe's two vault secrets under the worker's SECRETS_KEK, then
# exercise signature verification, settlement, refund sync, and idempotency
# through the real HTTP routes. The event objects are signed exactly as Stripe
# signs them; no external API calls are required for paid checkout sessions or
# charge.refunded events.
node --experimental-strip-types --no-warnings --input-type=module -e '
  import { writeFileSync } from "node:fs";
  import { encryptSecret } from "./src/features/secrets/crypto.ts";
  const kek = "integration-secrets-kek";
  const quote = (v) => String.fromCharCode(39) + v.replaceAll(String.fromCharCode(39), String.fromCharCode(39, 39)) + String.fromCharCode(39);
  const secretKey = await encryptSecret(kek, "sk_integration");
  const webhookSecret = await encryptSecret(kek, "whsec_integration");
  writeFileSync(
    process.argv[1],
    `INSERT OR REPLACE INTO settings (key, value) VALUES (${quote("enc:stripe_secret_key")}, ${quote(secretKey)}), (${quote("enc:stripe_webhook_secret")}, ${quote(webhookSecret)});\n`,
  );
' "$state_dir/stripe-secrets.sql"
npx wrangler d1 execute DB --local --persist-to "$state_dir" --file "$state_dir/stripe-secrets.sql" >/dev/null

stripe_post() {
  local payload_file="$1"
  local endpoint="$2"
  local ts sig status
  ts="$(date +%s)"
  sig="$(node -e '
    const crypto = require("node:crypto");
    const fs = require("node:fs");
    const [secret, timestamp, file] = process.argv.slice(1);
    const payload = fs.readFileSync(file, "utf8");
    process.stdout.write(crypto.createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex"));
  ' "whsec_integration" "$ts" "$payload_file")"
  status="$(curl --max-time 30 --silent --show-error \
    --output "$state_dir/webhook-response.txt" --write-out '%{http_code}' \
    -X POST -H 'content-type: application/json' \
    -H "stripe-signature: t=$ts,v1=$sig" \
    --data-binary "@$payload_file" \
    "http://127.0.0.1:$test_port$endpoint")"
  if [[ "$status" != "200" ]] || [[ "$(cat "$state_dir/webhook-response.txt")" != "ok" ]]; then
    echo "D1 integration failed: signed Stripe webhook $endpoint returned HTTP $status ($(cat "$state_dir/webhook-response.txt"))" >&2
    exit 1
  fi
}

missing_sig_status="$(curl --max-time 30 --silent --output "$state_dir/webhook-missing.txt" --write-out '%{http_code}' \
  -X POST -H 'content-type: application/json' --data '{}' \
  "http://127.0.0.1:$test_port/api/webhook")"
if [[ "$missing_sig_status" != "400" ]] || ! grep -qi 'stripe-signature' "$state_dir/webhook-missing.txt"; then
  echo "D1 integration failed: unsigned default webhook returned HTTP $missing_sig_status" >&2
  exit 1
fi

invalid_sig_status="$(curl --max-time 30 --silent --output "$state_dir/webhook-invalid.txt" --write-out '%{http_code}' \
  -X POST -H 'content-type: application/json' -H 'stripe-signature: t=1,v1=deadbeef' \
  --data '{}' "http://127.0.0.1:$test_port/api/webhook/stripe")"
if [[ "$invalid_sig_status" != "400" ]] || ! grep -qi 'verification failed' "$state_dir/webhook-invalid.txt"; then
  echo "D1 integration failed: invalid-signature webhook returned HTTP $invalid_sig_status" >&2
  exit 1
fi

unknown_method_status="$(curl --max-time 30 --silent --output "$state_dir/webhook-unknown.txt" --write-out '%{http_code}' \
  -X POST -H 'content-type: application/json' --data '{}' \
  "http://127.0.0.1:$test_port/api/webhook/sumup")"
if [[ "$unknown_method_status" != "404" ]] || ! grep -qF 'Unknown or unconfigured payment method' "$state_dir/webhook-unknown.txt"; then
  echo "D1 integration failed: unconfigured provider webhook returned HTTP $unknown_method_status" >&2
  exit 1
fi
bogus_method_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  -X POST -H 'content-type: application/json' --data '{}' \
  "http://127.0.0.1:$test_port/api/webhook/bogus")"
if [[ "$bogus_method_status" != "404" ]]; then
  echo "D1 integration failed: bogus provider webhook returned HTTP $bogus_method_status" >&2
  exit 1
fi

cat >"$state_dir/stripe-paid-default.json" <<'JSON'
{"id":"evt_d1_paid_default","object":"event","type":"checkout.session.completed","data":{"object":{"id":"cs_d1_default","object":"checkout.session","payment_status":"paid","status":"complete","amount_total":1500,"currency":"gbp","payment_intent":"pi_d1_default","customer_details":{"email":"default-webhook@example.com"},"metadata":{}}}}
JSON
stripe_post "$state_dir/stripe-paid-default.json" "/api/webhook"
npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
  --command "SELECT COUNT(*) AS n, MAX(status) AS status, MAX(email) AS email, MAX(amount_total_cents) AS amount FROM orders WHERE provider_session_id = 'cs_d1_default';" |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s)[0].results[0];if(r.n!==1||r.status!=="paid"||r.email!=="default-webhook@example.com"||r.amount!==1500){console.error("default webhook order mismatch",r);process.exit(1)}})'

cat >"$state_dir/stripe-paid.json" <<'JSON'
{"id":"evt_d1_paid","object":"event","type":"checkout.session.completed","data":{"object":{"id":"cs_d1_webhook","object":"checkout.session","payment_status":"paid","status":"complete","amount_total":1234,"currency":"gbp","payment_intent":"pi_d1_webhook","customer_details":{"email":"webhook@example.com"},"metadata":{}}}}
JSON
stripe_post "$state_dir/stripe-paid.json" "/api/webhook/stripe"
stripe_post "$state_dir/stripe-paid.json" "/api/webhook/stripe"
npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
  --command "SELECT COUNT(*) AS n, MAX(status) AS status, MAX(email) AS email, MAX(provider_payment_id) AS pi FROM orders WHERE provider_session_id = 'cs_d1_webhook';" |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s)[0].results[0];if(r.n!==1||r.status!=="paid"||r.email!=="webhook@example.com"||r.pi!=="pi_d1_webhook"){console.error("idempotent paid webhook mismatch",r);process.exit(1)}})'

cat >"$state_dir/stripe-refund.json" <<'JSON'
{"id":"evt_d1_refund","object":"event","type":"charge.refunded","data":{"object":{"id":"ch_d1_webhook","object":"charge","payment_intent":"pi_d1_webhook","amount_refunded":500,"currency":"gbp"}}}
JSON
stripe_post "$state_dir/stripe-refund.json" "/api/webhook/stripe"
stripe_post "$state_dir/stripe-refund.json" "/api/webhook/stripe"
npx wrangler d1 execute DB --local --persist-to "$state_dir" --json \
  --command "SELECT provider_refunded_cents AS refunded, refunded_cents AS total, (SELECT COUNT(*) FROM refunds WHERE provider_event_id = 'evt_d1_refund') AS events FROM orders WHERE provider_session_id = 'cs_d1_webhook';" |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s)[0].results[0];if(r.refunded!==500||r.total!==500||r.events!==1){console.error("refund webhook sync mismatch",r);process.exit(1)}})'

# ── Admin route HTTP integration ──────────────────────────────────────────────
# Exercise the admin gate, setup/login/logout sessions, CSRF origin guard,
# order money/fulfillment actions, and catalog/content create-save-delete
# routes through real HTTP requests against the built Worker.
admin_origin="http://127.0.0.1:$test_port"

admin_sql_value() {
  local sql="$1" column="$2"
  npx wrangler d1 execute DB --local --persist-to "$state_dir" --json --command "$sql" |
    node -e '
      let s = "";
      process.stdin.on("data", d => s += d).on("end", () => {
        const rows = JSON.parse(s)[0]?.results ?? [];
        const value = rows[0]?.[process.argv[1]];
        if (value === undefined || value === null) {
          console.error("missing SQL value", process.argv[1], rows);
          process.exit(1);
        }
        process.stdout.write(String(value));
      });
    ' "$column"
}

admin_check_sql() {
  local sql="$1" code="$2"
  npx wrangler d1 execute DB --local --persist-to "$state_dir" --json --command "$sql" |
    node -e '
      let s = "";
      process.stdin.on("data", d => s += d).on("end", () => {
        const rows = JSON.parse(s)[0]?.results ?? [];
        const row = rows[0] ?? {};
        const fail = (message) => { console.error(message, row); process.exit(1); };
        new Function("r", "fail", process.argv[1])(row, fail);
      });
    ' "$code"
}

admin_request() {
  local jar="$1" path="$2"
  shift 2
  local args=(--max-time 30 --silent --show-error --cookie-jar "$jar"
    --dump-header "$state_dir/admin-last-headers.txt"
    --output "$state_dir/admin-last-body.txt"
    --write-out '%{http_code} %{redirect_url}'
    -H "origin: $admin_origin")
  if [[ -f "$jar" ]]; then args+=(--cookie "$jar"); fi
  curl "${args[@]}" "$@" "$admin_origin$path"
}

# Bootstrap mode before a password is set: the page redirects to setup and the
# admin API rejects without a credential.
bootstrap_admin="$(admin_request "$state_dir/admin-bootstrap-jar.txt" /admin)"
if [[ "$bootstrap_admin" != "303 $admin_origin/admin/setup" ]]; then
  echo "D1 integration failed: bootstrap /admin returned '$bootstrap_admin'" >&2
  exit 1
fi
bootstrap_api_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  "$admin_origin/api/admin/products")"
if [[ "$bootstrap_api_status" != "401" ]]; then
  echo "D1 integration failed: bootstrap admin API returned HTTP $bootstrap_api_status (expected 401)" >&2
  exit 1
fi

# Complete the setup wizard: it hashes the password, marks setup done, and
# auto-logs the operator in.
admin_setup_jar="$state_dir/admin-setup-cookies.txt"
setup_result="$(admin_request "$admin_setup_jar" /admin/setup \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data 'store_name=Integration+Store&time_zone=UTC&admin_password=integration-admin-pw')"
if [[ "$setup_result" != "303 $admin_origin/admin?msg=setup-complete" ]]; then
  echo "D1 integration failed: admin setup returned '$setup_result'" >&2
  exit 1
fi
if ! grep -q 'admin_session' "$admin_setup_jar"; then
  echo "D1 integration failed: admin setup did not issue an admin session" >&2
  exit 1
fi
admin_check_sql "SELECT value FROM settings WHERE key = 'admin_password_hash';" \
  'if (!r.value?.startsWith("pbkdf2$")) fail("admin password was not stored as a hash");'

setup_home_status="$(curl --max-time 30 --silent --output /dev/null --cookie "$admin_setup_jar" \
  --write-out '%{http_code}' "$admin_origin/admin")"
if [[ "$setup_home_status" != "200" ]]; then
  echo "D1 integration failed: setup auto-session could not read /admin (HTTP $setup_home_status)" >&2
  exit 1
fi

# Logout is POST-only and clears the session cookie; the API must reject the
# session afterwards.
logout_result="$(admin_request "$admin_setup_jar" /admin/logout -X POST \
  -H 'content-type: application/x-www-form-urlencoded' --data '')"
if [[ "$logout_result" != "303 $admin_origin/admin/login" ]]; then
  echo "D1 integration failed: admin logout returned '$logout_result'" >&2
  exit 1
fi
after_logout_api="$(curl --max-time 30 --silent --output /dev/null --cookie "$admin_setup_jar" \
  --write-out '%{http_code}' "$admin_origin/api/admin/products")"
if [[ "$after_logout_api" != "401" ]]; then
  echo "D1 integration failed: logged-out admin session still reached the API (HTTP $after_logout_api)" >&2
  exit 1
fi

# Wrong password stays on the login form and sets no session; the right
# password redirects to /admin with a signed cookie.
admin_jar="$state_dir/admin-login-cookies.txt"
wrong_login="$(admin_request "$admin_jar" /admin/login \
  -H 'content-type: application/x-www-form-urlencoded' --data 'password=wrong-password')"
if [[ "$wrong_login" != 200* ]]; then
  echo "D1 integration failed: wrong admin login returned '$wrong_login' (expected 200)" >&2
  exit 1
fi
if grep -qi '^set-cookie: admin_session=' "$state_dir/admin-last-headers.txt"; then
  echo "D1 integration failed: wrong admin password still issued a session cookie" >&2
  exit 1
fi
correct_login="$(admin_request "$admin_jar" /admin/login \
  -H 'content-type: application/x-www-form-urlencoded' --data 'password=integration-admin-pw')"
if [[ "$correct_login" != "303 $admin_origin/admin" ]]; then
  echo "D1 integration failed: admin login returned '$correct_login'" >&2
  exit 1
fi
if ! grep -q 'admin_session' "$admin_jar"; then
  echo "D1 integration failed: admin login did not persist a session cookie" >&2
  exit 1
fi

no_cookie_api="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  "$admin_origin/api/admin/products")"
if [[ "$no_cookie_api" != "401" ]]; then
  echo "D1 integration failed: unauthenticated admin API returned HTTP $no_cookie_api" >&2
  exit 1
fi
forged_cookie_api="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  --cookie 'admin_session=v1.9999999999.aaaaaaaaaaaaaaaa.ffff' \
  "$admin_origin/api/admin/products")"
if [[ "$forged_cookie_api" != "401" ]]; then
  echo "D1 integration failed: forged admin session reached the API (HTTP $forged_cookie_api)" >&2
  exit 1
fi
admin_home_status="$(curl --max-time 30 --silent --output /dev/null --cookie "$admin_jar" \
  --write-out '%{http_code}' "$admin_origin/admin")"
if [[ "$admin_home_status" != "200" ]]; then
  echo "D1 integration failed: authenticated /admin returned HTTP $admin_home_status" >&2
  exit 1
fi
media_list="$(curl --max-time 30 --fail --silent --show-error --cookie "$admin_jar" \
  "$admin_origin/api/admin/media?limit=1")"
node -e '
  const body = JSON.parse(process.argv[1]);
  if (!Array.isArray(body.media) || typeof body.total !== "number") {
    throw new Error("authenticated admin media API shape is wrong");
  }
' "$media_list"

# Cookie-authenticated admin form POSTs still require a same-origin Origin.
csrf_status="$(curl --max-time 30 --silent --output /dev/null --write-out '%{http_code}' \
  --cookie "$admin_jar" -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=delete' "$admin_origin/api/admin/products")"
if [[ "$csrf_status" != "403" ]]; then
  echo "D1 integration failed: cross-origin admin form POST returned HTTP $csrf_status" >&2
  exit 1
fi

# Admin product create / stale-edit CAS / update / delete.
product_create="$(admin_request "$admin_jar" /api/admin/products \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data 'name=Admin+Route+Product&price=12.34&stock=5&active=on&requires_shipping=on&slug=admin-route-product')"
if [[ "$product_create" != "303 $admin_origin/admin/products" ]]; then
  echo "D1 integration failed: admin product create returned '$product_create'" >&2
  exit 1
fi
admin_check_sql "SELECT public_id, price_cents, stock, active, requires_shipping FROM products WHERE slug = 'admin-route-product';" \
  'if (!r.public_id?.startsWith("prod_") || r.price_cents !== 1234 || r.stock !== 5 || r.active !== 1 || r.requires_shipping !== 1) fail("created product mismatch");'
route_product_id="$(admin_sql_value "SELECT public_id FROM products WHERE slug = 'admin-route-product';" public_id)"
route_product_updated_at="$(admin_sql_value "SELECT updated_at FROM products WHERE slug = 'admin-route-product';" updated_at)"
stale_product_update="$(admin_request "$admin_jar" "/api/admin/products/$route_product_id" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data 'name=Stale+Name&price=99.99&stock=9&active=on&requires_shipping=on&slug=admin-route-product' \
  --data-urlencode "updated_at=2000-01-01 00:00:00.000")"
if [[ "$stale_product_update" != "303 $admin_origin/admin/products/$route_product_id/edit?error="* ]]; then
  echo "D1 integration failed: stale product update did not surface a conflict: '$stale_product_update'" >&2
  exit 1
fi
product_update="$(admin_request "$admin_jar" "/api/admin/products/$route_product_id" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data 'name=Admin+Route+Product+Updated&price=19.99&stock=7&active=on&requires_shipping=on&slug=admin-route-product' \
  --data-urlencode "updated_at=$route_product_updated_at")"
if [[ "$product_update" != "303 $admin_origin/admin/products" ]]; then
  echo "D1 integration failed: admin product update returned '$product_update'" >&2
  exit 1
fi
admin_check_sql "SELECT name, price_cents, stock FROM products WHERE slug = 'admin-route-product';" \
  'if (r.name !== "Admin Route Product Updated" || r.price_cents !== 1999 || r.stock !== 7) fail("updated product mismatch");'
product_delete="$(admin_request "$admin_jar" "/api/admin/products/$route_product_id" \
  -H 'content-type: application/x-www-form-urlencoded' --data '_action=delete')"
if [[ "$product_delete" != "303 $admin_origin/admin/products" ]]; then
  echo "D1 integration failed: admin product delete returned '$product_delete'" >&2
  exit 1
fi
admin_check_sql "SELECT COUNT(*) AS n FROM products WHERE slug = 'admin-route-product';" \
  'if (r.n !== 0) fail("deleted product row still exists");'

# Admin category create / update / delete.
category_create="$(admin_request "$admin_jar" /api/admin/categories \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data 'name=Admin+Route+Category&slug=admin-route-category&robots_index=on')"
if [[ "$category_create" != "303 $admin_origin/admin/categories" ]]; then
  echo "D1 integration failed: admin category create returned '$category_create'" >&2
  exit 1
fi
admin_check_sql "SELECT public_id, name, robots_index FROM categories WHERE slug = 'admin-route-category';" \
  'if (!r.public_id?.startsWith("cat_") || r.name !== "Admin Route Category" || r.robots_index !== 1) fail("created category mismatch");'
route_category_id="$(admin_sql_value "SELECT public_id FROM categories WHERE slug = 'admin-route-category';" public_id)"
category_update="$(admin_request "$admin_jar" "/api/admin/categories/$route_category_id" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data 'name=Admin+Route+Category+Renamed&slug=admin-route-category&robots_index=on')"
if [[ "$category_update" != "303 $admin_origin/admin/categories" ]]; then
  echo "D1 integration failed: admin category update returned '$category_update'" >&2
  exit 1
fi
admin_check_sql "SELECT name FROM categories WHERE slug = 'admin-route-category';" \
  'if (r.name !== "Admin Route Category Renamed") fail("updated category mismatch");'
category_delete="$(admin_request "$admin_jar" "/api/admin/categories/$route_category_id" \
  -H 'content-type: application/x-www-form-urlencoded' --data '_action=delete')"
if [[ "$category_delete" != "303 $admin_origin/admin/categories" ]]; then
  echo "D1 integration failed: admin category delete returned '$category_delete'" >&2
  exit 1
fi
admin_check_sql "SELECT COUNT(*) AS n FROM categories WHERE slug = 'admin-route-category';" \
  'if (r.n !== 0) fail("deleted category row still exists");'

# Admin page create draft / save publish / delete.
page_create="$(admin_request "$admin_jar" /api/admin/pages \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data 'title=Admin+Route+Page&slug=admin-route-page')"
if [[ "$page_create" != "303 $admin_origin/admin/pages/page_"*"/edit" ]]; then
  echo "D1 integration failed: admin page create returned '$page_create'" >&2
  exit 1
fi
admin_check_sql "SELECT public_id, title, published FROM pages WHERE slug = 'admin-route-page';" \
  'if (!r.public_id?.startsWith("page_") || r.title !== "Admin Route Page" || r.published !== 0) fail("created page mismatch");'
route_page_id="$(admin_sql_value "SELECT public_id FROM pages WHERE slug = 'admin-route-page';" public_id)"
page_save="$(admin_request "$admin_jar" "/api/admin/pages/$route_page_id" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data 'title=Admin+Route+Page&slug=admin-route-page&body_markdown=Hello+from+admin&layout=standard&published=on')"
if [[ "$page_save" != "303 $admin_origin/admin/pages/$route_page_id/edit?saved=1" ]]; then
  echo "D1 integration failed: admin page save returned '$page_save'" >&2
  exit 1
fi
admin_check_sql "SELECT published, body_markdown FROM pages WHERE slug = 'admin-route-page';" \
  'if (r.published !== 1 || r.body_markdown !== "Hello from admin") fail("saved page mismatch");'
page_delete="$(admin_request "$admin_jar" "/api/admin/pages/$route_page_id" \
  -H 'content-type: application/x-www-form-urlencoded' --data '_action=delete')"
if [[ "$page_delete" != "303 $admin_origin/admin/pages" ]]; then
  echo "D1 integration failed: admin page delete returned '$page_delete'" >&2
  exit 1
fi
admin_check_sql "SELECT COUNT(*) AS n FROM pages WHERE slug = 'admin-route-page';" \
  'if (r.n !== 0) fail("deleted page row still exists");'

# Admin order actions run against a freshly settled Stripe order (2000 minor
# units) so the refund ledger has room to exercise manual recording, voids,
# provider sync, over-refund review, and fulfillment.
cat >"$state_dir/stripe-admin-order.json" <<'JSON'
{"id":"evt_d1_admin_paid","object":"event","type":"checkout.session.completed","data":{"object":{"id":"cs_d1_admin","object":"checkout.session","payment_status":"paid","status":"complete","amount_total":2000,"currency":"gbp","payment_intent":"pi_d1_admin","customer_details":{"email":"admin-route@example.com"},"metadata":{}}}}
JSON
stripe_post "$state_dir/stripe-admin-order.json" "/api/webhook/stripe"
admin_order_public_id="$(admin_sql_value "SELECT public_id FROM orders WHERE provider_session_id = 'cs_d1_admin';" public_id)"
admin_order_row="$(admin_sql_value "SELECT id FROM orders WHERE provider_session_id = 'cs_d1_admin';" id)"
admin_order_path="/api/admin/orders/$admin_order_public_id"
admin_order_back="303 $admin_origin/admin/orders/$admin_order_public_id"

unknown_action="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' --data '_action=unknown_route_action')"
if [[ "$unknown_action" != "$admin_order_back?error="* ]]; then
  echo "D1 integration failed: unknown order action returned '$unknown_action'" >&2
  exit 1
fi

record_refund="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=record_refund&amount=5.00&note=first&reason=route+test&refund_nonce=route-nonce-1')"
if [[ "$record_refund" != "$admin_order_back" ]]; then
  echo "D1 integration failed: record_refund returned '$record_refund'" >&2
  exit 1
fi
admin_check_sql "SELECT provider_refunded_cents AS provider, external_refunded_cents AS external_refunded, refunded_cents AS total, status FROM orders WHERE id = $admin_order_row;" \
  'if (r.provider !== 0 || r.external_refunded !== 500 || r.total !== 500 || r.status !== "paid") fail("record_refund totals mismatch");'
admin_check_sql "SELECT public_id, kind, status, amount_cents, note, reason, created_by, idempotency_key FROM refunds WHERE order_id = $admin_order_row ORDER BY id DESC LIMIT 1;" \
  'if (!r.public_id?.startsWith("rfnd_") || r.kind !== "manual_external" || r.status !== "succeeded" || r.amount_cents !== 500 || r.note !== "first" || r.reason !== "route test" || r.created_by !== "admin" || !r.idempotency_key.endsWith(":500:first:route-nonce-1")) fail("record_refund ledger mismatch");'
first_refund_id="$(admin_sql_value "SELECT public_id FROM refunds WHERE order_id = $admin_order_row ORDER BY id DESC LIMIT 1;" public_id)"

duplicate_refund="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=record_refund&amount=5.00&note=first&reason=route+test&refund_nonce=route-nonce-1')"
if [[ "$duplicate_refund" != "$admin_order_back?error="* ]]; then
  echo "D1 integration failed: duplicate record_refund was not refused: '$duplicate_refund'" >&2
  exit 1
fi
admin_check_sql "SELECT external_refunded_cents AS external_refunded, (SELECT COUNT(*) FROM refunds WHERE order_id = $admin_order_row) AS refunds FROM orders WHERE id = $admin_order_row;" \
  'if (r.external_refunded !== 500 || r.refunds !== 1) fail("duplicate record_refund was not collapsed");'

zero_refund="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=record_refund&amount=0&note=zero&refund_nonce=zero-1')"
if [[ "$zero_refund" != "$admin_order_back?error="* ]]; then
  echo "D1 integration failed: zero record_refund was accepted: '$zero_refund'" >&2
  exit 1
fi
over_balance_refund="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=record_refund&amount=99.00&note=too-much&refund_nonce=over-1')"
if [[ "$over_balance_refund" != "$admin_order_back?error="* ]]; then
  echo "D1 integration failed: over-balance record_refund was accepted: '$over_balance_refund'" >&2
  exit 1
fi
admin_check_sql "SELECT external_refunded_cents AS external_refunded, (SELECT COUNT(*) FROM refunds WHERE order_id = $admin_order_row) AS refunds FROM orders WHERE id = $admin_order_row;" \
  'if (r.external_refunded !== 500 || r.refunds !== 1) fail("invalid record_refund changed the ledger");'

refund_guard="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' --data '_action=refund')"
if [[ "$refund_guard" != "$admin_order_back?error="* ]]; then
  echo "D1 integration failed: provider refund bypassed the manual-refund guard: '$refund_guard'" >&2
  exit 1
fi

void_refund="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data "_action=void_refund&refund_id=$first_refund_id&reason=typo&refund_nonce=void-1")"
if [[ "$void_refund" != "$admin_order_back" ]]; then
  echo "D1 integration failed: void_refund returned '$void_refund'" >&2
  exit 1
fi
admin_check_sql "SELECT external_refunded_cents AS external_refunded, refunded_cents AS total, status FROM orders WHERE id = $admin_order_row;" \
  'if (r.external_refunded !== 0 || r.total !== 0 || r.status !== "paid") fail("void_refund totals mismatch");'
admin_check_sql "SELECT (SELECT COUNT(*) FROM refunds WHERE order_id = $admin_order_row) AS n, (SELECT kind FROM refunds WHERE order_id = $admin_order_row ORDER BY id DESC LIMIT 1) AS kind, (SELECT amount_cents FROM refunds WHERE order_id = $admin_order_row ORDER BY id DESC LIMIT 1) AS amount, (SELECT reverses_refund_id FROM refunds WHERE order_id = $admin_order_row ORDER BY id DESC LIMIT 1) AS reverses, (SELECT id FROM refunds WHERE public_id = '$first_refund_id') AS original_id;" \
  'if (r.n !== 2 || r.kind !== "manual_reversal" || r.amount !== -500 || r.reverses !== r.original_id) fail("void_refund ledger mismatch");'
void_duplicate="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data "_action=void_refund&refund_id=$first_refund_id&reason=again")"
if [[ "$void_duplicate" != "$admin_order_back?error="* ]]; then
  echo "D1 integration failed: duplicate void_refund was not refused: '$void_duplicate'" >&2
  exit 1
fi
admin_check_sql "SELECT COUNT(*) AS n FROM refunds WHERE order_id = $admin_order_row;" \
  'if (r.n !== 2) fail("duplicate void_refund added a ledger row");'

sync_one="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=sync_refund&amount=6.00&reason=manual+sync&refund_nonce=sync-1')"
if [[ "$sync_one" != "$admin_order_back" ]]; then
  echo "D1 integration failed: sync_refund returned '$sync_one'" >&2
  exit 1
fi
admin_check_sql "SELECT provider_refunded_cents AS provider, external_refunded_cents AS external_refunded, refunded_cents AS total, status FROM orders WHERE id = $admin_order_row;" \
  'if (r.provider !== 600 || r.external_refunded !== 0 || r.total !== 600 || r.status !== "paid") fail("sync_refund totals mismatch");'
admin_check_sql "SELECT kind, amount_cents, status, reason, created_by FROM refunds WHERE order_id = $admin_order_row ORDER BY id DESC LIMIT 1;" \
  'if (r.kind !== "provider_sync" || r.amount_cents !== 600 || r.status !== "succeeded" || r.reason !== "manual sync" || r.created_by !== "admin") fail("sync_refund ledger mismatch");'

sync_duplicate="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=sync_refund&amount=6.00&reason=manual+sync&refund_nonce=sync-2')"
if [[ "$sync_duplicate" != "$admin_order_back?error="* ]]; then
  echo "D1 integration failed: no-op sync_refund was not refused: '$sync_duplicate'" >&2
  exit 1
fi
sync_over_total="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=sync_refund&amount=25.00&reason=over&refund_nonce=sync-over')"
if [[ "$sync_over_total" != "$admin_order_back?error="* ]]; then
  echo "D1 integration failed: sync_refund above the order total was accepted: '$sync_over_total'" >&2
  exit 1
fi
admin_check_sql "SELECT provider_refunded_cents AS provider, (SELECT COUNT(*) FROM refunds WHERE order_id = $admin_order_row) AS refunds FROM orders WHERE id = $admin_order_row;" \
  'if (r.provider !== 600 || r.refunds !== 3) fail("no-op or over-total sync_refund changed the ledger");'

record_conflict="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=record_refund&amount=8.00&note=conflict&refund_nonce=conflict-1')"
if [[ "$record_conflict" != "$admin_order_back" ]]; then
  echo "D1 integration failed: conflict-setup record_refund returned '$record_conflict'" >&2
  exit 1
fi
admin_check_sql "SELECT provider_refunded_cents AS provider, external_refunded_cents AS external_refunded, refunded_cents AS total, status FROM orders WHERE id = $admin_order_row;" \
  'if (r.provider !== 600 || r.external_refunded !== 800 || r.total !== 1400 || r.status !== "paid") fail("conflict setup totals mismatch");'

sync_conflict="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=sync_refund&amount=15.00&reason=conflict+sync&refund_nonce=sync-conflict-1')"
if [[ "$sync_conflict" != "$admin_order_back?error="* ]]; then
  echo "D1 integration failed: over-refund sync did not report a conflict: '$sync_conflict'" >&2
  exit 1
fi
admin_check_sql "SELECT provider_refunded_cents AS provider, external_refunded_cents AS external_refunded, refunded_cents AS total, status, refund_review_reason AS review_reason, refund_reviewed_at AS reviewed_at FROM orders WHERE id = $admin_order_row;" \
  'if (r.provider !== 1500 || r.external_refunded !== 800 || r.total !== 2000 || r.status !== "refunded" || r.review_reason !== "exceeds_order_total" || r.reviewed_at !== null) fail("over-refund conflict did not open review");'
admin_check_sql "SELECT kind, amount_cents FROM refunds WHERE order_id = $admin_order_row ORDER BY id DESC LIMIT 1;" \
  'if (r.kind !== "provider_sync" || r.amount_cents !== 900) fail("over-refund sync delta mismatch");'

review_refund="$(admin_request "$admin_jar" "$admin_order_path" \
  -H 'content-type: application/x-www-form-urlencoded' --data '_action=review_refund')"
if [[ "$review_refund" != "$admin_order_back" ]]; then
  echo "D1 integration failed: review_refund returned '$review_refund'" >&2
  exit 1
fi
admin_check_sql "SELECT refund_review_reason AS review_reason, refund_reviewed_at AS reviewed_at, refund_reviewed_by AS reviewed_by FROM orders WHERE id = $admin_order_row;" \
  'if (r.review_reason !== "exceeds_order_total" || r.reviewed_at === null || r.reviewed_by !== "admin") fail("review_refund did not acknowledge");'

# Admin package creation, manual fulfillment, and unfulfillment on the demo
# order from the checkout section above.
demo_order_row="$(admin_sql_value "SELECT id FROM orders WHERE public_id = '$order_id';" id)"
demo_item_id="$(admin_sql_value "SELECT id FROM order_items WHERE order_id = $demo_order_row AND requires_shipping = 1 ORDER BY id LIMIT 1;" id)"
create_package="$(admin_request "$admin_jar" "/api/admin/orders/$order_id/shipments" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data "_action=create_package&quantity_$demo_item_id=1")"
if [[ "$create_package" != "303 $admin_origin/admin/orders/$order_id/shipments/shp_"* ]]; then
  echo "D1 integration failed: admin package create returned '$create_package'" >&2
  exit 1
fi
admin_check_sql "SELECT COUNT(*) AS shipments, (SELECT SUM(si.quantity) FROM shipment_items si JOIN shipments s ON s.id = si.shipment_id WHERE s.order_id = $demo_order_row) AS units, (SELECT status FROM shipments WHERE order_id = $demo_order_row LIMIT 1) AS status FROM shipments WHERE order_id = $demo_order_row;" \
  'if (r.shipments !== 1 || r.units !== 1 || r.status !== "pending") fail("admin package create mismatch");'
fulfill_result="$(admin_request "$admin_jar" "/api/admin/orders/$order_id" \
  -H 'content-type: application/x-www-form-urlencoded' \
  --data '_action=fulfill&carrier=other&tracking_number=ROUTETRACK1')"
if [[ "$fulfill_result" != "303 $admin_origin/admin/orders/$order_id" ]]; then
  echo "D1 integration failed: admin fulfill returned '$fulfill_result'" >&2
  exit 1
fi
admin_check_sql "SELECT o.fulfillment_status AS fulfillment_status, o.tracking_carrier AS carrier, o.tracking_number AS tracking, o.fulfilled_at IS NOT NULL AS fulfilled, s.status AS shipment_status, s.tracking_number AS shipment_tracking FROM orders o JOIN shipments s ON s.order_id = o.id WHERE o.id = $demo_order_row;" \
  'if (r.fulfillment_status !== "fulfilled" || r.carrier !== "other" || r.tracking !== "ROUTETRACK1" || r.fulfilled !== 1 || r.shipment_status !== "shipped" || r.shipment_tracking !== "ROUTETRACK1") fail("admin fulfill mismatch");'
unfulfill_result="$(admin_request "$admin_jar" "/api/admin/orders/$order_id" \
  -H 'content-type: application/x-www-form-urlencoded' --data '_action=unfulfill')"
if [[ "$unfulfill_result" != "303 $admin_origin/admin/orders/$order_id" ]]; then
  echo "D1 integration failed: admin unfulfill returned '$unfulfill_result'" >&2
  exit 1
fi
admin_check_sql "SELECT o.fulfillment_status AS fulfillment_status, o.tracking_number AS tracking, o.fulfilled_at AS fulfilled_at, s.status AS shipment_status, s.tracking_number AS shipment_tracking FROM orders o JOIN shipments s ON s.order_id = o.id WHERE o.id = $demo_order_row;" \
  'if (r.fulfillment_status !== "unfulfilled" || r.tracking !== null || r.fulfilled_at !== null || r.shipment_status !== "pending" || r.shipment_tracking !== null) fail("admin unfulfill mismatch");'

# The cron handler only exists because wrangler `main` points at src/worker.ts
# and the Astro adapter bundles it. If an adapter upgrade stops honouring that,
# the build still succeeds and every scheduled sweep silently stops running —
# which is invisible until a store notices stock stuck on hold. Assert the built
# artifact really exposes the handler.
scheduled_status="$(curl --silent --output /dev/null --write-out '%{http_code}' \
  "http://127.0.0.1:$test_port/cdn-cgi/handler/scheduled")"
if [[ "$scheduled_status" != "200" ]]; then
  echo "D1 integration failed: built worker exposes no scheduled handler (got $scheduled_status)" >&2
  exit 1
fi

echo "D1 integration passed: migrations + seed + bound reads + paid-order write/read + cron handler"
