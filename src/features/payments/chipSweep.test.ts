import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { getSecret } from '../secrets/store';
import { getStoreSettings } from '../settings/db';
import { recordPaidWebhookOrder } from '../orders/recordWebhook';
import { markPendingExpired } from './lightning/pending';
import { settleChipPurchase } from './chip';
import { sweepExpiredChipPurchases } from './chipSweep';

vi.mock('../secrets/store', () => ({ getSecret: vi.fn() }));
vi.mock('../settings/db', () => ({ getStoreSettings: vi.fn() }));
vi.mock('../orders/recordWebhook', () => ({ recordPaidWebhookOrder: vi.fn() }));
vi.mock('./lightning/pending', () => ({ markPendingExpired: vi.fn() }));
vi.mock('./chip', () => ({ settleChipPurchase: vi.fn() }));

function fakeDb(rows: { payment_hash: string }[]) {
  let sql = '';
  const db = {
    prepare(value: string) {
      sql = value;
      return {
        bind() {
          return {
            async all() {
              return { results: rows };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  return { db, sql: () => sql };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSecret).mockResolvedValue('chip-key');
  vi.mocked(getStoreSettings).mockResolvedValue({ chipBrandId: 'brand-1' } as never);
  vi.mocked(recordPaidWebhookOrder).mockResolvedValue(undefined);
  vi.mocked(markPendingExpired).mockResolvedValue(undefined);
});

describe('sweepExpiredChipPurchases', () => {
  it('settles paid rows, releases cancelled rows, and leaves pending rows alone', async () => {
    const { db, sql } = fakeDb([
      { payment_hash: 'paid' },
      { payment_hash: 'expired' },
      { payment_hash: 'pending' },
    ]);
    vi.mocked(settleChipPurchase).mockImplementation(async (_db, _config, id) => {
      if (id === 'paid') {
        return {
          type: 'chip.paid',
          order: { providerSessionId: 'paid' },
        } as never;
      }
      if (id === 'expired') {
        return {
          type: 'chip.expired',
          releaseReservationId: 'ord_expired',
        } as never;
      }
      return { type: 'chip.created' } as never;
    });

    const settled = await sweepExpiredChipPurchases(db, 'https://shop.test', 10);

    expect(settled).toBe(1);
    expect(recordPaidWebhookOrder).toHaveBeenCalledTimes(2);
    expect(markPendingExpired).toHaveBeenCalledTimes(1);
    expect(markPendingExpired).toHaveBeenCalledWith(db, 'expired');
    expect(settleChipPurchase).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ brandId: 'brand-1' }),
      expect.any(String),
      { cancelUnpaid: true },
    );
    expect(sql()).toContain("backend = 'chip'");
    expect(sql()).toContain('datetime(expires_at) <= datetime');
  });

  it('does nothing when CHIP is not configured', async () => {
    vi.mocked(getSecret).mockResolvedValue(null);
    const { db } = fakeDb([{ payment_hash: 'paid' }]);
    expect(await sweepExpiredChipPurchases(db, null)).toBe(0);
    expect(settleChipPurchase).not.toHaveBeenCalled();
  });

  it('does nothing when the brand id is missing', async () => {
    vi.mocked(getStoreSettings).mockResolvedValue({ chipBrandId: null } as never);
    const { db } = fakeDb([{ payment_hash: 'paid' }]);
    expect(await sweepExpiredChipPurchases(db, null)).toBe(0);
    expect(settleChipPurchase).not.toHaveBeenCalled();
  });
});
