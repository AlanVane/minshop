import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { getSecret } from "../secrets/store";
import { getStoreSettings } from "../settings/db";
import { recordPaidWebhookOrder } from "../orders/recordWebhook";
import { markPendingExpired } from "./lightning/pending";
import { settleSumUpCheckout } from "./sumup";
import { sweepExpiredSumUpCheckouts } from "./sumupSweep";

vi.mock("../secrets/store", () => ({ getSecret: vi.fn() }));
vi.mock("../settings/db", () => ({ getStoreSettings: vi.fn() }));
vi.mock("../orders/recordWebhook", () => ({ recordPaidWebhookOrder: vi.fn() }));
vi.mock("./lightning/pending", () => ({ markPendingExpired: vi.fn() }));
vi.mock("./sumup", () => ({ settleSumUpCheckout: vi.fn() }));

function fakeDb(rows: { payment_hash: string }[]) {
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
  vi.mocked(getSecret).mockResolvedValue("sumup-key");
  vi.mocked(getStoreSettings).mockResolvedValue({
    sumupMerchantCode: "merchant-1",
  } as never);
  vi.mocked(recordPaidWebhookOrder).mockResolvedValue(undefined);
  vi.mocked(markPendingExpired).mockResolvedValue(undefined);
});

describe("sweepExpiredSumUpCheckouts", () => {
  it("settles paid rows, releases expired rows, and leaves pending rows alone", async () => {
    const { db, sql } = fakeDb([
      { payment_hash: "paid" },
      { payment_hash: "expired" },
      { payment_hash: "pending" },
    ]);
    vi.mocked(settleSumUpCheckout).mockImplementation(
      async (_db, _config, id) => {
        if (id === "paid") {
          return {
            type: "sumup.paid",
            order: { providerSessionId: "paid" },
          } as never;
        }
        if (id === "expired") {
          return {
            type: "sumup.expired",
            releaseReservationId: "res-expired",
          } as never;
        }
        return { type: "sumup.pending" } as never;
      },
    );

    const settled = await sweepExpiredSumUpCheckouts(
      db,
      "https://shop.test",
      10,
    );

    expect(settled).toBe(1);
    expect(recordPaidWebhookOrder).toHaveBeenCalledTimes(2);
    expect(markPendingExpired).toHaveBeenCalledTimes(1);
    expect(markPendingExpired).toHaveBeenCalledWith(db, "expired");
    expect(sql()).toContain("backend = 'sumup'");
    expect(sql()).toContain("datetime(expires_at) <= datetime");
  });

  it("does nothing when SumUp is not configured", async () => {
    vi.mocked(getSecret).mockResolvedValue(null);
    const { db } = fakeDb([{ payment_hash: "paid" }]);
    expect(await sweepExpiredSumUpCheckouts(db, null)).toBe(0);
    expect(settleSumUpCheckout).not.toHaveBeenCalled();
  });

  it("returns 0 without a merchant code and tolerates missing results", async () => {
    vi.mocked(getStoreSettings).mockResolvedValue({} as never);
    const { db } = fakeDb([{ payment_hash: "paid" }]);
    await expect(
      sweepExpiredSumUpCheckouts(db, "https://shop.test", 10),
    ).resolves.toBe(0);
    expect(settleSumUpCheckout).not.toHaveBeenCalled();

    vi.mocked(getStoreSettings).mockResolvedValue({
      sumupMerchantCode: "merchant-1",
    } as never);
    const { db: emptyDb } = fakeDb(undefined as never);
    await expect(
      sweepExpiredSumUpCheckouts(emptyDb, "https://shop.test", 10),
    ).resolves.toBe(0);
  });
});
