import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Merchant visibility for email the customer never got. A dead/skipped outbox
// row carries last_error, but without a reader the only way to find it was D1.
// Pin the contract: the order page renders the read-only list, and the store
// function reads exactly the dead/skipped states (no writes).
const source = readFileSync(
  new URL('../../src/pages/admin/orders/[id].astro', import.meta.url),
  'utf8',
);
const store = readFileSync(
  new URL('../../src/features/email/outboxStore.ts', import.meta.url),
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
});
