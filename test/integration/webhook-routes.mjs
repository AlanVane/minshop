import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { encryptSecret } from '../../src/features/secrets/crypto.ts';

// Webhook route gate: boots the built Worker against isolated D1 and a local
// fake provider API, then exercises /api/webhook/<rail> for PayPal, SumUp,
// OpenNode, CHIP, Paystack, and phoenixd Lightning. No external network or
// real credentials; signatures use each adapter's real algorithm.
const root = resolve(import.meta.dirname, '../..');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const shell = process.platform === 'win32';
const stateDir = mkdtempSync(join(tmpdir(), 'minshop-webhook-routes-'));
const wranglerEnv = { ...process.env, X_LOCAL_OBSERVABILITY: 'false' };
const KEK = 'webhook-routes-secrets-kek';
const FIXTURE_MYR = join(root, 'test', 'fixtures', 'store-config-myr.ts');

let worker = null;
let fakeServer = null;
let baseUrl = '';
let myrBuilt = false;
const fakeState = {
  phoenixPaid: new Map([['LN-HASH-1', false]]),
  requests: [],
};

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

function q(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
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
  return JSON.parse(output).flatMap((entry) => entry.results ?? []);
}

function d1Value(sql, column) {
  const row = d1(sql)[0];
  assert.ok(row, `no row for: ${sql}`);
  return row[column];
}

function orderCount(sessionId) {
  return d1Value(
    `SELECT COUNT(*) AS n FROM orders WHERE provider_session_id = ${q(sessionId)};`,
    'n',
  );
}

function orderRow(sessionId) {
  const row = d1(
    `SELECT provider_session_id, status, payment_method, provider_payment_id, email
       FROM orders WHERE provider_session_id = ${q(sessionId)};`,
  )[0];
  assert.ok(row, `no order recorded for ${sessionId}`);
  return row;
}

function pendingStatus(paymentHash) {
  return d1Value(
    `SELECT status FROM pending_payments WHERE payment_hash = ${q(paymentHash)};`,
    'status',
  );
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

async function startFakeApi() {
  const port = await freePort();
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    fakeState.requests.push({ method: req.method, url: req.url, body });
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (req.method === 'POST' && url.pathname === '/v1/oauth2/token') {
      return json(200, { access_token: 'fake-paypal-token', expires_in: 3600 });
    }
    if (req.method === 'POST' && url.pathname === '/v1/notifications/verify-webhook-signature') {
      let parsed = {};
      try {
        parsed = JSON.parse(body);
      } catch {
        return json(400, { error: 'bad json' });
      }
      return json(200, {
        verification_status: parsed.transmission_sig === 'good-sig' ? 'SUCCESS' : 'FAILURE',
      });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/v1/charge/')) {
      const id = decodeURIComponent(url.pathname.split('/').pop());
      const status = id === 'ON-PAID-1' ? 'paid' : 'processing';
      return json(200, { data: { id, status } });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/v0.1/checkouts/')) {
      const id = decodeURIComponent(url.pathname.split('/').pop());
      if (id !== 'SU-PAID-1') return json(404, { error: 'unknown checkout' });
      return json(200, {
        id,
        status: 'PAID',
        amount: 12.34,
        currency: 'USD',
        transaction_code: 'SU-TX-1',
      });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/transaction/verify/')) {
      const reference = decodeURIComponent(url.pathname.split('/').pop());
      if (reference !== 'paystack-ref-1') return json(404, { error: 'unknown reference' });
      return json(200, {
        status: true,
        message: 'ok',
        data: {
          id: 555,
          status: 'success',
          reference,
          amount: 1234,
          currency: 'USD',
          customer: { email: 'paystack@example.com' },
        },
      });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/payments/incoming/')) {
      const hash = decodeURIComponent(url.pathname.split('/').pop());
      if (!fakeState.phoenixPaid.has(hash)) return json(404, {});
      return json(200, { isPaid: fakeState.phoenixPaid.get(hash), receivedSat: 1000 });
    }
    return json(404, { error: `unhandled ${req.method} ${url.pathname}` });
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolveListen);
  });
  fakeServer = server;
  return `http://127.0.0.1:${port}`;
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
      'AUTH_SECRET:webhook-routes-auth-secret',
      '--var',
      `SECRETS_KEK:${KEK}`,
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

async function post(path, body, headers = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  return { status: response.status, text, response };
}

function hmacHex(algorithm, secret, message) {
  return crypto.createHmac(algorithm, secret).update(message).digest('hex');
}

function buildWorker(override) {
  const env = { ...wranglerEnv };
  if (override) env.MINSHOP_STORE_CONFIG_OVERRIDE = override;
  else delete env.MINSHOP_STORE_CONFIG_OVERRIDE;
  const result = spawnSync(npx, ['astro', 'build'], {
    cwd: root,
    env,
    encoding: 'utf8',
    shell,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`astro build failed (${result.status})\n${result.stdout}\n${result.stderr}`);
  }
}

function seedPending({ publicId, paymentHash, backend, currency = 'usd', email, productId }) {
  const items = JSON.stringify([
    { id: productId, q: 1, n: 'Webhook Fixture', p: 1234 },
  ]);
  d1(`INSERT INTO pending_payments
        (public_id, payment_hash, backend, bolt11, amount_sat, amount_total_cents, currency, email, items, status, expires_at)
      VALUES (${q(publicId)}, ${q(paymentHash)}, ${q(backend)}, NULL, NULL, 1234, ${q(currency)}, ${q(email)}, ${q(items)}, 'pending', datetime('now', '+1 hour'));`);
}

try {
  if (!existsSync(join(root, 'dist', 'server', 'wrangler.json'))) {
    throw new Error('dist/server/wrangler.json is missing — run `npm run build` first');
  }
  const fakeBase = await startFakeApi();
  runWrangler(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', stateDir]);
  runWrangler(['d1', 'execute', 'DB', '--local', '--persist-to', stateDir, '--file', './seed.sql']);
  d1("INSERT INTO settings (key, value) VALUES ('setup_complete', '1');");
  d1(`INSERT INTO products (public_id, name, slug, description, price_cents, stock, active, requires_shipping)
      VALUES ('prod_' || lower(substr(hex(randomblob(10)), 1, 10)), 'Webhook Fixture', 'webhook-fixture', 'webhook fixture', 1234, 100, 1, 0);`);
  const productId = d1Value("SELECT id FROM products WHERE slug = 'webhook-fixture';", 'id');

  const chipKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const chipPublicKey = chipKeys.publicKey.export({ type: 'spki', format: 'pem' });

  seedPending({
    publicId: 'ord_webhookpaypal',
    paymentHash: 'PP-ORDER-1',
    backend: 'paypal',
    email: 'paypal@example.com',
    productId,
  });
  seedPending({
    publicId: 'ord_webhooksumup',
    paymentHash: 'SU-PAID-1',
    backend: 'sumup',
    email: 'sumup@example.com',
    productId,
  });
  seedPending({
    publicId: 'ord_webhookopennode',
    paymentHash: 'ON-PAID-1',
    backend: 'opennode',
    email: 'opennode@example.com',
    productId,
  });
  seedPending({
    publicId: 'ord_webhookpaystack',
    paymentHash: 'paystack-ref-1',
    backend: 'paystack',
    email: 'paystack@example.com',
    productId,
  });
  seedPending({
    publicId: 'ord_webhooklightning',
    paymentHash: 'LN-HASH-1',
    backend: 'phoenixd',
    email: 'lightning@example.com',
    productId,
  });
  seedPending({
    publicId: 'ord_webhookchip',
    paymentHash: 'CHIP-PUR-1',
    backend: 'chip',
    currency: 'myr',
    email: 'chip@example.com',
    productId,
  });

  const port = await freePort();
  worker = startWorker(port);
  await waitReady(worker);
  baseUrl = `http://127.0.0.1:${port}`;

  // ── Unconfigured rails fail closed ───────────────────────────────────────
  for (const rail of ['paypal', 'sumup', 'opennode', 'chip', 'paystack', 'lightning']) {
    const result = await post(`/api/webhook/${rail}`, '{}');
    assert.equal(result.status, 404, `unconfigured ${rail} webhook should be 404`);
    assert.match(result.text, /Unknown or unconfigured payment method/);
  }

  // ── Configure secrets and local API bases ────────────────────────────────
  const secrets = {
    sumup_api_key: 'sumup_test_key',
    paystack_secret_key: 'sk_test_paystack',
    paystack_webhook_secret: 'whsec_paystack_test',
    opennode_api_key: 'opennode_test_key',
    paypal_client_id: 'paypal_test_client',
    paypal_client_secret: 'paypal_test_secret',
    paypal_webhook_id: 'paypal_webhook_id',
    chip_api_key: 'chip_test_key',
    chip_webhook_public_key: chipPublicKey,
    phoenixd_password: 'phoenix-test-password',
  };
  const statements = [];
  for (const [name, value] of Object.entries(secrets)) {
    statements.push(
      `INSERT OR REPLACE INTO settings (key, value) VALUES (${q(`enc:${name}`)}, ${q(await encryptSecret(KEK, value))});`,
    );
  }
  const settings = {
    sumup_merchant_code: 'merchant_test',
    sumup_api_url: fakeBase,
    paystack_api_url: fakeBase,
    opennode_api_url: fakeBase,
    paypal_api_url: fakeBase,
    chip_brand_id: 'brand_test',
    chip_api_url: fakeBase,
    phoenixd_url: fakeBase,
    lightning_backend: 'phoenixd',
  };
  for (const [name, value] of Object.entries(settings)) {
    statements.push(
      `INSERT OR REPLACE INTO settings (key, value) VALUES (${q(name)}, ${q(value)});`,
    );
  }
  const sqlFile = join(stateDir, 'webhook-secrets.sql');
  writeFileSync(sqlFile, `${statements.join('\n')}\n`);
  runWrangler(['d1', 'execute', 'DB', '--local', '--persist-to', stateDir, '--file', sqlFile]);

  // ── PayPal: reject → accept → replay ─────────────────────────────────────
  const paypalEvent = JSON.stringify({
    event_type: 'PAYMENT.CAPTURE.COMPLETED',
    resource: {
      id: 'CAPTURE-1',
      status: 'COMPLETED',
      amount: { value: '12.34', currency_code: 'USD' },
      supplementary_data: { related_ids: { order_id: 'PP-ORDER-1' } },
    },
  });
  const paypalHeaders = {
    'paypal-auth-algo': 'SHA256withRSA',
    'paypal-cert-url': `${fakeBase}/cert`,
    'paypal-transmission-id': 'tx-1',
    'paypal-transmission-sig': 'good-sig',
    'paypal-transmission-time': '2026-01-01T00:00:00Z',
  };
  assert.equal(
    (await post('/api/webhook/paypal', paypalEvent)).status,
    400,
    'PayPal webhook without signature headers must be rejected',
  );
  assert.equal(
    (await post('/api/webhook/paypal', paypalEvent, { ...paypalHeaders, 'paypal-transmission-sig': 'bad-sig' })).status,
    400,
    'PayPal webhook with a failed verification must be rejected',
  );
  assert.equal(
    (await post('/api/webhook/paypal', '{bad', paypalHeaders)).status,
    400,
    'PayPal malformed payload must be rejected',
  );
  assert.equal(orderCount('PP-ORDER-1'), 0, 'rejected PayPal events must not write an order');
  for (let attempt = 0; attempt < 2; attempt++) {
    const accepted = await post('/api/webhook/paypal', paypalEvent, paypalHeaders);
    assert.equal(accepted.status, 200, `PayPal accepted webhook returned ${accepted.status}: ${accepted.text}`);
    assert.equal(accepted.text, 'ok');
  }
  assert.equal(orderCount('PP-ORDER-1'), 1, 'PayPal replay must not create a second order');
  assert.deepEqual(
    orderRow('PP-ORDER-1'),
    {
      provider_session_id: 'PP-ORDER-1',
      status: 'paid',
      payment_method: 'paypal',
      provider_payment_id: 'CAPTURE-1',
      email: 'paypal@example.com',
    },
  );
  assert.equal(pendingStatus('PP-ORDER-1'), 'settled');

  // ── SumUp: reject malformed → accept → replay ────────────────────────────
  assert.equal((await post('/api/webhook/sumup', '{bad')).status, 400);
  assert.equal((await post('/api/webhook/sumup', '{}')).status, 400);
  assert.equal(orderCount('SU-PAID-1'), 0);
  const sumupEvent = JSON.stringify({ event_type: 'CHECKOUT_STATUS_CHANGED', id: 'SU-PAID-1' });
  for (let attempt = 0; attempt < 2; attempt++) {
    const accepted = await post('/api/webhook/sumup', sumupEvent);
    assert.equal(accepted.status, 200, `SumUp accepted webhook returned ${accepted.status}: ${accepted.text}`);
  }
  assert.equal(orderCount('SU-PAID-1'), 1, 'SumUp replay must not create a second order');
  assert.equal(orderRow('SU-PAID-1').payment_method, 'sumup');
  assert.equal(orderRow('SU-PAID-1').provider_payment_id, 'SU-TX-1');
  assert.equal(pendingStatus('SU-PAID-1'), 'settled');

  // ── OpenNode: reject → accept → replay ───────────────────────────────────
  const opennodeSignature = hmacHex('sha256', secrets.opennode_api_key, 'ON-PAID-1');
  const opennodePayload = `id=ON-PAID-1&hashed_order=${opennodeSignature}`;
  assert.equal((await post('/api/webhook/opennode', 'id=ON-PAID-1')).status, 400);
  assert.equal(
    (await post('/api/webhook/opennode', 'id=ON-PAID-1&hashed_order=deadbeef')).status,
    400,
  );
  assert.equal((await post('/api/webhook/opennode', 'not-a-form')).status, 400);
  assert.equal(orderCount('ON-PAID-1'), 0);
  const opennodeHeaders = { 'content-type': 'application/x-www-form-urlencoded' };
  for (let attempt = 0; attempt < 2; attempt++) {
    const accepted = await post('/api/webhook/opennode', opennodePayload, opennodeHeaders);
    assert.equal(accepted.status, 200, `OpenNode accepted webhook returned ${accepted.status}: ${accepted.text}`);
  }
  assert.equal(orderCount('ON-PAID-1'), 1, 'OpenNode replay must not create a second order');
  assert.equal(orderRow('ON-PAID-1').payment_method, 'opennode');
  assert.equal(pendingStatus('ON-PAID-1'), 'settled');

  // ── Paystack: reject → accept → replay ───────────────────────────────────
  const paystackBody = JSON.stringify({
    event: 'charge.success',
    data: { reference: 'paystack-ref-1' },
  });
  const paystackTimestamp = Math.floor(Date.now() / 1000);
  const paystackSignature = hmacHex(
    'sha512',
    secrets.paystack_webhook_secret,
    `${paystackTimestamp}.${paystackBody}`,
  );
  const paystackHeaders = {
    'paystack-signature': `t=${paystackTimestamp},v1=${paystackSignature}`,
  };
  assert.equal((await post('/api/webhook/paystack', paystackBody)).status, 400);
  assert.equal(
    (await post('/api/webhook/paystack', paystackBody, { 'paystack-signature': 't=1,v1=deadbeef' }))
      .status,
    400,
  );
  assert.equal(
    (await post('/api/webhook/paystack', '{bad', paystackHeaders)).status,
    400,
  );
  assert.equal(orderCount('paystack-ref-1'), 0);
  for (let attempt = 0; attempt < 2; attempt++) {
    const accepted = await post('/api/webhook/paystack', paystackBody, paystackHeaders);
    assert.equal(accepted.status, 200, `Paystack accepted webhook returned ${accepted.status}: ${accepted.text}`);
  }
  assert.equal(orderCount('paystack-ref-1'), 1, 'Paystack replay must not create a second order');
  assert.equal(orderRow('paystack-ref-1').payment_method, 'paystack');
  assert.equal(orderRow('paystack-ref-1').provider_payment_id, '555');
  assert.equal(pendingStatus('paystack-ref-1'), 'settled');

  // ── Lightning (phoenixd): signed nudge, node authority, replay ───────────
  const lightningPayload = JSON.stringify({
    type: 'payment_received',
    paymentHash: 'LN-HASH-1',
  });
  const lightningSignature = hmacHex('sha256', secrets.phoenixd_password, lightningPayload);
  const lightningHeaders = { 'X-Phoenix-Signature': lightningSignature };
  assert.equal((await post('/api/webhook/lightning', lightningPayload)).status, 400);
  assert.equal(
    (await post('/api/webhook/lightning', lightningPayload, { 'X-Phoenix-Signature': 'deadbeef' }))
      .status,
    400,
  );
  assert.equal(
    (await post('/api/webhook/lightning', '{bad', {
      'X-Phoenix-Signature': hmacHex('sha256', secrets.phoenixd_password, '{bad'),
    })).status,
    400,
  );
  assert.equal(orderCount('LN-HASH-1'), 0);
  // Node still says unpaid: the webhook is a nudge, not settlement authority.
  const unconfirmed = await post('/api/webhook/lightning', lightningPayload, lightningHeaders);
  assert.equal(unconfirmed.status, 200, `Lightning unpaid webhook should be 200: ${unconfirmed.text}`);
  assert.equal(orderCount('LN-HASH-1'), 0, 'unpaid node state must not record an order');
  fakeState.phoenixPaid.set('LN-HASH-1', true);
  for (let attempt = 0; attempt < 2; attempt++) {
    const accepted = await post('/api/webhook/lightning', lightningPayload, lightningHeaders);
    assert.equal(accepted.status, 200, `Lightning paid webhook returned ${accepted.status}: ${accepted.text}`);
  }
  assert.equal(orderCount('LN-HASH-1'), 1, 'Lightning replay must not create a second order');
  assert.equal(orderRow('LN-HASH-1').payment_method, 'lightning');
  assert.equal(pendingStatus('LN-HASH-1'), 'settled');

  // ── CHIP (MYR-gated): build with an MYR store config override ────────────
  await stopWorker(worker);
  worker = null;
  buildWorker(FIXTURE_MYR);
  myrBuilt = true;
  const myrPort = await freePort();
  worker = startWorker(myrPort);
  await waitReady(worker);
  baseUrl = `http://127.0.0.1:${myrPort}`;

  const chipPayload = JSON.stringify({
    event_type: 'purchase.paid',
    id: 'CHIP-PUR-1',
    status: 'paid',
    purchase: { total: 1234, currency: 'MYR' },
    client: { email: 'chip@example.com' },
  });
  const chipSignature = crypto
    .sign('sha256', Buffer.from(chipPayload), chipKeys.privateKey)
    .toString('base64');
  assert.equal((await post('/api/webhook/chip', chipPayload)).status, 400);
  assert.equal(
    (await post('/api/webhook/chip', chipPayload, { 'x-signature': 'not-a-signature' })).status,
    400,
  );
  assert.equal(
    (await post('/api/webhook/chip', '{bad', {
      'x-signature': crypto
        .sign('sha256', Buffer.from('{bad'), chipKeys.privateKey)
        .toString('base64'),
    })).status,
    400,
  );
  assert.equal(orderCount('CHIP-PUR-1'), 0);
  for (let attempt = 0; attempt < 2; attempt++) {
    const accepted = await post('/api/webhook/chip', chipPayload, { 'x-signature': chipSignature });
    assert.equal(accepted.status, 200, `CHIP accepted webhook returned ${accepted.status}: ${accepted.text}`);
  }
  assert.equal(orderCount('CHIP-PUR-1'), 1, 'CHIP replay must not create a second order');
  assert.equal(orderRow('CHIP-PUR-1').payment_method, 'chip');
  assert.equal(pendingStatus('CHIP-PUR-1'), 'settled');

  console.log(
    'webhook route checks passed: PayPal, SumUp, OpenNode, Paystack, Lightning (phoenixd), CHIP',
  );
} catch (error) {
  if (worker) {
    console.error('--- worker log ---');
    console.error(worker.log());
  }
  throw error;
} finally {
  await stopWorker(worker);
  if (fakeServer) await new Promise((resolveClose) => fakeServer.close(resolveClose));
  if (myrBuilt) {
    try {
      buildWorker(null);
    } catch (error) {
      console.error('Failed to rebuild default Worker after MYR fixture build:', error);
    }
  }
  rmSync(stateDir, { recursive: true, force: true });
}
