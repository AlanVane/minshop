import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { getSecret } from "../secrets/store";
import { getStoreSettings } from "../settings/db";
import { recordPaidWebhookOrder } from "../orders/recordWebhook";
import { markPendingExpired } from "./lightning/pending";
import { settleStripeSession } from "./stripe";
import { sweepExpiredStripeSessions } from "./stripeSweep";

vi.mock("../secrets/store", () => ({ getSecret: vi.fn() }));
vi.mock("../settings/db", () => ({ getStoreSettings: vi.fn() }));
vi.mock("../orders/recordWebhook", () => ({ recordPaidWebhookOrder: vi.fn() }));
vi.mock("./lightning/pending", () => ({ markPendingExpired: vi.fn() }));
vi.mock("./stripe", () => ({ settleStripeSession: vi.fn() }));

type Row = {
  payment_hash: string;
  public_id: string;
  reservation_id: string | null;
};

function fakeDb(rows: Row[]) {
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSecret).mockResolvedValue("sk_test");
  vi.mocked(getStoreSettings).mockResolvedValue({} as never);
  vi.mocked(recordPaidWebhookOrder).mockResolvedValue(undefined);
  vi.mocked(markPendingExpired).mockResolvedValue(undefined);
});

describe("sweepExpiredStripeSessions", () => {
  it("settles paid sessions, releases expired ones, and leaves open ones alone", async () => {
    const rows: Row[] = [
      {
        payment_hash: "paid",
        public_id: "ord_paid",
        reservation_id: "res-paid",
      },
      {
        payment_hash: "expired",
        public_id: "ord_expired",
        reservation_id: "res-expired",
      },
      { payment_hash: "open", public_id: "ord_open", reservation_id: null },
    ];
    const { db, sql } = fakeDb(rows);
    vi.mocked(settleStripeSession).mockImplementation(async (_key, id) => {
      if (id === "paid") {
        return {
          type: "stripe.paid",
          order: { providerSessionId: "paid" },
        } as never;
      }
      if (id === "expired") {
        return {
          type: "checkout.session.expired",
          releaseReservationId: "res-expired",
        } as never;
      }
      return null;
    });

    const settled = await sweepExpiredStripeSessions(
      db,
      "https://shop.test",
      10,
    );

    expect(settled).toBe(1);
    expect(recordPaidWebhookOrder).toHaveBeenCalledTimes(2);
    expect(markPendingExpired).toHaveBeenCalledTimes(1);
    expect(markPendingExpired).toHaveBeenCalledWith(db, "expired");
    expect(settleStripeSession).toHaveBeenCalledWith(
      "sk_test",
      "paid",
      rows[0],
    );
    expect(settleStripeSession).toHaveBeenCalledWith(
      "sk_test",
      "expired",
      rows[1],
    );
    expect(settleStripeSession).toHaveBeenCalledWith(
      "sk_test",
      "open",
      rows[2],
    );
    expect(sql()).toContain("backend = 'stripe'");
    expect(sql()).toContain("datetime(expires_at) <= datetime");
  });

  it("does nothing when Stripe is not configured", async () => {
    vi.mocked(getSecret).mockResolvedValue(null);
    const { db } = fakeDb([
      { payment_hash: "paid", public_id: "ord_paid", reservation_id: null },
    ]);
    expect(await sweepExpiredStripeSessions(db, null)).toBe(0);
    expect(settleStripeSession).not.toHaveBeenCalled();
  });

  it("leaves non-settling results alone and tolerates missing results", async () => {
    const { db } = fakeDb([
      {
        payment_hash: "pending",
        public_id: "ord_pending",
        reservation_id: null,
      },
    ]);
    vi.mocked(settleStripeSession).mockResolvedValue({
      type: "checkout.session.completed",
    } as never);
    await expect(
      sweepExpiredStripeSessions(db, "https://shop.test", 10),
    ).resolves.toBe(0);
    expect(recordPaidWebhookOrder).not.toHaveBeenCalled();
    expect(markPendingExpired).not.toHaveBeenCalled();

    const { db: emptyDb } = fakeDb(undefined as never);
    await expect(
      sweepExpiredStripeSessions(emptyDb, "https://shop.test", 10),
    ).resolves.toBe(0);
  });
});
