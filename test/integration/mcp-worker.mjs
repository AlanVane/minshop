import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { storeOverrides } from '../../src/store.config.ts';
import { DEFAULT_CURRENCY } from '../../src/money.ts';

// MCP worker behavior gate: boot the standalone MCP Worker against an isolated
// D1 database and a fake storefront HTTP server, then exercise the real
// streamable-HTTP MCP protocol over fetch. This covers the two auth tiers, the
// buyer proxy boundary, operator D1 tools, session tier immutability, and rate
// limiting without duplicating the storefront's own integration gate.
const root = resolve(import.meta.dirname, '../..');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const shell = process.platform === 'win32';
const stateDir = mkdtempSync(join(tmpdir(), 'minshop-mcp-behavior-'));
const configPath = resolve(root, 'mcp', `.wrangler-behavior-${process.pid}.jsonc`);
const dbName = `minshop-mcp-behavior-${process.pid}`;
const token = 'mcp-behavior-token-secret';
const storeCurrency = storeOverrides.currency ?? DEFAULT_CURRENCY;

const BUYER_TOOLS = [
  'browse_products',
  'get_product_details',
  'payment_methods',
  'create_checkout',
  'check_order_status',
];
const OPERATOR_TOOLS = [
  'list_products',
  'get_product',
  'list_orders',
  'get_order',
  'order_stats',
  'daily_totals',
  'create_product',
  'update_product',
  'fulfill_order',
];
const ALL_TOOLS = [...BUYER_TOOLS, ...OPERATOR_TOOLS];

const NUMERIC_PRODUCT_ERROR =
  'Numeric row IDs are not accepted. Pass the prod_… public ID (or the slug).';
const NUMERIC_ORDER_ERROR =
  'Numeric row IDs are not accepted. Pass the ord_… public ID (or a legacy order public ID).';

const wranglerEnv = {
  ...process.env,
  X_LOCAL_OBSERVABILITY: 'false',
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

function writeConfig({ mcpToken }) {
  const config = {
    name: 'minshop-mcp-behavior',
    main: 'src/index.ts',
    compatibility_date: '2026-07-20',
    compatibility_flags: ['nodejs_compat'],
    observability: { enabled: false },
    vars: {
      STOREFRONT_URL: storefrontUrl,
      ...(mcpToken ? { MCP_TOKEN: mcpToken } : {}),
    },
    unsafe: {
      bindings: [
        {
          name: 'MCP_RATE_LIMITER',
          type: 'ratelimit',
          namespace_id: '2001',
          simple: { limit: 30, period: 60 },
        },
      ],
    },
    durable_objects: {
      bindings: [{ name: 'STORE_MCP', class_name: 'StoreMcp' }],
    },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['StoreMcp'] }],
    d1_databases: [
      {
        binding: 'DB',
        database_name: dbName,
        migrations_dir: '../migrations',
      },
    ],
  };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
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
      configPath,
      '--persist-to',
      stateDir,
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

async function waitReady(worker) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (worker.child.exitCode !== null) {
      throw new Error(`MCP worker exited before becoming ready:\n${worker.log()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${worker.port}/`);
      await response.text();
      if (response.status === 404) return;
    } catch {
      // The dev server is still booting.
    }
    await delay(250);
  }
  throw new Error(`MCP worker did not become ready:\n${worker.log()}`);
}

async function stopWorker(worker) {
  if (!worker || worker.child.exitCode !== null) return;
  const { child } = worker;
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

let rpcId = 1;

function parseMcpBody(text, expectedId) {
  const messages = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    try {
      messages.push(JSON.parse(payload));
    } catch {
      // Ignore keepalive / non-message frames.
    }
  }
  if (messages.length) {
    return messages.find((message) => expectedId !== undefined && message?.id === expectedId) ?? messages[0];
  }
  if (text.trim()) {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
  return null;
}

async function postMcp(port, body, { sessionId, token: bearer, ip } = {}) {
  const headers = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (ip) headers['cf-connecting-ip'] = ip;
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return {
    response,
    status: response.status,
    text,
    message: parseMcpBody(text, body.id),
    sessionId: response.headers.get('mcp-session-id'),
  };
}

async function initializeSession(port, transport = {}) {
  const id = rpcId++;
  const response = await postMcp(
    port,
    {
      jsonrpc: '2.0',
      id,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'mcp-behavior-test', version: '1.0.0' },
      },
    },
    transport,
  );
  assert.equal(response.status, 200, `initialize failed: ${response.text}`);
  assert.ok(response.message?.result, `initialize returned no result: ${response.text}`);
  assert.equal(response.message.result.serverInfo.name, 'minshop');
  assert.equal(response.message.result.serverInfo.version, '2.0.0');
  assert.ok(response.sessionId, 'initialize response has no mcp-session-id header');

  const session = { ...transport, sessionId: response.sessionId };
  const ack = await postMcp(
    port,
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    session,
  );
  assert.equal(ack.status, 202, `notifications/initialized returned ${ack.status}: ${ack.text}`);
  return { session, initialize: response.message.result };
}

async function rpc(port, session, method, params, overrides = {}) {
  const id = rpcId++;
  const body = { jsonrpc: '2.0', id, method };
  if (params !== undefined) body.params = params;
  const response = await postMcp(port, body, { ...session, ...overrides });
  assert.equal(response.status, 200, `${method} returned HTTP ${response.status}: ${response.text}`);
  assert.ok(response.message, `${method} returned no JSON-RPC message: ${response.text}`);
  assert.equal(response.message.error, undefined, `${method} returned error: ${response.text}`);
  return response.message.result;
}

async function listTools(port, session, overrides = {}) {
  const result = await rpc(port, session, 'tools/list', undefined, overrides);
  return result.tools.map((tool) => tool.name);
}

function decodeToolResult(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  const text = content
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n');
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Some tools return a plain message on purpose (e.g. missing id).
  }
  return { text, json, isError: result?.isError === true };
}

async function callTool(port, session, name, args = {}, overrides = {}) {
  const result = await rpc(port, session, 'tools/call', { name, arguments: args }, overrides);
  return decodeToolResult(result);
}

async function callToolJson(port, session, name, args = {}, overrides = {}) {
  const decoded = await callTool(port, session, name, args, overrides);
  assert.equal(decoded.isError, false, `${name} returned a tool error: ${decoded.text}`);
  assert.notEqual(decoded.json, null, `${name} did not return JSON: ${decoded.text}`);
  return decoded.json;
}

async function callToolText(port, session, name, args = {}) {
  const decoded = await callTool(port, session, name, args);
  assert.equal(decoded.isError, false, `${name} returned a tool error: ${decoded.text}`);
  assert.equal(decoded.json, null, `${name} unexpectedly returned JSON: ${decoded.text}`);
  return decoded.text;
}

function exactKeys(object) {
  return Object.keys(object).sort();
}

let fakeStorefront;
let fakeRequests = [];
let storefrontUrl;
let worker;

const seedSql = `
INSERT INTO products (
  public_id, name, slug, description, currency, price_cents, stock, active,
  variant_label, weight_grams, requires_shipping, members_only, updated_at, created_at
) VALUES
  (
    'prod_0000000001', 'Fixture Tee', 'fixture-tee', 'Cotton tee', 'gbp', 2500, 7, 1,
    'Size', 200, 1, 0, datetime('now', '-1 day'), datetime('now', '-1 day')
  ),
  (
    'prod_0000000002', 'Hidden Mug', 'hidden-mug', NULL, 'usd', 1200, 0, 0,
    NULL, NULL, 0, 0, datetime('now'), datetime('now')
  );

INSERT INTO orders (
  public_id, provider_session_id, email, amount_total_cents, shipping_cents,
  shipping_label, discount_cents, tax_cents, currency, status, payment_method,
  provider_payment_id, provider_refunded_cents, external_refunded_cents,
  fulfillment_status, delivery_method, ship_address, created_at
) VALUES
  (
    'ord_0000000001', 'cs_mcp_1', 'buyer@example.com', 5000, 500,
    'Standard', 100, 200, 'usd', 'paid', 'stripe',
    'pi_mcp_1', 1000, 500,
    'unfulfilled', 'shipping',
    '{"line1":"1 Main St","city":"London","postalCode":"SW1A 1AA","country":"GB"}',
    datetime('now', '-1 day')
  ),
  (
    'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', 'cs_mcp_2', 'legacy@example.com', 1800, 0,
    NULL, 0, 0, 'usd', 'paid', 'lightning',
    NULL, 0, 0,
    'unfulfilled', 'pickup',
    '{bad json',
    datetime('now')
  );

INSERT INTO order_items (
  order_id, product_id, name, price_cents, quantity, public_id, requires_shipping
)
SELECT id, (SELECT id FROM products WHERE slug = 'fixture-tee'),
       'Fixture Tee', 2500, 2, 'itm_0000000001', 1
  FROM orders WHERE public_id = 'ord_0000000001';

INSERT INTO order_items (
  order_id, product_id, name, price_cents, quantity, public_id, requires_shipping
)
SELECT id, NULL, 'Gift wrap', 500, 1, 'itm_0000000002', 0
  FROM orders WHERE public_id = 'ord_0000000001';

INSERT INTO refunds (
  public_id, order_id, kind, status, amount_cents, provider, reason, note,
  created_by, idempotency_key, created_at, updated_at
)
SELECT 'rfnd_0000000001', id, 'provider_sync', 'succeeded', 1000, 'stripe',
       'customer request', 'partial refund', 'admin', 'mcp-refund-1',
       datetime('now', '-1 day'), datetime('now', '-1 day')
  FROM orders WHERE public_id = 'ord_0000000001';

INSERT INTO refunds (
  public_id, order_id, kind, status, amount_cents, provider, reason, note,
  created_by, idempotency_key, created_at, updated_at
)
SELECT '11111111-2222-4333-8444-555555555555', id, 'manual_external', 'succeeded',
       500, NULL, 'goodwill', NULL, 'admin', 'mcp-refund-2',
       datetime('now'), datetime('now')
  FROM orders WHERE public_id = 'ord_0000000001';
`;

try {
  fakeStorefront = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');

    if (url.pathname === '/api/products' && url.searchParams.get('q') === 'trigger-error') {
      response.writeHead(502, { 'content-type': 'text/plain' });
      response.end('x'.repeat(600));
      return;
    }

    let body = null;
    if (bodyText) {
      try {
        body = JSON.parse(bodyText);
      } catch {
        body = bodyText;
      }
    }
    const echo = {
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body,
      contentType: request.headers['content-type'] ?? null,
    };
    fakeRequests = [...fakeRequests, echo];
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ echo }));
  });
  await new Promise((resolveListen, reject) => {
    fakeStorefront.once('error', reject);
    fakeStorefront.listen(0, '127.0.0.1', resolveListen);
  });
  const address = fakeStorefront.address();
  assert(address && typeof address === 'object');
  storefrontUrl = `http://127.0.0.1:${address.port}/`;

  // Phase 1: no MCP_TOKEN configured. Buyer tier still sells; operator auth
  // fails closed with 503 instead of disabling the whole server.
  writeConfig({ mcpToken: null });
  runWrangler([
    'd1',
    'migrations',
    'apply',
    'DB',
    '--local',
    '--persist-to',
    stateDir,
    '--config',
    configPath,
  ]);
  const seedPath = join(stateDir, 'seed.sql');
  writeFileSync(seedPath, seedSql);
  runWrangler([
    'd1',
    'execute',
    'DB',
    '--local',
    '--persist-to',
    stateDir,
    '--config',
    configPath,
    '--file',
    seedPath,
  ]);

  const noTokenPort = await freePort();
  worker = startWorker(noTokenPort);
  await waitReady(worker);

  const rootResponse = await fetch(`http://127.0.0.1:${noTokenPort}/`);
  assert.equal(rootResponse.status, 404);
  const rootText = await rootResponse.text();
  assert.match(rootText, /minshop MCP server/);
  assert.match(rootText, /POST \/mcp/);

  const unavailable = await postMcp(
    noTokenPort,
    {
      jsonrpc: '2.0',
      id: rpcId++,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'mcp-behavior-test', version: '1.0.0' },
      },
    },
    { token },
  );
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.text, 'Operator tools unavailable: MCP_TOKEN is not set.');

  const buyerNoToken = await initializeSession(noTokenPort, { ip: '198.51.100.21' });
  assert.deepEqual(await listTools(noTokenPort, buyerNoToken.session), BUYER_TOOLS);
  const noTokenEcho = await callToolJson(
    noTokenPort,
    buyerNoToken.session,
    'payment_methods',
    {},
  );
  assert.deepEqual(noTokenEcho.echo, {
    method: 'GET',
    path: '/api/checkout',
    query: {},
    body: null,
    contentType: null,
  });

  await stopWorker(worker);
  worker = null;

  // Phase 2: operator token configured. The full tier split, buyer proxy,
  // D1-backed operator tools, and buyer rate limiter are exercised.
  writeConfig({ mcpToken: token });
  const port = await freePort();
  worker = startWorker(port);
  await waitReady(worker);

  const invalidBearer = await postMcp(
    port,
    {
      jsonrpc: '2.0',
      id: rpcId++,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'mcp-behavior-test', version: '1.0.0' },
      },
    },
    { token: 'wrong-token' },
  );
  assert.equal(invalidBearer.status, 401);
  assert.equal(invalidBearer.text, 'Unauthorized');

  const operator = await initializeSession(port, { token });
  assert.deepEqual(await listTools(port, operator.session), ALL_TOOLS);

  const buyer = await initializeSession(port, { ip: '198.51.100.20' });
  assert.deepEqual(await listTools(port, buyer.session), BUYER_TOOLS);

  // A buyer session cannot escalate by adding a valid token on a later request.
  const escalatedTools = await listTools(port, buyer.session, { token });
  assert.deepEqual(escalatedTools, BUYER_TOOLS);
  const hiddenOperatorTool = await callTool(
    port,
    buyer.session,
    'list_orders',
    {},
    { token },
  );
  assert.equal(hiddenOperatorTool.isError, true);
  assert.match(hiddenOperatorTool.text, /Tool list_orders not found/);

  fakeRequests = [];

  // Buyer tools proxy the public storefront API and return its JSON verbatim.
  const browse = await callToolJson(port, buyer.session, 'browse_products', {
    q: 'beanie',
    limit: 2,
    offset: 3,
  });
  assert.deepEqual(browse.echo, {
    method: 'GET',
    path: '/api/products',
    query: { q: 'beanie', limit: '2', offset: '3' },
    body: null,
    contentType: null,
  });

  const browseAll = await callToolJson(port, buyer.session, 'browse_products', {});
  assert.deepEqual(browseAll.echo.query, {});
  assert.equal(browseAll.echo.path, '/api/products');

  const details = await callToolJson(port, buyer.session, 'get_product_details', {
    slug: 'a b/c',
  });
  assert.equal(details.echo.path, '/api/products/a%20b%2Fc');
  assert.equal(details.echo.method, 'GET');

  const methods = await callToolJson(port, buyer.session, 'payment_methods', {});
  assert.equal(methods.echo.path, '/api/checkout');

  const checkoutArgs = {
    items: [{ product_id: 'prod_0000000001', quantity: 2 }],
    method: 'demo',
    discount_code: 'SAVE',
    ship_to: { line1: '1 Main St', country: 'GB' },
  };
  const checkout = await callToolJson(port, buyer.session, 'create_checkout', checkoutArgs);
  assert.equal(checkout.echo.method, 'POST');
  assert.equal(checkout.echo.path, '/api/checkout');
  assert.equal(checkout.echo.contentType, 'application/json');
  assert.deepEqual(checkout.echo.body, checkoutArgs);

  const status = await callToolJson(port, buyer.session, 'check_order_status', {
    token: 'otk_test/1',
  });
  assert.equal(status.echo.path, '/order/otk_test%2F1/status');

  const failedStorefront = await callToolJson(port, buyer.session, 'browse_products', {
    q: 'trigger-error',
  });
  assert.deepEqual(failedStorefront, {
    error: 'Storefront returned 502',
    body: 'x'.repeat(500),
  });

  // Operator reads project DTOs and never expose numeric row IDs or internals.
  const productKeys = [
    'active',
    'created_at',
    'currency',
    'description',
    'id',
    'name',
    'price_cents',
    'requires_shipping',
    'slug',
    'stock',
    'variant_label',
    'weight_grams',
  ];
  const adminProductKeys = [...productKeys, 'sold'].sort();
  const productsPage1 = await callToolJson(port, operator.session, 'list_products', {
    limit: 1,
    offset: 0,
  });
  assert.equal(productsPage1.total, 2);
  assert.equal(productsPage1.limit, 1);
  assert.equal(productsPage1.offset, 0);
  assert.equal(productsPage1.products.length, 1);
  const newestProduct = productsPage1.products[0];
  assert.deepEqual(exactKeys(newestProduct), adminProductKeys);
  assert.equal(newestProduct.id, 'prod_0000000002');
  assert.equal(newestProduct.slug, 'hidden-mug');
  assert.equal(newestProduct.active, false);
  assert.equal(newestProduct.requires_shipping, false);
  assert.equal(newestProduct.currency, storeCurrency);
  assert.equal(newestProduct.sold, 0);

  const productsPage2 = await callToolJson(port, operator.session, 'list_products', {
    limit: 1,
    offset: 1,
  });
  const fixtureProduct = productsPage2.products[0];
  assert.equal(fixtureProduct.id, 'prod_0000000001');
  assert.equal(fixtureProduct.slug, 'fixture-tee');
  assert.equal(fixtureProduct.currency, storeCurrency);
  assert.equal(fixtureProduct.requires_shipping, true);
  assert.equal(fixtureProduct.active, true);
  assert.equal(fixtureProduct.variant_label, 'Size');
  assert.equal(fixtureProduct.weight_grams, 200);
  assert.equal(fixtureProduct.sold, 2);

  const byPublicId = await callToolJson(port, operator.session, 'get_product', {
    id: 'PROD_0000000001',
  });
  assert.equal(byPublicId.id, 'prod_0000000001');
  assert.equal(byPublicId.slug, 'fixture-tee');

  const bySlug = await callToolJson(port, operator.session, 'get_product', {
    id: 'hidden-mug',
  });
  assert.equal(bySlug.id, 'prod_0000000002');

  assert.equal(
    await callToolText(port, operator.session, 'get_product', { id: '42' }),
    NUMERIC_PRODUCT_ERROR,
  );
  assert.equal(
    await callToolText(port, operator.session, 'get_product', {
      id: 'prod_9999999999',
    }),
    'No product with id prod_9999999999.',
  );

  const orderKeys = [
    'amount_total_cents',
    'created_at',
    'currency',
    'discount_cents',
    'email',
    'external_refunded_cents',
    'fulfilled_at',
    'fulfillment_status',
    'id',
    'payment_method',
    'provider_refunded_cents',
    'reference',
    'refund_review_reason',
    'refunded_cents',
    'ship_address',
    'shipping_cents',
    'shipping_label',
    'status',
    'tax_cents',
    'tracking_carrier',
    'tracking_number',
  ];
  const ordersPage1 = await callToolJson(port, operator.session, 'list_orders', {
    limit: 1,
    offset: 0,
  });
  assert.equal(ordersPage1.total, 2);
  assert.equal(ordersPage1.orders.length, 1);
  const legacyOrder = ordersPage1.orders[0];
  assert.deepEqual(exactKeys(legacyOrder), orderKeys);
  assert.equal(legacyOrder.id, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  assert.equal(legacyOrder.reference, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  assert.equal(legacyOrder.ship_address, null);

  const ordersPage2 = await callToolJson(port, operator.session, 'list_orders', {
    limit: 1,
    offset: 1,
  });
  const mainOrder = ordersPage2.orders[0];
  assert.equal(mainOrder.id, 'ord_0000000001');
  assert.equal(mainOrder.reference, '0000000001');
  assert.deepEqual(mainOrder.ship_address, {
    line1: '1 Main St',
    city: 'London',
    postalCode: 'SW1A 1AA',
    country: 'GB',
  });
  assert.equal(mainOrder.provider_refunded_cents, 1000);
  assert.equal(mainOrder.external_refunded_cents, 500);
  assert.equal(mainOrder.refunded_cents, 1500);

  const orderDetail = await callToolJson(port, operator.session, 'get_order', {
    id: 'ord_0000000001',
  });
  assert.equal(orderDetail.order.reference, '0000000001');
  assert.deepEqual(orderDetail.items, [
    { name: 'Fixture Tee', quantity: 2, price_cents: 2500 },
    { name: 'Gift wrap', quantity: 1, price_cents: 500 },
  ]);
  assert.equal(orderDetail.refunds.length, 2);
  assert.deepEqual(orderDetail.refunds.map((refund) => refund.id).sort(), [
    '11111111-2222-4333-8444-555555555555',
    'rfnd_0000000001',
  ]);
  for (const refund of orderDetail.refunds) {
    assert.deepEqual(exactKeys(refund), [
      'amount_cents',
      'created_at',
      'id',
      'kind',
      'note',
      'reason',
      'status',
    ]);
  }

  const legacyDetail = await callToolJson(port, operator.session, 'get_order', {
    id: 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE',
  });
  assert.equal(legacyDetail.order.id, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  assert.equal(legacyDetail.order.reference, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');

  assert.equal(
    await callToolText(port, operator.session, 'get_order', { id: '1' }),
    NUMERIC_ORDER_ERROR,
  );
  assert.equal(
    await callToolText(port, operator.session, 'get_order', { id: 'ord_nope' }),
    'Invalid order id ord_nope — expected an ord_… public ID.',
  );
  assert.equal(
    await callToolText(port, operator.session, 'get_order', { id: 'ord_9999999999' }),
    'No order with id ord_9999999999.',
  );

  assert.deepEqual(
    await callToolJson(port, operator.session, 'order_stats', {}),
    { count: 2, revenue_cents: 5300, refunded_cents: 1500 },
  );
  const dailyTwo = await callToolJson(port, operator.session, 'daily_totals', {
    days: 2,
  });
  assert.equal(dailyTwo.length, 2);
  assert.equal(dailyTwo.reduce((sum, day) => sum + day.orders, 0), 2);
  assert.equal(dailyTwo.reduce((sum, day) => sum + day.total_cents, 0), 5300);
  assert.ok(dailyTwo.every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day.day)));
  const dailyOne = await callToolJson(port, operator.session, 'daily_totals', {
    days: 1,
  });
  assert.equal(dailyOne.length, 1);
  assert.equal(dailyOne[0].orders, 1);
  assert.equal(dailyOne[0].total_cents, 1800);

  const created = await callToolJson(port, operator.session, 'create_product', {
    name: 'MCP Created Widget',
    price_cents: 3300,
  });
  assert.match(created.id, /^prod_[0-9abcdefghjkmnpqrstvwxyz]{10}$/);
  assert.equal(created.slug, 'mcp-created-widget');
  const createdDetail = await callToolJson(port, operator.session, 'get_product', {
    id: created.id,
  });
  assert.deepEqual(exactKeys(createdDetail), productKeys);
  assert.equal(createdDetail.name, 'MCP Created Widget');
  assert.equal(createdDetail.description, null);
  assert.equal(createdDetail.price_cents, 3300);
  assert.equal(createdDetail.stock, 0);
  assert.equal(createdDetail.active, true);
  assert.equal(createdDetail.requires_shipping, true);
  assert.equal(createdDetail.currency, storeCurrency);

  const createdDuplicate = await callToolJson(port, operator.session, 'create_product', {
    name: 'MCP Created Widget',
    price_cents: 3300,
    description: 'Second',
    stock: 5,
    active: false,
  });
  assert.notEqual(createdDuplicate.id, created.id);
  assert.equal(createdDuplicate.slug, 'mcp-created-widget-2');

  const updated = await callToolJson(port, operator.session, 'update_product', {
    id: created.id,
    name: 'MCP Renamed Widget',
    price_cents: 3900,
    description: null,
    stock: 9,
    active: false,
  });
  assert.deepEqual(updated, { id: created.id, slug: 'mcp-created-widget' });
  const updatedDetail = await callToolJson(port, operator.session, 'get_product', {
    id: created.id,
  });
  assert.equal(updatedDetail.name, 'MCP Renamed Widget');
  assert.equal(updatedDetail.price_cents, 3900);
  assert.equal(updatedDetail.description, null);
  assert.equal(updatedDetail.stock, 9);
  assert.equal(updatedDetail.active, false);
  assert.equal(updatedDetail.slug, 'mcp-created-widget');
  assert.equal(updatedDetail.requires_shipping, true);

  const updatedBySlug = await callToolJson(port, operator.session, 'update_product', {
    id: 'mcp-created-widget-2',
    description: 'Updated by slug',
  });
  assert.deepEqual(updatedBySlug, {
    id: createdDuplicate.id,
    slug: 'mcp-created-widget-2',
  });
  const slugDetail = await callToolJson(port, operator.session, 'get_product', {
    id: createdDuplicate.id,
  });
  assert.equal(slugDetail.name, 'MCP Created Widget');
  assert.equal(slugDetail.price_cents, 3300);
  assert.equal(slugDetail.stock, 5);
  assert.equal(slugDetail.active, false);
  assert.equal(slugDetail.description, 'Updated by slug');

  assert.equal(
    await callToolText(port, operator.session, 'update_product', {
      id: '42',
      name: 'Nope',
    }),
    NUMERIC_PRODUCT_ERROR,
  );
  assert.equal(
    await callToolText(port, operator.session, 'update_product', {
      id: 'prod_9999999999',
      name: 'Nope',
    }),
    'No product with id prod_9999999999.',
  );

  assert.equal(
    await callToolText(port, operator.session, 'fulfill_order', { id: '1' }),
    NUMERIC_ORDER_ERROR,
  );
  assert.equal(
    await callToolText(port, operator.session, 'fulfill_order', { id: 'ord_nope' }),
    'Invalid order id ord_nope — expected an ord_… public ID.',
  );
  assert.equal(
    await callToolText(port, operator.session, 'fulfill_order', {
      id: 'ord_9999999999',
    }),
    'No order with id ord_9999999999.',
  );

  const fulfilledShipping = await callToolJson(
    port,
    operator.session,
    'fulfill_order',
    {
      id: 'ord_0000000001',
      carrier: 'other',
      tracking_number: 'MCPTRACK1',
    },
  );
  assert.deepEqual(fulfilledShipping, {
    fulfilled: 'ord_0000000001',
    reference: '0000000001',
  });
  const fulfilledDetail = await callToolJson(port, operator.session, 'get_order', {
    id: 'ord_0000000001',
  });
  assert.equal(fulfilledDetail.order.fulfillment_status, 'fulfilled');
  assert.equal(fulfilledDetail.order.tracking_carrier, 'other');
  assert.equal(fulfilledDetail.order.tracking_number, 'MCPTRACK1');
  assert.ok(fulfilledDetail.order.fulfilled_at);

  const fulfilledLegacy = await callToolJson(port, operator.session, 'fulfill_order', {
    id: 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE',
    carrier: 'royal-mail',
    tracking_number: 'LEGACY1',
  });
  assert.deepEqual(fulfilledLegacy, {
    fulfilled: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    reference: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  });
  const legacyFulfilledDetail = await callToolJson(port, operator.session, 'get_order', {
    id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  });
  assert.equal(legacyFulfilledDetail.order.fulfillment_status, 'fulfilled');
  assert.equal(legacyFulfilledDetail.order.tracking_carrier, 'royal-mail');
  assert.equal(legacyFulfilledDetail.order.tracking_number, 'LEGACY1');

  // Buyer rate limiting keys on cf-connecting-ip here (the only place the real
  // client address is visible) and never throttles authenticated operators.
  const limitedIp = '203.0.113.55';
  for (let index = 0; index < 30; index++) {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      headers: { 'cf-connecting-ip': limitedIp },
    });
    await response.text();
    assert.equal(response.status, 406, `buyer request ${index + 1} should pass the limiter`);
  }
  const throttled = await fetch(`http://127.0.0.1:${port}/mcp`, {
    headers: { 'cf-connecting-ip': limitedIp },
  });
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get('retry-after'), '60');
  assert.equal(throttled.headers.get('cache-control'), 'no-store');
  assert.equal(await throttled.text(), 'Too many requests. Try again shortly.');

  const otherIp = await fetch(`http://127.0.0.1:${port}/mcp`, {
    headers: { 'cf-connecting-ip': '203.0.113.56' },
  });
  assert.equal(otherIp.status, 406);
  await otherIp.text();

  const operatorFromLimitedIp = await initializeSession(port, {
    token,
    ip: limitedIp,
  });
  assert.deepEqual(await listTools(port, operatorFromLimitedIp.session), ALL_TOOLS);

  console.log('MCP worker behavior passed: tiers, proxy, D1 tools, sessions, and rate limiting');
} catch (error) {
  if (worker) {
    console.error('--- MCP worker log ---');
    console.error(worker.log());
  }
  throw error;
} finally {
  await stopWorker(worker);
  if (fakeStorefront) {
    await new Promise((resolveClose) => fakeStorefront.close(resolveClose));
  }
  rmSync(configPath, { force: true });
  rmSync(stateDir, { recursive: true, force: true });
}
