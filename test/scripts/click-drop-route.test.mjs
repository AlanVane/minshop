import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Click & Drop's admin actions are the only write entry for a push/sync. The
// feature-level tests cover the adapters; this pins the wiring that makes them
// safe: claim before the remote create, keep the claim on an uncertain push,
// record the id only after success, and funnel sync through the shared outcome
// states rather than inventing fulfillment in the route.
const source = readFileSync(
  new URL('../../src/pages/api/admin/orders/[id].ts', import.meta.url),
  'utf8',
);

function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  return { start, end, text: source.slice(start, end) };
}

const push = slice('if (action === "click_drop_push"', 'if (action === "click_drop_sync")');
const sync = slice('if (action === "click_drop_sync")', '// ── Shipping labels');

describe('click_drop_push action', () => {
  it('is a distinct block with a sync block after it', () => {
    expect(push.start).toBeGreaterThan(-1);
    expect(push.end).toBeGreaterThan(push.start);
    // The push block ends where the sync block begins.
    expect(sync.start).toBe(push.end);
    expect(sync.end).toBeGreaterThan(sync.start);
  });

  it('claims the push before calling the remote create', () => {
    const claimAt = push.text.indexOf('claimClickDropPush(env.DB, id)');
    const pushAt = push.text.indexOf('pushOrderToClickDrop(');
    expect(claimAt).toBeGreaterThan(-1);
    expect(pushAt).toBeGreaterThan(claimAt);
  });

  it('refuses a second push once a Click & Drop id is recorded', () => {
    expect(push.text).toMatch(/existing\.click_drop_order_id != null/);
    expect(push.text).toContain('adminOrders.clickDrop.alreadyPushed');
  });

  it('forgets a dead remote order before re-pushing', () => {
    expect(push.text).toContain('click_drop_repush');
    expect(push.text).toContain('forgetDeadClickDropOrder(env.DB, id)');
    expect(push.text).toContain('adminOrders.clickDrop.repushNotDead');
    const forgetAt = push.text.indexOf('forgetDeadClickDropOrder(env.DB, id)');
    const claimAt = push.text.indexOf('claimClickDropPush(env.DB, id)');
    expect(forgetAt).toBeGreaterThan(-1);
    expect(claimAt).toBeGreaterThan(forgetAt);
  });

  it('parks an uncertain push and releases only a definite failure', () => {
    expect(push.text).toContain('markClickDropPushUncertain(env.DB, id)');
    expect(push.text).toContain('releaseClickDropPushClaim(env.DB, id)');
    expect(push.text).toContain('adminOrders.clickDrop.pushUncertain');
  });

  it('pushes only the snapshot physical lines', () => {
    expect(push.text).toContain('requires_shipping === 1');
  });

  it('records the remote id after a successful push', () => {
    const pushAt = push.text.indexOf('pushOrderToClickDrop(');
    const recordAt = push.text.indexOf('recordClickDropPush(');
    expect(recordAt).toBeGreaterThan(pushAt);
  });

  it('offers an explicit clear after a human checks C&D', () => {
    expect(push.text).toContain('click_drop_clear_uncertain');
    expect(push.text).toContain('clearClickDropPushUncertain(env.DB, id)');
  });
});

describe('click_drop_sync action', () => {
  it('syncs through the shared outcome helper', () => {
    expect(sync.text).toContain('syncOneClickDropOrder(env.DB, token, order');
  });

  it('maps every outcome the helper can return', () => {
    for (const status of ['fulfilled', 'pending', 'already_fulfilled', 'skipped']) {
      expect(sync.text).toContain(`outcome.status === "${status}"`);
    }
  });

  it('does not fulfill the order itself', () => {
    expect(sync.text).not.toMatch(/\bfulfillOrder\(/);
  });
});
