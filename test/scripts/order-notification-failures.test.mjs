import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Merchant visibility for email the customer never got. A dead/skipped outbox
// row carries last_error, but without a reader the only way to find it was D1.
// Pin the contract: the order page renders the list and offers retry for dead
// rows, and the store revives exactly that state (never sent/skipped).
const source = readFileSync(
  new URL('../../src/pages/admin/orders/[id].astro', import.meta.url),
  'utf8',
);
const store = readFileSync(
  new URL('../../src/features/email/outboxStore.ts', import.meta.url),
  'utf8',
);
const route = readFileSync(
  new URL('../../src/pages/api/admin/orders/[id].ts', import.meta.url),
  'utf8',
);

const sectionStart = source.indexOf('failedNotifications.length > 0 && (');
const labelStart = source.indexOf('labelAttempts.length > 0 && (');
const section = sectionStart > -1 ? source.slice(sectionStart) : '';

describe('order notification failures', () => {
  it('reads the order through the small outboxStore reader', () => {
    expect(source).toContain("import { listFailedNotifications } from '../../../features/email/outboxStore'");
    expect(source).toContain('const failedNotifications = await listFailedNotifications(env.DB, order.id)');
  });

  it('shows the list with kind, attempts, last_error, and a timestamp', () => {
    expect(sectionStart).toBeGreaterThan(-1);
    expect(section).toContain('notificationFailures');
    expect(section).toContain('row.kind');
    expect(section).toContain('notificationAttempts');
    expect(section).toContain('row.last_error');
    expect(section).toContain('notificationLastError');
    expect(section).toContain('formatDate(row.created_at');
  });

  it('renders the failures outside the label history section', () => {
    expect(labelStart).toBeGreaterThan(-1);
    expect(sectionStart).not.toBe(labelStart);
    expect(section).toContain('notificationStateDead');
    expect(section).toContain('notificationStateSkipped');
  });

  it('reads dead and skipped rows without writing', () => {
    expect(store).toMatch(/state IN \('dead', 'skipped'\)/);
    expect(store).toContain('last_error');
    expect(store).toContain('created_at');
  });

  it('offers retry only for dead rows, posting the kind to the order route', () => {
    expect(section).toContain("row.state === 'dead'");
    expect(section).toContain('notification_retry');
    expect(section).toContain('name="kind"');
    expect(section).toContain('notificationRetryConfirm');
  });

  it('revives one dead row through the store, guarded by state and order', () => {
    expect(store).toContain('export async function requeueDeadNotification');
    expect(store).toMatch(/state = 'dead'/);
    expect(route).toContain('action === "notification_retry"');
    expect(route).toContain('isNotificationKind(kind)');
    expect(route).toContain('requeueDeadNotification(env.DB, id, kind)');
    expect(route).toContain('deliverOrderNotifications');
  });
});
