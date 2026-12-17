import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { getSecret } from "../secrets/store";
import { getStoreSettings } from "../settings/db";
import { recordPaidWebhookOrder } from "../orders/recordWebhook";
import { markPendingExpired } from "./lightning/pending";
import { settleOpenNodeCharge } from "./opennode";
import { sweepExpiredOpenNodeCharges } from "./opennodeSweep";

vi.mock("../secrets/store", () => ({ getSecret: vi.fn() }));
vi.mock("../settings/db", () => ({ getStoreSettings: vi.fn() }));
vi.mock("../orders/recordWebhook", () => ({ recordPaidWebhookOrder: vi.fn() }));
vi.mock("./lightning/pending", () => ({ markPendingExpired: vi.fn() }));
vi.mock("./opennode", () => ({ settleOpenNodeCharge: vi.fn() }));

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
  vi.mocked(getSecret).mockResolvedValue("opennode-key");
  vi.mocked(getStoreSettings).mockResolvedValue({
    opennodeApiUrl: "https://api.test",
  } as never);
  vi.mocked(recordPaidWebhookOrder).mockResolvedValue(undefined);
  vi.mocked(markPendingExpired).mockResolvedValue(undefined);
});

describe("sweepExpiredOpenNodeCharges", () => {
  it("settles paid charges, releases expired ones, and leaves payable ones alone", async () => {
    const { db, sql } = fakeDb([
      { payment_hash: "paid" },
      { payment_hash: "expired" },
      { payment_hash: "processing" },
    ]);
    vi.mocked(settleOpenNodeCharge).mockImplementation(
      async (_db, _key, _base, id) => {
        if (id === "paid") {
          return {
            type: "opennode.paid",
            order: { providerSessionId: "paid" },
          } as never;
        }
        if (id === "expired") {
          return {
            type: "opennode.expired",
            releaseReservationId: "res-expired",
          } as never;
        }
        return { type: "opennode.processing" } as never;
      },
    );

    const settled = await sweepExpiredOpenNodeCharges(
      db,
      "https://shop.test",
      10,
    );

    expect(settled).toBe(1);
    expect(recordPaidWebhookOrder).toHaveBeenCalledTimes(2);
    expect(markPendingExpired).toHaveBeenCalledTimes(1);
    expect(markPendingExpired).toHaveBeenCalledWith(db, "expired");
    expect(settleOpenNodeCharge).toHaveBeenCalledWith(
      db,
      "opennode-key",
      "https://api.test",
      "paid",
    );
    expect(sql()).toContain("backend = 'opennode'");
    expect(sql()).toContain("datetime(expires_at) <= datetime");
  });

  it("does nothing when OpenNode is not configured", async () => {
    vi.mocked(getSecret).mockResolvedValue(null);
    const { db } = fakeDb([{ payment_hash: "paid" }]);
    expect(await sweepExpiredOpenNodeCharges(db, null)).toBe(0);
    expect(settleOpenNodeCharge).not.toHaveBeenCalled();
  });

  it("passes undefined apiBase when none is configured and tolerates missing results", async () => {
    vi.mocked(getStoreSettings).mockResolvedValue({} as never);
    vi.mocked(settleOpenNodeCharge).mockResolvedValue({
      type: "opennode.processing",
    } as never);
    const { db } = fakeDb([{ payment_hash: "paid" }]);
    await expect(
      sweepExpiredOpenNodeCharges(db, "https://shop.test", 10),
    ).resolves.toBe(0);
    expect(settleOpenNodeCharge).toHaveBeenCalledWith(
      db,
      "opennode-key",
      undefined,
      "paid",
    );

    const { db: emptyDb } = fakeDb(undefined as never);
    await expect(
      sweepExpiredOpenNodeCharges(emptyDb, "https://shop.test", 10),
    ).resolves.toBe(0);
  });
});
