import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { getStoreSettings } from "../settings/db";
import { recordPaidWebhookOrder } from "../orders/recordWebhook";
import { markPendingExpired, pendingToPaidOrder } from "./lightning/pending";
import { getLightningBackend } from "./lightning";
import { sweepExpiredLightningInvoices } from "./lightningSweep";

vi.mock("../settings/db", () => ({ getStoreSettings: vi.fn() }));
vi.mock("../orders/recordWebhook", () => ({ recordPaidWebhookOrder: vi.fn() }));
vi.mock("./lightning/pending", () => ({
  markPendingExpired: vi.fn(),
  pendingToPaidOrder: vi.fn((row: { payment_hash: string }) => ({
    providerSessionId: row.payment_hash,
  })),
}));
vi.mock("./lightning", () => ({ getLightningBackend: vi.fn() }));

type Row = {
  payment_hash: string;
  public_id: string;
  reservation_id: string | null;
  backend: string;
};

function fakeDb(rows: Row[]) {
  let sql = "";
  let binds: unknown[] = [];
  const db = {
    prepare(value: string) {
      sql = value;
      return {
        bind(...args: unknown[]) {
          binds = args;
          return {
            async all() {
              return { results: rows };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  return { db, sql: () => sql, binds: () => binds };
}

const rows: Row[] = [
  {
    payment_hash: "paid",
    public_id: "ord_paid",
    reservation_id: "res-paid",
    backend: "phoenixd",
  },
  {
    payment_hash: "unpaid",
    public_id: "ord_unpaid",
    reservation_id: null,
    backend: "lnbits",
  },
  {
    payment_hash: "error",
    public_id: "ord_error",
    reservation_id: null,
    backend: "phoenixd",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getStoreSettings).mockResolvedValue({} as never);
  vi.mocked(recordPaidWebhookOrder).mockResolvedValue(undefined);
  vi.mocked(markPendingExpired).mockResolvedValue(undefined);
  vi.mocked(getLightningBackend).mockResolvedValue({
    name: "phoenixd",
    getIncoming: vi.fn(async (paymentHash: string) => {
      if (paymentHash === "paid") return { paid: true };
      if (paymentHash === "unpaid") return { paid: false };
      throw new Error("node unreachable");
    }),
  } as never);
});

describe("sweepExpiredLightningInvoices", () => {
  it("settles paid invoices, releases unpaid ones, and leaves a node error pending", async () => {
    const { db, sql, binds } = fakeDb(rows);

    const settled = await sweepExpiredLightningInvoices(
      db,
      "https://shop.test",
      10,
    );

    expect(settled).toBe(1);
    expect(getLightningBackend).toHaveBeenCalledTimes(1);
    expect(recordPaidWebhookOrder).toHaveBeenCalledTimes(2);
    expect(recordPaidWebhookOrder).toHaveBeenNthCalledWith(
      1,
      { type: "lightning.paid", order: { providerSessionId: "paid" } },
      "https://shop.test",
      "lightning",
      {},
    );
    expect(recordPaidWebhookOrder).toHaveBeenNthCalledWith(
      2,
      { type: "lightning.expired", releaseReservationId: "ord_unpaid" },
      "https://shop.test",
      "lightning",
      {},
    );
    expect(pendingToPaidOrder).toHaveBeenCalledWith(rows[0]);
    expect(markPendingExpired).toHaveBeenCalledTimes(1);
    expect(markPendingExpired).toHaveBeenCalledWith(db, "unpaid");
    expect(sql()).toContain("backend = ?");
    expect(sql()).not.toContain("backend IN");
    expect(binds()).toEqual(["phoenixd", 10]);
    expect(sql()).toContain("datetime(expires_at) <= datetime");
  });

  it("does nothing when Lightning is not configured", async () => {
    vi.mocked(getLightningBackend).mockRejectedValue(
      new Error("not configured"),
    );
    const { db } = fakeDb(rows);
    expect(await sweepExpiredLightningInvoices(db, null)).toBe(0);
    expect(recordPaidWebhookOrder).not.toHaveBeenCalled();
  });

  it("tolerates a missing results field", async () => {
    const { db } = fakeDb(undefined as never);
    expect(
      await sweepExpiredLightningInvoices(db, "https://shop.test", 10),
    ).toBe(0);
  });
});
