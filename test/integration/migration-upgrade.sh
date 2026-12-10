#!/usr/bin/env bash
set -euo pipefail

# Upgrade drill: a database that already holds data must survive new migrations.
# Applying the whole history to an empty database proves the SQL parses; it does
# not prove a backfill or an added column lands correctly on existing rows. Stage
# every migration older than 0055, seed rows under that schema, then apply the
# rest exactly the way `npm run db:migrate:remote` will.
#
# Keep BASELINE at the last migration of the previous release. Later migrations
# join the pending set automatically, which is the upgrade every deploy performs.
BASELINE="0055"

state_dir="$(mktemp -d "${TMPDIR:-/tmp}/minshop-migration-upgrade.XXXXXX")"
cleanup() { rm -rf "$state_dir"; }
trap cleanup EXIT INT TERM

work="$state_dir/project"
mkdir -p "$work/migrations"

for file in migrations/*.sql; do
  name="$(basename "$file")"
  if [[ "$name" < "$BASELINE" ]]; then
    cp "$file" "$work/migrations/$name"
  fi
done

# A standalone config keeps this drill off the store's local dev state. Local D1
# needs no account id; the binding and directory are all wrangler reads here.
cat > "$work/wrangler.jsonc" <<'JSON'
{
  "name": "minshop-migration-upgrade",
  "compatibility_date": "2026-07-20",
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "minshop-migration-upgrade",
      "migrations_dir": "migrations"
    }
  ]
}
JSON

count_json() {
  npx wrangler d1 execute DB --local --persist-to "$state_dir/state" \
    -c "$work/wrangler.jsonc" --json --command "$1" |
    node -e 'let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String(JSON.parse(s)[0].results[0].n)))'
}

npx wrangler d1 migrations apply DB --local --persist-to "$state_dir/state" \
  -c "$work/wrangler.jsonc" -y >/dev/null

# Legacy-shaped rows: a product whose created_at predates versioning, and an
# order already pushed to Click & Drop before the terminal-state column existed.
npx wrangler d1 execute DB --local --persist-to "$state_dir/state" \
  -c "$work/wrangler.jsonc" --command "
    INSERT INTO products (name, slug, description, price_cents, stock, created_at)
      VALUES ('Legacy', 'legacy-upgrade', 'upgrade fixture', 100, 1, '2025-01-02 03:04:05');
    INSERT INTO orders (public_id, status, email, amount_total_cents, created_at)
      VALUES ('ord_legacyupgrade', 'paid', 'legacy@example.com', 500, '2025-01-02 03:04:05');
  " >/dev/null

for file in migrations/*.sql; do
  name="$(basename "$file")"
  if [[ ! "$name" < "$BASELINE" ]]; then
    cp "$file" "$work/migrations/$name"
  fi
done

npx wrangler d1 migrations apply DB --local --persist-to "$state_dir/state" \
  -c "$work/wrangler.jsonc" -y >/dev/null

if [[ "$(count_json "SELECT COUNT(*) AS n FROM products WHERE updated_at IS NULL")" != "0" ]]; then
  echo "migration upgrade failed: 0055 left products without updated_at" >&2
  exit 1
fi

version="$(count_json "SELECT COUNT(*) AS n FROM products WHERE slug = 'legacy-upgrade' AND updated_at = created_at")"
if [[ "$version" != "1" ]]; then
  echo "migration upgrade failed: 0055 did not backfill updated_at from created_at" >&2
  exit 1
fi

if [[ "$(count_json "SELECT COUNT(*) AS n FROM pragma_table_info('orders') WHERE name = 'click_drop_sync_dead_at'")" != "1" ]]; then
  echo "migration upgrade failed: 0056 did not add orders.click_drop_sync_dead_at" >&2
  exit 1
fi

if [[ "$(count_json "SELECT COUNT(*) AS n FROM orders WHERE public_id = 'ord_legacyupgrade' AND click_drop_sync_dead_at IS NULL")" != "1" ]]; then
  echo "migration upgrade failed: 0056 did not default an existing order to live sync" >&2
  exit 1
fi

echo "Migration upgrade passed: pre-data database applied $BASELINE and later"
