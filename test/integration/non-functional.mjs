import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

// Non-functional gate: boots the built Worker against isolated D1 and checks
// security response headers, cookie hardening, request-size limits, CSRF,
// native rate limiting, bounded catalog input, error-page hygiene, client
// asset budgets, response-size budgets, latency, and concurrent reads.
const root = resolve(import.meta.dirname, '../..');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const shell = process.platform === 'win32';
const stateDir = mkdtempSync(join(tmpdir(), 'minshop-non-functional-'));
const wranglerEnv = {
  ...process.env,
  X_LOCAL_OBSERVABILITY: 'false',
};

const ADMIN_PASSWORD = 'non-functional-admin-pw';
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': [
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' https://challenges.cloudflare.com",
    'frame-src https://challenges.cloudflare.com',
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https:",
    "frame-ancestors 'none'",
  ].join('; '),
};
const BUDGETS = {
  cssGzipBytes: 32 * 1024,
  jsGzipBytes: 16 * 1024,
  storefrontHtmlBytes: 64 * 1024,
  apiP95Ms: 500,
  concurrentRequests: 20,
};
const PUBLIC_CACHE = 'public, max-age=0, s-maxage=600';
const PRIVATE_CACHE = 'private, no-store';

let worker = null;
let baseUrl = '';

function runWrangler(args) {
  const result = spawnSync(npx, ['wrangler', ...args], {
    cwd: root,
    env: wranglerEnv,
    encoding: 'utf8',
    shell,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `wrangler ${args.join(' ')} failed (${result.status})\n${result.stdout}\n${result.stderr}`,
    );
  }
  return result.stdout;
}

function d1Count(sql) {
  const output = runWrangler([
    'd1',
    'execute',
    'DB',
    '--local',
    '--persist-to',
    stateDir,
    '--json',
    '--command',
    sql,
  ]);
  return JSON.parse(output)[0].results[0].n;
}

async function freePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  assert(address && typeof address === 'object');
  const port = address.port;
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

function startWorker(port) {
  const child = spawn(
    npx,
    [
      'wrangler',
      'dev',
      '--config',
      'dist/server/wrangler.json',
      '--persist-to',
      stateDir,
      '--var',
      'CANONICAL_ORIGIN:https://canonical.example',
      '--var',
      'AUTH_SECRET:integration-auth-secret',
      '--var',
      'SECRETS_KEK:integration-secrets-kek',
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
    ],
    {
      cwd: root,
      env: wranglerEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      shell,
    },
  );
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  return { child, port, log: () => output };
}

async function waitReady(instance) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (instance.child.exitCode !== null) {
      throw new Error(`Worker exited before becoming ready:\n${instance.log()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${instance.port}/api/products?limit=1`);
      await response.text();
      if (response.status === 200) return;
    } catch {
      // The dev server is still booting.
    }
    await delay(250);
  }
  throw new Error(`Worker did not become ready:\n${instance.log()}`);
}

async function stopWorker(instance) {
  if (!instance || instance.child.exitCode !== null) return;
  const { child } = instance;
  const signal = (sig) => {
    try {
      if (process.platform !== 'win32') process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      // Already gone.
    }
  };
  signal('SIGTERM');
  await Promise.race([once(child, 'exit'), delay(5000)]);
  if (child.exitCode === null) {
    signal('SIGKILL');
    await Promise.race([once(child, 'exit'), delay(2000)]);
  }
}

async function request(path, init = {}, { retries = 0 } = {}) {
  const url = path.startsWith('http') ? path : `${baseUrl}${path}`;
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
        ...init,
      });
      const text = await response.text();
      return {
        response,
        status: response.status,
        headers: response.headers,
        text,
        bytes: Buffer.byteLength(text),
      };
    } catch (error) {
      if (attempt >= retries) throw error;
      await delay(250);
    }
  }
}

function assertHardened(result, label, cacheControl) {
  for (const [name, expected] of Object.entries(SECURITY_HEADERS)) {
    if (name === 'content-security-policy') {
      // HTML responses also carry Astro's page-specific policy with script and
      // style hashes, appended as a second comma-separated policy.
      const actual = result.headers.get(name) ?? '';
      for (const directive of expected.split('; ')) {
        assert.ok(
          actual.includes(directive),
          `${label}: CSP policy missing "${directive}", got ${actual}`,
        );
      }
      continue;
    }
    assert.equal(
      result.headers.get(name),
      expected,
      `${label}: expected ${name}: ${expected}, got ${result.headers.get(name)}`,
    );
  }
  if (cacheControl !== undefined) {
    assert.equal(
      result.headers.get('cache-control'),
      cacheControl,
      `${label}: cache-control should be "${cacheControl}"`,
    );
  } else {
    assert.ok(result.headers.get('cache-control'), `${label}: missing cache-control`);
  }
}

function cookieAttribute(cookie, name) {
  return cookie
    .split(';')
    .slice(1)
    .map((part) => part.trim())
    .find((part) => part.toLowerCase().startsWith(`${name.toLowerCase()}=`) || part.toLowerCase() === name.toLowerCase());
}

function assertSessionCookie(cookie, label) {
  assert.ok(cookie, `${label}: missing Set-Cookie header`);
  assert.match(cookie, /^admin_session=/, `${label}: wrong cookie name`);
  assert.equal(cookieAttribute(cookie, 'HttpOnly'), 'HttpOnly', `${label}: HttpOnly missing`);
  assert.equal(cookieAttribute(cookie, 'SameSite'), 'SameSite=Lax', `${label}: SameSite=Lax missing`);
  assert.equal(cookieAttribute(cookie, 'Path'), 'Path=/', `${label}: Path=/ missing`);
  assert.equal(cookieAttribute(cookie, 'Max-Age'), 'Max-Age=604800', `${label}: 7-day Max-Age missing`);
}

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(path));
    else out.push(path);
  }
  return out;
}

function checkStaticAssetBudgets() {
  const clientDir = join(root, 'dist', 'client');
  if (!existsSync(clientDir)) {
    throw new Error('dist/client is missing — run `npm run build` before the non-functional gate');
  }
  const assets = walkFiles(clientDir).filter((file) => /\.(css|js)$/.test(file));
  const css = assets.filter((file) => file.endsWith('.css'));
  assert.ok(css.length > 0, 'no built client CSS found');
  const totals = { cssRaw: 0, cssGzip: 0, jsRaw: 0, jsGzip: 0 };
  for (const file of assets) {
    const body = readFileSync(file);
    const gzip = gzipSync(body).byteLength;
    if (file.endsWith('.css')) {
      totals.cssRaw += body.byteLength;
      totals.cssGzip += gzip;
    } else {
      totals.jsRaw += body.byteLength;
      totals.jsGzip += gzip;
    }
  }
  assert.ok(
    totals.cssGzip <= BUDGETS.cssGzipBytes,
    `client CSS gzip ${totals.cssGzip} exceeds budget ${BUDGETS.cssGzipBytes}`,
  );
  assert.ok(
    totals.jsGzip <= BUDGETS.jsGzipBytes,
    `client JS gzip ${totals.jsGzip} exceeds budget ${BUDGETS.jsGzipBytes}`,
  );
  return totals;
}

function percentile(sorted, p) {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

const kib = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;

try {
  const assets = checkStaticAssetBudgets();
  console.log(
    `non-functional assets: CSS ${kib(assets.cssGzip)} gzip / ${kib(assets.cssRaw)} raw, JS ${kib(assets.jsGzip)} gzip / ${kib(assets.jsRaw)} raw`,
  );

  runWrangler(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', stateDir]);
  runWrangler([
    'd1',
    'execute',
    'DB',
    '--local',
    '--persist-to',
    stateDir,
    '--file',
    './seed.sql',
  ]);
  // Keep the storefront out of the first-run setup funnel while leaving the
  // admin credential unset so the bootstrap -> setup -> session path is real.
  runWrangler([
    'd1',
    'execute',
    'DB',
    '--local',
    '--persist-to',
    stateDir,
    '--command',
    "INSERT INTO settings (key, value) VALUES ('setup_complete', '1');",
  ]);

  const port = await freePort();
  worker = startWorker(port);
  await waitReady(worker);
  baseUrl = `http://127.0.0.1:${port}`;

  // Warm the dev proxy so its first-request flake cannot fail a check below.
  await request('/', {}, { retries: 3 });
  const catalog = await request('/api/products?limit=10', {}, { retries: 3 });
  assert.equal(catalog.status, 200);
  const catalogBody = JSON.parse(catalog.text);
  assert.ok(catalogBody.products.length > 0, 'seeded catalog is empty');
  const productId = catalogBody.products.find((product) => product.slug === 'sample-tee')?.id
    ?? catalogBody.products[0].id;

  // ── Security headers across response classes ─────────────────────────────
  const routeChecks = [
    ['/', 200, PUBLIC_CACHE],
    ['/products/sample-tee', 200, PUBLIC_CACHE],
    ['/cart', 200, PRIVATE_CACHE],
    ['/search?q=sample', 200, PUBLIC_CACHE],
    ['/api/products', 200, PUBLIC_CACHE],
    ['/api/products/sample-tee', 200, PUBLIC_CACHE],
    ['/robots.txt', 200, PUBLIC_CACHE],
    ['/sitemap.xml', 200, PUBLIC_CACHE],
    ['/llms.txt', 200, PUBLIC_CACHE],
    ['/admin', 303, PRIVATE_CACHE],
    ['/api/admin/products', 401, PRIVATE_CACHE],
    ['/not-a-route', 404, PRIVATE_CACHE],
  ];
  for (const [path, expectedStatus, cacheControl] of routeChecks) {
    const result = await request(path, {}, { retries: 3 });
    assert.equal(result.status, expectedStatus, `${path} returned HTTP ${result.status}`);
    assertHardened(result, path, cacheControl);
  }
  const legacyRedirect = await request('/product/sample-tee', {}, { retries: 3 });
  assert.equal(legacyRedirect.status, 301);
  assert.equal(legacyRedirect.headers.get('location'), '/products/sample-tee');
  assertHardened(legacyRedirect, '301 redirect', PUBLIC_CACHE);

  // HTML responses carry Astro's page-specific CSP policy with generated
  // inline-script hashes, appended as a second policy to our static one.
  const homePage = await request('/', {}, { retries: 3 });
  const homeCsp = homePage.headers.get('content-security-policy') ?? '';
  assert.match(
    homeCsp,
    /(?:^|, )script-src 'self' https:\/\/challenges\.cloudflare\.com 'sha(?:256|384|512)-/,
    `home page CSP is missing a hashed script-src: ${homeCsp}`,
  );
  assert.match(homeCsp, /style-src 'self' 'unsafe-inline'/, 'home page CSP is missing style-src');

  // ── CSRF and request-size limits ─────────────────────────────────────────
  const crossOrigin = await request('/api/cart', {
    method: 'POST',
    headers: {
      origin: 'https://evil.example',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: '_action=add',
  });
  assert.equal(crossOrigin.status, 403, 'cross-origin form POST must be rejected');
  assert.equal(crossOrigin.headers.get('set-cookie'), null, '403 must not set cookies');
  assertHardened(crossOrigin, 'cross-origin form POST', PRIVATE_CACHE);

  const reservationsBefore = d1Count('SELECT COUNT(*) AS n FROM checkout_reservations;');
  const oversized = await request('/api/checkout', {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      items: [{ slug: 'sample-tee', quantity: 1 }],
      method: 'demo',
      padding: 'a'.repeat(70 * 1024),
    }),
  });
  assert.equal(oversized.status, 413, 'oversized JSON checkout body must return 413');
  assert.match(oversized.text, /too large/i);
  assertHardened(oversized, 'oversized JSON checkout', PRIVATE_CACHE);
  assert.equal(
    d1Count('SELECT COUNT(*) AS n FROM checkout_reservations;'),
    reservationsBefore,
    'oversized checkout body must not create a reservation',
  );

  const malformed = await request('/api/checkout', {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'content-type': 'application/json',
    },
    body: '{bad',
  });
  assert.equal(malformed.status, 400, 'malformed JSON must return 400');
  assertHardened(malformed, 'malformed JSON checkout', PRIVATE_CACHE);

  // ── Cookie hardening ─────────────────────────────────────────────────────
  const cartAdd = await request('/api/cart', {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'content-type': 'application/x-www-form-urlencoded',
      'x-partial': '1',
    },
    body: `_action=add&product_id=${encodeURIComponent(productId)}`,
  });
  assert.equal(cartAdd.status, 204, 'same-origin add-to-cart must succeed');
  const cartCookies = cartAdd.headers.getSetCookie();
  const cartCookie = cartCookies.find((cookie) => cookie.startsWith('cart='));
  const countCookie = cartCookies.find((cookie) => cookie.startsWith('cart_n='));
  assert.ok(cartCookie, 'add-to-cart did not set the cart cookie');
  assert.ok(countCookie, 'add-to-cart did not set the cart count cookie');
  assert.equal(cookieAttribute(cartCookie, 'HttpOnly'), 'HttpOnly');
  assert.equal(cookieAttribute(cartCookie, 'SameSite'), 'SameSite=Lax');
  assert.equal(cookieAttribute(cartCookie, 'Path'), 'Path=/');
  assert.equal(cookieAttribute(cartCookie, 'Max-Age'), 'Max-Age=2592000');
  assert.equal(cookieAttribute(countCookie, 'SameSite'), 'SameSite=Lax');
  assert.equal(cookieAttribute(countCookie, 'HttpOnly'), undefined, 'cart_n must stay script-readable');

  const setup = await request('/admin/setup', {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: `store_name=Non-functional+Store&time_zone=UTC&admin_password=${encodeURIComponent(ADMIN_PASSWORD)}`,
  });
  assert.equal(setup.status, 303);
  assert.equal(setup.headers.get('location'), '/admin?msg=setup-complete');
  assertHardened(setup, '/admin/setup', PRIVATE_CACHE);
  const setupCookie = setup.headers.getSetCookie().find((cookie) => cookie.startsWith('admin_session='));
  assertSessionCookie(setupCookie, 'setup session');

  const adminPage = await request('/admin', {
    headers: { cookie: `admin_session=${setupCookie.split(';')[0].split('=')[1]}` },
  });
  assert.equal(adminPage.status, 200);
  assertHardened(adminPage, 'authenticated /admin', PRIVATE_CACHE);
  assert.ok(adminPage.bytes <= 128 * 1024, 'admin dashboard exceeded its HTML budget');

  const login = await request('/admin/login', {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: `password=${encodeURIComponent(ADMIN_PASSWORD)}`,
  });
  assert.equal(login.status, 303);
  assert.equal(login.headers.get('location'), '/admin');
  assertSessionCookie(
    login.headers.getSetCookie().find((cookie) => cookie.startsWith('admin_session=')),
    'login session',
  );

  // ── Native rate limiting ─────────────────────────────────────────────────
  const limitedIp = '198.51.100.77';
  for (let index = 0; index < 10; index++) {
    const attempt = await request('/admin/login', {
      method: 'POST',
      headers: {
        origin: baseUrl,
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': limitedIp,
      },
      body: 'password=wrong-password',
    });
    assert.equal(attempt.status, 200, `login attempt ${index + 1} should reach the form`);
  }
  const throttled = await request('/admin/login', {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'content-type': 'application/x-www-form-urlencoded',
      'cf-connecting-ip': limitedIp,
    },
    body: 'password=wrong-password',
  });
  assert.equal(throttled.status, 429, '11th auth attempt in 60s must be rate limited');
  assert.equal(throttled.headers.get('retry-after'), '60');
  assertHardened(throttled, 'rate-limited login', PRIVATE_CACHE);
  const otherIp = await request('/admin/login', {
    method: 'POST',
    headers: {
      origin: baseUrl,
      'content-type': 'application/x-www-form-urlencoded',
      'cf-connecting-ip': '198.51.100.78',
    },
    body: 'password=wrong-password',
  });
  assert.equal(otherIp.status, 200, 'rate limit must be scoped per client IP');

  // ── Bounded inputs and error-page hygiene ────────────────────────────────
  const clamped = await request('/api/products?limit=999999&offset=-50');
  assert.equal(clamped.status, 200);
  const clampedBody = JSON.parse(clamped.text);
  assert.equal(clampedBody.limit, 100, 'catalog limit must clamp to 100');
  assert.equal(clampedBody.offset, 0, 'catalog offset must clamp to 0');
  assert.ok(clampedBody.products.length <= 100);

  const notFound = await request('/not-a-route');
  assert.equal(notFound.status, 404);
  assert.match(notFound.headers.get('content-type') ?? '', /^text\/html/);
  for (const leak of ['SQLITE_ERROR', 'D1_ERROR', 'TypeError:', 'ReferenceError:']) {
    assert.ok(!notFound.text.includes(leak), `404 page leaked ${leak}`);
  }
  assert.ok(
    !/\n\s+at\s+[^\n]+:\d+:\d+/.test(notFound.text),
    '404 page leaked a stack trace',
  );

  // ── Response-size budgets ────────────────────────────────────────────────
  const htmlBudgets = [
    ['/', 64 * 1024],
    ['/products/sample-tee', 64 * 1024],
    ['/cart', 64 * 1024],
    ['/search?q=sample', 64 * 1024],
  ];
  for (const [path, budget] of htmlBudgets) {
    const page = await request(path, {}, { retries: 3 });
    assert.equal(page.status, 200, `${path} returned HTTP ${page.status}`);
    assert.ok(
      page.bytes <= budget,
      `${path} HTML ${page.bytes} bytes exceeds budget ${budget}`,
    );
  }

  // ── Latency and concurrent-read stability ────────────────────────────────
  for (let index = 0; index < 5; index++) {
    await request('/api/products?limit=10', {}, { retries: 3 });
  }
  const latencies = [];
  for (let index = 0; index < 30; index++) {
    const started = performance.now();
    const response = await request('/api/products?limit=10', {}, { retries: 3 });
    latencies.push(performance.now() - started);
    assert.equal(response.status, 200);
  }
  latencies.sort((a, b) => a - b);
  const p50 = percentile(latencies, 0.5);
  const p95 = percentile(latencies, 0.95);
  assert.ok(
    p95 <= BUDGETS.apiP95Ms,
    `catalog p95 ${p95.toFixed(1)}ms exceeds ${BUDGETS.apiP95Ms}ms`,
  );

  const concurrent = await Promise.all(
    Array.from({ length: BUDGETS.concurrentRequests }, async () => {
      const response = await request('/api/products?limit=10', {}, { retries: 3 });
      return response.status;
    }),
  );
  assert.ok(
    concurrent.every((status) => status === 200),
    `concurrent catalog reads returned ${concurrent.join(',')}`,
  );

  console.log(
    `non-functional performance: catalog p50 ${p50.toFixed(1)}ms, p95 ${p95.toFixed(1)}ms over ${latencies.length} requests; ${BUDGETS.concurrentRequests} concurrent reads OK`,
  );
  console.log(
    'non-functional checks passed: security headers, cookies, CSRF, body limits, rate limiting, bounded inputs, error hygiene, budgets, latency, concurrency',
  );
} catch (error) {
  if (worker) {
    console.error('--- worker log ---');
    console.error(worker.log());
  }
  throw error;
} finally {
  await stopWorker(worker);
  rmSync(stateDir, { recursive: true, force: true });
}
