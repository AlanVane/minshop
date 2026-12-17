import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { getSecret } from "../secrets/store";
import { getStoreSettings } from "../settings/db";
import { recordPaidWebhookOrder } from "../orders/recordWebhook";
import { markPendingExpired } from "./lightning/pending";
import { settlePayPalOrder } from "./paypal";
import { sweepExpiredPayPalOrders } from "./paypalSweep";

vi.mock("../secrets/store", () => ({ getSecret: vi.fn() }));
vi.mock("../settings/db", () => ({ getStoreSettings: vi.fn() }));
vi.mock("../orders/recordWebhook", () => ({ recordPaidWebhookOrder: vi.fn() }));
vi.mock("./lightning/pending", () => ({ markPendingExpired: vi.fn() }));
vi.mock("./paypal", () => ({ settlePayPalOrder: vi.fn() }));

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
  vi.mocked(getSecret).mockImplementation(async (_db, name) =>
    name === "paypal_client_id"
      ? "client-id"
      : name === "paypal_client_secret"
        ? "client-secret"
        : name === "paypal_webhook_id"
          ? "webhook-id"
          : null,
  );
  vi.mocked(getStoreSettings).mockResolvedValue({} as never);
  vi.mocked(recordPaidWebhookOrder).mockResolvedValue(undefined);
  vi.mocked(markPendingExpired).mockResolvedValue(undefined);
});

describe("sweepExpiredPayPalOrders", () => {
  it("captures approved orders, releases voided/expired ones, and leaves pending rows", async () => {
    const { db, sql } = fakeDb([
      { payment_hash: "approved" },
      { payment_hash: "completed" },
      { payment_hash: "voided" },
      { payment_hash: "expired" },
      { payment_hash: "pending" },
    ]);
    vi.mocked(settlePayPalOrder).mockImplementation(
      async (_db, _config, id) => {
        if (id === "approved" || id === "completed") {
          return {
            type:
              id === "approved"
                ? "paypal.capture.completed"
                : "paypal.completed",
            order: { providerSessionId: id },
          } as never;
        }
        if (id === "voided" || id === "expired") {
          return {
            type: `paypal.${id}`,
            releaseReservationId: `ord_${id}`,
          } as never;
        }
        return {
          type: "paypal.capture.pending",
          pendingReservationId: "ord_pending",
        } as never;
      },
    );

    const settled = await sweepExpiredPayPalOrders(db, "https://shop.test", 10);

    expect(settled).toBe(2);
    // Two paid rows, two releases, and one still-pending nudge all go through the
    // shared settlement path; only the released rows' pending records expire.
    expect(recordPaidWebhookOrder).toHaveBeenCalledTimes(5);
    expect(markPendingExpired).toHaveBeenCalledTimes(2);
    expect(markPendingExpired).toHaveBeenCalledWith(db, "voided");
    expect(markPendingExpired).toHaveBeenCalledWith(db, "expired");
    expect(settlePayPalOrder).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        clientId: "client-id",
        clientSecret: "client-secret",
        webhookId: "webhook-id",
      }),
      expect.any(String),
    );
    expect(sql()).toContain("backend = 'paypal'");
    expect(sql()).toContain("datetime(expires_at) <= datetime");
  });

  it("does nothing when PayPal is not configured", async () => {
    vi.mocked(getSecret).mockResolvedValue(null);
    const { db } = fakeDb([{ payment_hash: "approved" }]);
    expect(await sweepExpiredPayPalOrders(db, null)).toBe(0);
    expect(settlePayPalOrder).not.toHaveBeenCalled();
  });

  it("tolerates a missing results field", async () => {
    const { db } = fakeDb(undefined as never);
    expect(await sweepExpiredPayPalOrders(db, "https://shop.test", 10)).toBe(0);
  });
});
