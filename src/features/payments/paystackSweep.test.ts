import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { getSecret } from "../secrets/store";
import { getStoreSettings } from "../settings/db";
import { recordPaidWebhookOrder } from "../orders/recordWebhook";
import { markPendingExpired, touchPendingExpiry } from "./lightning/pending";
import { settlePaystackTransaction } from "./paystack";
import { sweepExpiredPaystackTransactions } from "./paystackSweep";

vi.mock("../secrets/store", () => ({ getSecret: vi.fn() }));
vi.mock("../settings/db", () => ({ getStoreSettings: vi.fn() }));
vi.mock("../orders/recordWebhook", () => ({ recordPaidWebhookOrder: vi.fn() }));
vi.mock("./lightning/pending", () => ({
  markPendingExpired: vi.fn(),
  touchPendingExpiry: vi.fn(),
}));
vi.mock("./paystack", () => ({ settlePaystackTransaction: vi.fn() }));

function fakeDb(
  rows: { payment_hash: string; public_id: string; created_at: string }[],
) {
  let sql = "";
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

const now = new Date().toISOString().replace("T", " ").slice(0, 19);
const old = "2020-01-01 00:00:00";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSecret).mockImplementation(async (_db, name) =>
    name === "paystack_secret_key" ? "sk_test" : null,
  );
  vi.mocked(getStoreSettings).mockResolvedValue({} as never);
  vi.mocked(recordPaidWebhookOrder).mockResolvedValue(undefined);
  vi.mocked(markPendingExpired).mockResolvedValue(undefined);
  vi.mocked(touchPendingExpiry).mockResolvedValue(undefined);
});

describe("sweepExpiredPaystackTransactions", () => {
  it("settles paid, releases abandoned, retries pending, and expires a day-old row", async () => {
    const { db, sql } = fakeDb([
      { payment_hash: "paid", public_id: "ord_paid", created_at: now },
      {
        payment_hash: "abandoned",
        public_id: "ord_abandoned",
        created_at: now,
      },
      { payment_hash: "pending", public_id: "ord_pending", created_at: now },
      { payment_hash: "old", public_id: "ord_old", created_at: old },
    ]);
    vi.mocked(settlePaystackTransaction).mockImplementation(
      async (_db, _config, reference) => {
        if (reference === "paid") {
          return {
            type: "paystack.paid",
            order: { providerSessionId: "paid" },
          } as never;
        }
        if (reference === "abandoned") {
          return {
            type: "paystack.abandoned",
            releaseReservationId: "ord_abandoned",
          } as never;
        }
        return { type: "paystack.pending" } as never;
      },
    );

    const settled = await sweepExpiredPaystackTransactions(
      db,
      "https://shop.test",
      10,
    );

    expect(settled).toBe(1);
    expect(recordPaidWebhookOrder).toHaveBeenCalledTimes(3);
    expect(markPendingExpired).toHaveBeenCalledTimes(2);
    expect(markPendingExpired).toHaveBeenCalledWith(db, "abandoned");
    expect(markPendingExpired).toHaveBeenCalledWith(db, "old");
    expect(touchPendingExpiry).toHaveBeenCalledTimes(1);
    expect(touchPendingExpiry).toHaveBeenCalledWith(
      db,
      "pending",
      expect.any(String),
    );
    expect(sql()).toContain("backend = 'paystack'");
    expect(sql()).toContain("datetime(expires_at) <= datetime");
  });

  it("does nothing when Paystack is not configured", async () => {
    vi.mocked(getSecret).mockResolvedValue(null);
    const { db } = fakeDb([
      { payment_hash: "paid", public_id: "ord_paid", created_at: now },
    ]);
    expect(await sweepExpiredPaystackTransactions(db, null)).toBe(0);
    expect(settlePaystackTransaction).not.toHaveBeenCalled();
  });

  it("handles ISO and invalid timestamps and empty result sets", async () => {
    vi.mocked(settlePaystackTransaction).mockResolvedValue({
      type: "paystack.pending",
    } as never);
    const { db } = fakeDb([
      {
        payment_hash: "iso",
        public_id: "ord_iso",
        created_at: new Date().toISOString(),
      },
      {
        payment_hash: "bad",
        public_id: "ord_bad",
        created_at: "not-a-timestamp",
      },
    ]);
    await expect(
      sweepExpiredPaystackTransactions(db, "https://shop.test", 10),
    ).resolves.toBe(0);
    expect(touchPendingExpiry).toHaveBeenCalledTimes(2);

    const { db: emptyDb } = fakeDb(undefined as never);
    await expect(
      sweepExpiredPaystackTransactions(emptyDb, "https://shop.test", 10),
    ).resolves.toBe(0);
  });
});
