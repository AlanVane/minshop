import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// HTTP checkout lifecycle gate: boots the built Worker against isolated D1 and
// exercises concurrent last-unit checkout, replay/idempotency, expired hold
// release via the real cron handler, and the native checkout rate limiter.
const root = resolve(import.meta.dirname, '../..');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const shell = process.platform === 'win32';
const stateDir = mkdtempSync(join(tmpdir(), 'minshop-checkout-http-'));
const wranglerEnv = { ...process.env, X_LOCAL_OBSERVABILITY: 'false' };

const CHECKOUT_RATE_LIMIT = 20;
const SLUGS = {
  lastUnit: 'http-last-unit',
  replay: 'http-replay',
  settle: 'http-settle',
  expired: 'http-expired',
  rateLimit: 'http-ratelimit',
};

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

function d1(sql) {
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
  const parsed = JSON.parse(output);
  return parsed.flatMap((entry) => entry.results ?? []);
}

function d1Value(sql, column) {
  const row = d1(sql)[0];
  assert.ok(row, `no row for: ${sql}`);
  return row[column];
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
      'AUTH_SECRET:checkout-http-auth-secret',
      '--var',
      'SECRETS_KEK:checkout-http-secrets-kek',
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
      // Still booting.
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

async function request(path, init = {}) {
  const url = path.startsWith('http') ? path : `${baseUrl}${path}`;
  return fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000), ...init });
}

async function checkout(slug, { quantity = 1, ip, method = 'demo' } = {}) {
  const response = await request('/api/checkout', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: baseUrl,
      ...(ip ? { 'cf-connecting-ip': ip } : {}),
    },
    body: JSON.stringify({ items: [{ slug, quantity }], method }),
  });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Leave body null so failure messages include the raw response.
  }
  return { response, text, body, status: response.status };
}

function seedProduct(slug, stock) {
  d1(`INSERT INTO products (public_id, name, slug, description, price_cents, stock, active, requires_shipping)
      VALUES ('prod_' || lower(substr(hex(randomblob(10)), 1, 10)), 'Fixture ${slug}', '${slug}', 'checkout-http fixture', 1000, ${stock}, 1, 0);`);
}

function stockOf(slug) {
  return d1Value(`SELECT stock FROM products WHERE slug = '${slug}';`, 'stock');
}

function activeReservations(sqlWhere) {
  return d1Value(
    `SELECT COUNT(*) AS n FROM checkout_reservations WHERE status = 'active' AND ${sqlWhere};`,
    'n',
  );
}

function reservationCount() {
  return d1Value('SELECT COUNT(*) AS n FROM checkout_reservations;', 'n');
}

try {
  if (!existsSync(join(root, 'dist', 'server', 'wrangler.json'))) {
    throw new Error('dist/server/wrangler.json is missing — run `npm run build` first');
  }
  runWrangler(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', stateDir]);
  runWrangler(['d1', 'execute', 'DB', '--local', '--persist-to', stateDir, '--file', './seed.sql']);
  d1("INSERT INTO settings (key, value) VALUES ('setup_complete', '1');");
  seedProduct(SLUGS.lastUnit, 1);
  seedProduct(SLUGS.replay, 1);
  seedProduct(SLUGS.settle, 2);
  seedProduct(SLUGS.expired, 1);
  seedProduct(SLUGS.rateLimit, CHECKOUT_RATE_LIMIT);

  const port = await freePort();
  worker = startWorker(port);
  await waitReady(worker);
  baseUrl = `http://127.0.0.1:${port}`;

  // ── Concurrent checkout for the last unit ────────────────────────────────
  const [first, second] = await Promise.all([
    checkout(SLUGS.lastUnit, { ip: '198.51.100.10' }),
    checkout(SLUGS.lastUnit, { ip: '198.51.100.10' }),
  ]);
  const statuses = [first.status, second.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409], `last-unit statuses: ${statuses.join(',')}`);
  const winner = first.status === 200 ? first : second;
  assert.match(winner.body?.checkout_url ?? '', /\/pay\/otk_/, 'winner must return a pay URL');
  assert.equal(stockOf(SLUGS.lastUnit), 0, 'stock must not go negative after competing checkouts');
  assert.equal(
    activeReservations(`payment_method = 'demo' AND items LIKE '%${SLUGS.lastUnit}%'`),
    1,
    'exactly one active reservation should own the last unit',
  );

  // ── Sequential replay of a sold-out item does not reserve again ──────────
  const replayFirst = await checkout(SLUGS.replay, { ip: '198.51.100.11' });
  assert.equal(replayFirst.status, 200, `replay first failed: ${replayFirst.text}`);
  const replaySecond = await checkout(SLUGS.replay, { ip: '198.51.100.11' });
  assert.equal(replaySecond.status, 409, `sold-out replay should be 409: ${replaySecond.text}`);
  assert.equal(stockOf(SLUGS.replay), 0, 'replayed checkout must not reserve stock twice');

  // ── Demo settlement and duplicate POST idempotency ───────────────────────
  const settleCheckout = await checkout(SLUGS.settle, { ip: '198.51.100.12' });
  assert.equal(settleCheckout.status, 200, `settle checkout failed: ${settleCheckout.text}`);
  assert.equal(stockOf(SLUGS.settle), 1, 'reservation should hold one of the two units');
  const payPath = new URL(settleCheckout.body.checkout_url).pathname;
  assert.match(payPath, /^\/pay\/otk_/);
  const settleForm = {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'outcome=approve&email=checkout-http%40example.com',
  };
  const settled = await request(payPath, settleForm);
  await settled.text();
  assert.equal(settled.status, 303, 'settlement should redirect to the order page');
  assert.match(settled.headers.get('location') ?? '', /^\/order\/otk_/);
  const orderId = d1Value(
    "SELECT public_id FROM orders WHERE email = 'checkout-http@example.com';",
    'public_id',
  );
  assert.ok(orderId, 'settlement must record exactly one order');
  const orderCount = d1Value(
    "SELECT COUNT(*) AS n FROM orders WHERE email = 'checkout-http@example.com';",
    'n',
  );
  assert.equal(orderCount, 1);
  assert.equal(stockOf(SLUGS.settle), 1, 'settlement must not decrement reserved stock twice');

  const replayed = await request(payPath, settleForm);
  await replayed.text();
  assert.equal(replayed.status, 303, 'duplicate pay POST should redirect idempotently');
  assert.equal(
    d1Value("SELECT COUNT(*) AS n FROM orders WHERE email = 'checkout-http@example.com';", 'n'),
    1,
    'duplicate pay POST must not create a second order',
  );
  assert.equal(stockOf(SLUGS.settle), 1, 'duplicate pay POST must not consume more stock');

  // ── Expired hold is released by the cron sweep and becomes purchasable ───
  const expiring = await checkout(SLUGS.expired, { ip: '198.51.100.13' });
  assert.equal(expiring.status, 200, `expiring checkout failed: ${expiring.text}`);
  assert.equal(stockOf(SLUGS.expired), 0);
  d1(
    `UPDATE checkout_reservations SET expires_at = datetime('now', '-1 minute')
      WHERE public_id = '${expiring.body.order_public_id}';`,
  );
  const cron = await request('/cdn-cgi/handler/scheduled');
  await cron.text();
  assert.equal(cron.status, 200, 'scheduled handler should return 200');
  assert.equal(stockOf(SLUGS.expired), 1, 'expired hold must return its unit to stock');
  assert.equal(
    activeReservations(`public_id = '${expiring.body.order_public_id}'`),
    0,
    'expired reservation should no longer be active',
  );
  const repurchased = await checkout(SLUGS.expired, { ip: '198.51.100.13' });
  assert.equal(repurchased.status, 200, `repurchase after expiry failed: ${repurchased.text}`);
  assert.equal(stockOf(SLUGS.expired), 0);

  // ── Native checkout rate limiter: 20/minute per IP ───────────────────────
  const limitedIp = '198.51.100.99';
  for (let index = 0; index < CHECKOUT_RATE_LIMIT; index++) {
    const attempt = await checkout(SLUGS.rateLimit, { ip: limitedIp });
    assert.equal(
      attempt.status,
      200,
      `checkout ${index + 1}/${CHECKOUT_RATE_LIMIT} failed: ${attempt.status} ${attempt.text}`,
    );
  }
  const beforeBlocked = reservationCount();
  const stockBeforeBlocked = stockOf(SLUGS.rateLimit);
  const throttled = await checkout(SLUGS.rateLimit, { ip: limitedIp });
  assert.equal(throttled.status, 429, '21st checkout in 60s should be rate limited');
  assert.equal(throttled.response.headers.get('retry-after'), '60');
  assert.equal(reservationCount(), beforeBlocked, 'rate-limited checkout must not write a reservation');
  assert.equal(stockOf(SLUGS.rateLimit), stockBeforeBlocked, 'rate-limited checkout must not hold stock');

  console.log(
    'checkout HTTP checks passed: last-unit race, replay idempotency, expired hold release, checkout rate limit',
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
