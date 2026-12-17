#!/usr/bin/env node
/**
 * Optional load/latency smoke for a local or explicitly authorised pre-prod
 * store. Not part of `npm run verify` or default CI.
 *
 * Read-only by default: measures catalog API, product detail, and cart pages.
 * `--include-writes` additionally sends concurrent demo checkouts (creates
 * inventory holds and pending payments), so use it only against isolated local
 * state or a disposable pre-prod store.
 */
import { performance } from 'node:perf_hooks';

const USAGE = `Usage: node scripts/load-smoke.mjs --base-url <url> [options]

Options:
  --base-url <url>             Target origin (or LOAD_BASE_URL)
  --product-slug <slug>        Product for detail/checkout; default: first catalog product
  --iterations <n>             Sequential samples per endpoint (default 30)
  --read-concurrency <list>    Comma-separated concurrent read sizes (default 50,100)
  --include-writes             Include concurrent demo checkout writes (mutates store)
  --write-requests <n>         Concurrent demo checkouts (default 20)
  --ship-to <json>             ship_to object for demo checkout writes
  --allow-remote               Required for any non-local host
  --timeout-ms <ms>            Per-request timeout (default 10000)
  --max-error-rate <0..1>      Max unexpected-status/network error rate (default 0)
  --catalog-p95-ms <ms>        Catalog p95 threshold (default 500)
  --product-p95-ms <ms>        Product detail p95 threshold (default 1000)
  --cart-p95-ms <ms>           Cart page p95 threshold (default 500)
  --checkout-p95-ms <ms>       Checkout write p95 threshold (default 2000)
  --json                       Print the summary as JSON
  --help                       Show this help
`;

const BOOLEAN_FLAGS = new Set(['include-writes', 'allow-remote', 'json', 'help']);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const raw = {};
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (!token.startsWith('--')) fail(`Unexpected argument "${token}". Use --help.`);
    const name = token.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      raw[name] = true;
      continue;
    }
    const value = argv[++index];
    if (value === undefined || value.startsWith('--')) {
      fail(`Missing value for --${name}`);
    }
    raw[name] = value;
  }
  if (raw.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const num = (name, fallback) => {
    const value = raw[name] ?? fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) fail(`Invalid --${name}: ${value}`);
    return parsed;
  };
  const baseUrl = String(raw['base-url'] ?? process.env.LOAD_BASE_URL ?? '').replace(/\/+$/, '');
  if (!baseUrl) fail(`--base-url is required.\n\n${USAGE}`);
  const readConcurrency = String(raw['read-concurrency'] ?? '50,100')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
  if (readConcurrency.length === 0) fail('--read-concurrency must contain positive integers.');
  let shipTo;
  try {
    shipTo = JSON.parse(
      String(
        raw['ship-to'] ??
          JSON.stringify({
            email: 'load-smoke@example.com',
            name: 'Load Smoke',
            line1: '1 Test St',
            city: 'Testville',
            state: 'CA',
            postal: '94105',
            country: 'US',
          }),
      ),
    );
  } catch {
    fail('--ship-to must be valid JSON.');
  }
  return {
    baseUrl,
    productSlug: String(raw['product-slug'] ?? ''),
    iterations: Math.max(1, Math.floor(num('iterations', 30))),
    readConcurrency,
    includeWrites: Boolean(raw['include-writes']),
    writeRequests: Math.max(1, Math.floor(num('write-requests', 20))),
    shipTo,
    allowRemote: Boolean(raw['allow-remote']),
    timeoutMs: Math.max(1, num('timeout-ms', 10_000)),
    maxErrorRate: Math.min(1, num('max-error-rate', 0)),
    catalogP95Ms: num('catalog-p95-ms', 500),
    productP95Ms: num('product-p95-ms', 1_000),
    cartP95Ms: num('cart-p95-ms', 500),
    checkoutP95Ms: num('checkout-p95-ms', 2_000),
    json: Boolean(raw.json),
  };
}

const options = parseArgs(process.argv.slice(2));
const parsedBase = new URL(options.baseUrl);
const localHost = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsedBase.hostname) ||
  parsedBase.hostname.endsWith('.localhost');
if (!localHost && !options.allowRemote) {
  fail(
    'Refusing to run against a non-local host without --allow-remote. ' +
      'Use this only against local or explicitly authorised pre-prod targets.',
  );
}

function percentile(sorted, p) {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

function summarize(samples, isError) {
  const durations = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const statuses = {};
  let errors = 0;
  for (const sample of samples) {
    const key = sample.status === 0 ? 'network-error' : String(sample.status);
    statuses[key] = (statuses[key] ?? 0) + 1;
    if (isError(sample.status)) errors++;
  }
  return {
    count: samples.length,
    p50Ms: Number(percentile(durations, 0.5).toFixed(1)),
    p95Ms: Number(percentile(durations, 0.95).toFixed(1)),
    maxMs: Number(percentile(durations, 1).toFixed(1)),
    statuses,
    errorRate: samples.length === 0 ? 0 : Number((errors / samples.length).toFixed(4)),
  };
}

async function request(path, init = {}) {
  const started = performance.now();
  try {
    const response = await fetch(`${options.baseUrl}${path}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs),
      ...init,
    });
    await response.text();
    return { status: response.status, ms: performance.now() - started };
  } catch {
    return { status: 0, ms: performance.now() - started };
  }
}

async function measureSequential(label, path, init = {}) {
  const samples = [];
  for (let index = 0; index < options.iterations; index++) {
    samples.push(await request(path, init));
  }
  return { label, ...summarize(samples, (status) => status !== 200) };
}

const failures = [];
const results = [];
const thresholds = {
  maxErrorRate: options.maxErrorRate,
  catalogP95Ms: options.catalogP95Ms,
  productP95Ms: options.productP95Ms,
  cartP95Ms: options.cartP95Ms,
  checkoutP95Ms: options.checkoutP95Ms,
};

// Resolve a product slug for the detail page and optional checkout writes.
let productSlug = options.productSlug;
if (!productSlug) {
  const discovery = await fetch(`${options.baseUrl}/api/products?limit=1`, {
    signal: AbortSignal.timeout(options.timeoutMs),
  });
  if (!discovery.ok) {
    fail(`Could not discover a product: GET /api/products returned HTTP ${discovery.status}`);
  }
  const body = await discovery.json();
  productSlug = body.products?.[0]?.slug ?? '';
}
if (!productSlug) {
  fail('No product found; pass --product-slug <slug> for the product detail and write checks.');
}

const catalog = await measureSequential('catalog', '/api/products?limit=10');
const product = await measureSequential('product', `/products/${encodeURIComponent(productSlug)}`);
const cart = await measureSequential('cart', '/cart');
results.push(catalog, product, cart);

if (catalog.errorRate > options.maxErrorRate || catalog.p95Ms > options.catalogP95Ms) {
  failures.push(`catalog exceeded threshold: ${JSON.stringify(catalog)}`);
}
if (product.errorRate > options.maxErrorRate || product.p95Ms > options.productP95Ms) {
  failures.push(`product exceeded threshold: ${JSON.stringify(product)}`);
}
if (cart.errorRate > options.maxErrorRate || cart.p95Ms > options.cartP95Ms) {
  failures.push(`cart exceeded threshold: ${JSON.stringify(cart)}`);
}

const readPaths = ['/api/products?limit=10', `/products/${encodeURIComponent(productSlug)}`, '/cart'];
for (const size of options.readConcurrency) {
  const samples = await Promise.all(
    Array.from({ length: size }, (_unused, index) => request(readPaths[index % readPaths.length])),
  );
  const summary = { label: `reads-concurrent-${size}`, ...summarize(samples, (status) => status !== 200) };
  results.push(summary);
  if (summary.errorRate > options.maxErrorRate) {
    failures.push(`${summary.label} exceeded error-rate threshold: ${JSON.stringify(summary)}`);
  }
}

if (options.includeWrites) {
  console.error(
    'WARNING: --include-writes creates demo inventory holds/pending payments. ' +
      'Use isolated local state or a disposable pre-prod store only.',
  );
  const samples = await Promise.all(
    Array.from({ length: options.writeRequests }, (_unused, index) => {
      const headers = {
        'content-type': 'application/json',
        origin: options.baseUrl,
      };
      // Local wrangler dev honours cf-connecting-ip; give each request a
      // distinct client so the 20/min checkout limiter does not dominate the
      // write-latency sample. Never spoof client IPs against a remote target.
      if (localHost) headers['cf-connecting-ip'] = `198.51.${Math.floor(index / 250)}.${(index % 250) + 1}`;
      return request('/api/checkout', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          items: [{ slug: productSlug, quantity: 1 }],
          method: 'demo',
          ship_to: options.shipTo,
        }),
      });
    }),
  );
  const accepted = new Set([200, 201, 303, 409, 429]);
  const summary = {
    label: `checkout-writes-concurrent-${options.writeRequests}`,
    ...summarize(samples, (status) => !accepted.has(status)),
  };
  results.push(summary);
  if (summary.errorRate > options.maxErrorRate || summary.p95Ms > options.checkoutP95Ms) {
    failures.push(`${summary.label} exceeded threshold: ${JSON.stringify(summary)}`);
  }
}

if (options.json) {
  console.log(JSON.stringify({ baseUrl: options.baseUrl, local: localHost, thresholds, results, failures }, null, 2));
} else {
  console.log(`load smoke: ${options.baseUrl} (${localHost ? 'local' : 'remote, explicitly allowed'})`);
  console.log(
    `thresholds: maxErrorRate=${options.maxErrorRate} catalogP95=${options.catalogP95Ms}ms ` +
      `productP95=${options.productP95Ms}ms cartP95=${options.cartP95Ms}ms checkoutP95=${options.checkoutP95Ms}ms`,
  );
  for (const result of results) {
    console.log(
      `${result.label}: n=${result.count} p50=${result.p50Ms}ms p95=${result.p95Ms}ms max=${result.maxMs}ms ` +
        `statuses=${JSON.stringify(result.statuses)} errorRate=${(result.errorRate * 100).toFixed(1)}%`,
    );
  }
  if (options.includeWrites) {
    console.log('note: demo checkout writes left pending reservations in the target store.');
  }
  if (failures.length > 0) {
    console.error(failures.join('\n'));
  } else {
    console.log('load smoke passed against the configured thresholds');
  }
}

if (failures.length > 0) process.exit(1);
