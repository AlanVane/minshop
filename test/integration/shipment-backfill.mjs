import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The migration gate applies every migration to an EMPTY database. That proves
// the SQL parses, but it cannot prove the shipment backfill preserves real old
// orders, labels, and money-bearing attempts. This test applies 0001–0051,
// inserts the shapes those migrations produced, then applies the new ones.
//
// It shells out to wrangler rather than Miniflare's db.exec: the migration files
// are multi-statement scripts with comments and triggers, and wrangler's file
// executor is what production uses.

const root = fileURLToPath(new URL('../../', import.meta.url));
const migrationsDir = join(root, 'migrations');
const stateDir = mkdtempSync(join(tmpdir(), 'minshop-shipment-backfill.'));

const wrangler = (args) =>
  execFileSync('npx', ['wrangler', ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const applyFile = (path) => {
  wrangler([
    'd1',
    'execute',
    'DB',
    '--local',
    '--persist-to',
    stateDir,
    '--file',
    path,
  ]);
};

const query = (sql) => {
  const out = wrangler([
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
  return JSON.parse(out)[0].results;
};

const files = readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

const concat = (names) =>
  names.map((name) => readFileSync(join(migrationsDir, name), 'utf8')).join('\n');

try {
  writeFileSync(
    join(stateDir, 'legacy.sql'),
    concat(files.filter((name) => name <= '0051')),
  );
  applyFile(join(stateDir, 'legacy.sql'));

  writeFileSync(
    join(stateDir, 'fixtures.sql'),
    `
    INSERT INTO products (id, name, slug, price_cents, stock, active, requires_shipping)
    VALUES (1, 'Backfill Tee', 'backfill-tee', 1000, 10, 1, 1);

    INSERT INTO orders (
      id, public_id, amount_total_cents, status, fulfillment_status,
      delivery_method, tracking_carrier, tracking_number, label_url, fulfilled_at
    ) VALUES
      (1, 'ord_backfill_1', 1000, 'paid', 'fulfilled', 'shipping', 'usps', '9400OLD', 'https://labels.example/old.pdf', '2026-01-01 00:00:00'),
      (2, 'ord_backfill_2', 1000, 'paid', 'unfulfilled', 'shipping', NULL, NULL, NULL, NULL),
      (3, 'ord_backfill_3', 1000, 'paid', 'fulfilled', 'pickup', NULL, NULL, NULL, NULL),
      (4, 'ord_backfill_4', 1000, 'paid', 'fulfilled', NULL, 'fedex', 'FEDEX-OLD', NULL, '2026-01-02 00:00:00'),
      (5, 'ord_backfill_5', 1000, 'paid', 'fulfilled', NULL, NULL, NULL, NULL, NULL),
      (6, 'ord_backfill_6', 1000, 'paid', 'fulfilled', 'shipping', NULL, NULL, NULL, NULL),
      (7, 'ord_backfill_7', 1000, 'paid', 'unfulfilled', 'shipping', NULL, NULL, NULL, NULL),
      (8, 'ord_backfill_8', 1000, 'paid', 'unfulfilled', 'shipping', NULL, NULL, 'https://labels.example/unfulfilled.pdf', NULL),
      -- All-digital order that once quoted a label, and an order with no lines
      -- left that once bought one. Both were fulfilled, but 0052 backfills a
      -- shipped package with no shipment_items, so fulfillment cannot be
      -- derived from shipped units alone.
      (9, 'ord_backfill_9', 1000, 'paid', 'fulfilled', 'shipping', NULL, NULL, NULL, NULL),
      (10, 'ord_backfill_10', 1000, 'paid', 'fulfilled', 'shipping', NULL, NULL, NULL, NULL);

    INSERT INTO order_items (id, order_id, product_id, name, price_cents, quantity, file_key)
    VALUES
      (1, 1, 1, 'Item 1', 1000, 2, NULL),
      (2, 2, 1, 'Item 2', 1000, 1, NULL),
      (3, 3, 1, 'Item 3', 1000, 1, NULL),
      (4, 4, 1, 'Item 4', 1000, 1, NULL),
      (5, 5, NULL, 'Item 5', 1000, 1, 'digital/guide.pdf'),
      (6, 6, 1, 'Item 6', 1000, 1, NULL),
      (7, 7, 1, 'Item 7', 1000, 1, NULL),
      (8, 8, 1, 'Item 8', 1000, 1, NULL),
      (9, 9, NULL, 'Digital 9', 1000, 1, 'digital/guide-9.pdf');

    INSERT INTO shipping_labels (
      order_id, status, shipment_id, rate_id, transaction_id, provider, service,
      amount_cents, tracking_number, label_url, error, claim_token, created_at, updated_at
    ) VALUES
      (1, 'purchased', 'ship_old_1', 'rate_old_1', 'txn_old_1', 'USPS', 'Priority',
       733, '9400OLD', 'https://labels.example/old.pdf', NULL, 'legacy-claim-1',
       '2026-01-01 00:00:00', '2026-01-01 00:00:00'),
      (2, 'quoted', 'ship_old_2', 'rate_old_2', NULL, NULL, NULL, NULL, NULL, NULL,
       NULL, NULL, '2026-01-02 00:00:00', '2026-01-02 00:00:00'),
      (8, 'purchased', 'ship_old_8', 'rate_old_8', 'txn_old_8', 'USPS', 'Priority',
       733, '9400UNF', 'https://labels.example/unfulfilled.pdf', NULL, 'legacy-claim-8',
       '2026-01-03 00:00:00', '2026-01-03 00:00:00'),
      (9, 'quoted', 'ship_old_9', 'rate_old_9', NULL, NULL, NULL, NULL, NULL, NULL,
       NULL, NULL, '2026-01-04 00:00:00', '2026-01-04 00:00:00'),
      (10, 'purchased', 'ship_old_10', 'rate_old_10', 'txn_old_10', 'USPS', 'Priority',
       733, '9400BARE', 'https://labels.example/bare.pdf', NULL, 'legacy-claim-10',
       '2026-01-05 00:00:00', '2026-01-05 00:00:00');

    INSERT INTO shipping_label_attempts (
      order_id, claim_token, outcome, shipment_id, rate_id, transaction_id,
      provider, service, amount_cents, tracking_number, label_url, error,
      created_at, settled_at
    ) VALUES
      (1, 'legacy-claim-1', 'purchased', 'ship_old_1', 'rate_old_1', 'txn_old_1',
       'USPS', 'Priority', 733, '9400OLD', 'https://labels.example/old.pdf', NULL,
       '2026-01-01 00:00:00', '2026-01-01 00:00:00');
    `,
  );
  applyFile(join(stateDir, 'fixtures.sql'));

  writeFileSync(
    join(stateDir, 'new.sql'),
    concat(files.filter((name) => name > '0051')),
  );
  applyFile(join(stateDir, 'new.sql'));

  assert.deepEqual(
    query(
      `SELECT order_id, status, tracking_number, public_id
         FROM shipments ORDER BY order_id`,
    ).map((row) => [row.order_id, row.status, row.tracking_number]),
    [
      [1, 'shipped', '9400OLD'],
      [2, 'pending', null],
      [4, 'shipped', 'FEDEX-OLD'],
      [6, 'shipped', null],
      [7, 'pending', null],
      [8, 'pending', null],
      [9, 'shipped', null],
      [10, 'shipped', null],
    ],
    'only shipping orders with a physical line, or a preserved fact, get a shipment',
  );
  for (const row of query('SELECT public_id FROM shipments')) {
    assert.match(row.public_id, /^shp_[0-9a-z]{10}$/);
  }

  assert.deepEqual(
    query(
      `SELECT s.order_id, si.order_item_id, si.quantity
         FROM shipment_items si JOIN shipments s ON s.id = si.shipment_id
        ORDER BY s.order_id, si.order_item_id`,
    ).map((row) => [row.order_id, row.order_item_id, row.quantity]),
    [
      [1, 1, 2],
      [2, 2, 1],
      [4, 4, 1],
      [6, 6, 1],
      [7, 7, 1],
      [8, 8, 1],
    ],
    'every physical line is allocated to its legacy package; the digital line is not',
  );

  assert.deepEqual(
    query(
      `SELECT s.order_id, l.provider_shipment_id, l.status, l.transaction_id, l.claim_token
         FROM shipping_labels l JOIN shipments s ON s.id = l.shipment_id
        ORDER BY s.order_id`,
    ),
    [
      {
        order_id: 1,
        provider_shipment_id: 'ship_old_1',
        status: 'purchased',
        transaction_id: 'txn_old_1',
        claim_token: 'legacy-claim-1',
      },
      {
        order_id: 2,
        provider_shipment_id: 'ship_old_2',
        status: 'quoted',
        transaction_id: null,
        claim_token: null,
      },
      {
        order_id: 8,
        provider_shipment_id: 'ship_old_8',
        status: 'purchased',
        transaction_id: 'txn_old_8',
        claim_token: 'legacy-claim-8',
      },
      {
        order_id: 9,
        provider_shipment_id: 'ship_old_9',
        status: 'quoted',
        transaction_id: null,
        claim_token: null,
      },
      {
        order_id: 10,
        provider_shipment_id: 'ship_old_10',
        status: 'purchased',
        transaction_id: 'txn_old_10',
        claim_token: 'legacy-claim-10',
      },
    ],
  );

  assert.deepEqual(
    query(
      `SELECT s.order_id, a.outcome, a.transaction_id, a.provider_shipment_id
         FROM shipping_label_attempts a JOIN shipments s ON s.id = a.shipment_id`,
    ),
    [
      {
        order_id: 1,
        outcome: 'purchased',
        transaction_id: 'txn_old_1',
        provider_shipment_id: 'ship_old_1',
      },
    ],
  );

  const labelColumns = new Set(
    query(`SELECT name FROM pragma_table_info('shipping_labels')`).map(
      (row) => row.name,
    ),
  );
  assert.ok(labelColumns.has('shipment_id'));
  assert.ok(labelColumns.has('provider_shipment_id'));
  assert.equal(labelColumns.has('order_id'), false);

  const attemptColumns = new Set(
    query(`SELECT name FROM pragma_table_info('shipping_label_attempts')`).map(
      (row) => row.name,
    ),
  );
  assert.ok(attemptColumns.has('shipment_id'));
  assert.ok(attemptColumns.has('provider_shipment_id'));
  assert.equal(attemptColumns.has('order_id'), false);

  assert.deepEqual(
    query(
      `SELECT id, fulfillment_status, tracking_number
         FROM orders WHERE id IN (1,2,3,4,5,6,7,8,9,10) ORDER BY id`,
    ),
    [
      { id: 1, fulfillment_status: 'fulfilled', tracking_number: '9400OLD' },
      { id: 2, fulfillment_status: 'unfulfilled', tracking_number: null },
      { id: 3, fulfillment_status: 'fulfilled', tracking_number: null },
      { id: 4, fulfillment_status: 'fulfilled', tracking_number: 'FEDEX-OLD' },
      { id: 5, fulfillment_status: 'fulfilled', tracking_number: null },
      { id: 6, fulfillment_status: 'fulfilled', tracking_number: null },
      { id: 7, fulfillment_status: 'unfulfilled', tracking_number: null },
      { id: 8, fulfillment_status: 'unfulfilled', tracking_number: null },
      // A shipped package with no shipment_items must not undo a legacy
      // fulfillment decision; nothing else can reconstruct it later.
      { id: 9, fulfillment_status: 'fulfilled', tracking_number: null },
      { id: 10, fulfillment_status: 'fulfilled', tracking_number: null },
    ],
  );

  assert.deepEqual(
    query(
      `SELECT id, requires_shipping FROM order_items WHERE id IN (1,5,9) ORDER BY id`,
    ),
    [
      { id: 1, requires_shipping: 1 },
      { id: 5, requires_shipping: 0 },
      { id: 9, requires_shipping: 0 },
    ],
  );

  console.log('shipment backfill integration passed');
} finally {
  rmSync(stateDir, { recursive: true, force: true });
}
