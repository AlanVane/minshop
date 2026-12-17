import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { Order } from "../orders/db.ts";

// The C&D poll is the only place a parcel's despatch state becomes a fulfilled
// order. Its collaborators are mocked; the network is stubbed per test.
vi.mock("../orders/db.ts", () => ({
  fulfillOrder: vi.fn(),
  getOrder: vi.fn(),
}));
vi.mock("../shipments/db.ts", () => ({
  listRemainingOrderItems: vi.fn(async () => []),
  listShipments: vi.fn(async () => []),
}));
vi.mock("../email/outbox.ts", () => ({ deliverOrderNotifications: vi.fn() }));
vi.mock("../email/orderPolicy.ts", () => ({
  shouldSendCustomerOrderEmail: vi.fn(() => false),
}));
vi.mock("../email", () => ({ getEmailProvider: vi.fn(async () => null) }));
vi.mock("../settings/db.ts", () => ({
  getStoreSettings: vi.fn(async () => ({})),
}));

import {
  syncOneClickDropOrder,
  syncPendingClickDropOrders,
} from "./clickDropSync.ts";
import { listOrdersAwaitingClickDropSync } from "./clickDropSyncStore.ts";
import { fulfillOrder, getOrder } from "../orders/db.ts";
import { listRemainingOrderItems, listShipments } from "../shipments/db.ts";
import { deliverOrderNotifications } from "../email/outbox.ts";
import { shouldSendCustomerOrderEmail } from "../email/orderPolicy.ts";
import { getEmailProvider } from "../email";
import { getStoreSettings } from "../settings/db.ts";

let db: D1Database;
let statements: string[];

/** Captures the statements the sync issues; no result rows are needed here. */
function recordingDb() {
  const captured: string[] = [];
  const fake = {
    prepare(sql: string) {
      captured.push(sql);
      return {
        bind: () => ({
          run: async () => ({ success: true }),
          all: async () => ({ results: [] }),
        }),
      };
    },
  } as unknown as D1Database;
  return { db: fake, statements: captured };
}

function makeOrder(overrides: Record<string, unknown> = {}): Order {
  return {
    id: 7,
    status: "paid",
    fulfillment_status: "unfulfilled",
    click_drop_order_id: 99,
    ...overrides,
  } as unknown as Order;
}

function stubRemote(row: Record<string, unknown>) {
  const fetchMock = vi.fn(
    async () => new Response(JSON.stringify([row]), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const recordedAttempt = () =>
  statements.some((sql) =>
    /click_drop_sync_attempts = click_drop_sync_attempts \+ 1/.test(sql),
  );

beforeEach(() => {
  vi.clearAllMocks();
  ({ db, statements } = recordingDb());
  vi.mocked(fulfillOrder).mockResolvedValue(true);
  vi.mocked(getOrder).mockResolvedValue(null);
  vi.mocked(listShipments).mockResolvedValue([]);
  vi.mocked(listRemainingOrderItems).mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("syncOneClickDropOrder", () => {
  it("leaves a printed-but-not-despatched parcel pending and backs it off", async () => {
    const fetchMock = stubRemote({ orderIdentifier: 99 });

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());

    expect(outcome.status).toBe("pending");
    expect(fulfillOrder).not.toHaveBeenCalled();
    expect(recordedAttempt()).toBe(true);
    expect(statements.join("\n")).toContain("click_drop_next_sync_at");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.parcel.royalmail.com/api/v1/orders/99",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer key" }),
      }),
    );
  });

  it("resets the backoff on a manual sync", async () => {
    stubRemote({ orderIdentifier: 99 });

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder(), {
      manual: true,
    });

    expect(outcome.status).toBe("pending");
    expect(statements.join("\n")).toContain("click_drop_sync_attempts = 0");
    expect(statements.join("\n")).not.toContain("click_drop_sync_attempts + 1");
  });

  it("fulfills the order from a despatched parcel and records tracking", async () => {
    stubRemote({
      orderIdentifier: 99,
      trackingNumber: " TT123456789GB ",
      shippedOn: "2026-08-28T09:00:00Z",
    });

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());

    expect(outcome).toEqual({
      status: "fulfilled",
      trackingNumber: "TT123456789GB",
      remote: expect.objectContaining({ orderIdentifier: 99 }),
    });
    expect(fulfillOrder).toHaveBeenCalledWith(
      db,
      7,
      "royal_mail",
      "TT123456789GB",
    );
    // A fulfilled order leaves the queue, so it needs no rotation write.
    expect(recordedAttempt()).toBe(false);
  });

  it("is a no-op on an already fulfilled order", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await syncOneClickDropOrder(
      db,
      "key",
      makeOrder({ fulfillment_status: "fulfilled" }),
    );

    expect(outcome).toEqual({ status: "already_fulfilled" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recordedAttempt()).toBe(false);
  });

  it("skips an order that was never pushed to Click & Drop", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await syncOneClickDropOrder(
      db,
      "key",
      makeOrder({ click_drop_order_id: null }),
    );

    expect(outcome).toMatchObject({ status: "skipped" });
    if (outcome.status === "skipped")
      expect(outcome.reason).toContain("not been pushed");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recordedAttempt()).toBe(false);
  });

  it("skips a multi-package order but still rotates it out of the queue", async () => {
    vi.mocked(listShipments).mockResolvedValue([{}, {}] as never);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());

    expect(outcome).toMatchObject({ status: "skipped" });
    if (outcome.status === "skipped")
      expect(outcome.reason).toContain("more than one package");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recordedAttempt()).toBe(true);
  });

  it("ignores a cancelled package when deciding whether the order is multi-package", async () => {
    vi.mocked(listShipments).mockResolvedValue([
      { status: "cancelled" },
      { status: "pending" },
    ] as never);
    const fetchMock = stubRemote({ orderIdentifier: 99 });

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());

    expect(outcome.status).toBe("pending");
    expect(fetchMock).toHaveBeenCalled();
  });

  it("skips a partially packed order so the label cannot cover unpacked units", async () => {
    vi.mocked(listShipments).mockResolvedValue([{}] as never);
    vi.mocked(listRemainingOrderItems).mockResolvedValue([{}] as never);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());

    expect(outcome).toMatchObject({ status: "skipped" });
    if (outcome.status === "skipped")
      expect(outcome.reason).toContain("unpacked items");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recordedAttempt()).toBe(true);
  });

  it("propagates an uncertain remote failure and backs the order off", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());

    expect(outcome).toMatchObject({ status: "error", uncertain: true });
    expect(fulfillOrder).not.toHaveBeenCalled();
    expect(recordedAttempt()).toBe(true);
  });

  it("revives an order whose dead marker was set by an earlier 404", async () => {
    stubRemote({ orderIdentifier: 99 });

    const outcome = await syncOneClickDropOrder(
      db,
      "key",
      makeOrder({ click_drop_sync_dead_at: "2026-12-10 00:00:00" }),
    );

    expect(outcome.status).toBe("pending");
    expect(statements.join("\n")).toContain("click_drop_sync_dead_at = NULL");
    // Reviving resets the backoff, so the recovered order is polled again on
    // the normal cadence rather than inheriting the parked attempt count.
    expect(statements.join("\n")).toContain("click_drop_sync_attempts = 0");
    expect(recordedAttempt()).toBe(true);
  });
});

/**
 * Minimal D1 stand-in for the dead-order write and the cron list read: only
 * the statements this sweep issues are modelled.
 */
function fakeOrderDb(
  rows: Array<{ id: number; click_drop_sync_dead_at: string | null }>,
) {
  const captured: string[] = [];
  let deadMarks = 0;
  const db = {
    prepare(sql: string) {
      captured.push(sql);
      return {
        bind: (...args: unknown[]) => ({
          run: async () => {
            if (/click_drop_sync_dead_at = datetime/.test(sql)) {
              const row = rows.find((r) => r.id === args[0]);
              if (row && row.click_drop_sync_dead_at == null) {
                row.click_drop_sync_dead_at = "2026-12-10 00:00:00";
                deadMarks += 1;
              }
            }
            return { success: true };
          },
          all: async () => ({
            results: /click_drop_sync_dead_at IS NULL/.test(sql)
              ? rows.filter((r) => r.click_drop_sync_dead_at == null)
              : rows,
          }),
        }),
      };
    },
  } as unknown as D1Database;
  return { db, statements: captured, deadMarks: () => deadMarks };
}

describe("Click & Drop sync queue", () => {
  it("orders by last poll and skips orders inside their backoff window", async () => {
    const store = fakeOrderDb([{ id: 7, click_drop_sync_dead_at: null }]);

    await listOrdersAwaitingClickDropSync(store.db);

    const sql = store.statements.join("\n");
    expect(sql).toContain("click_drop_next_sync_at IS NULL");
    expect(sql).toContain("ORDER BY click_drop_synced_at ASC");
  });

  it("does not reschedule an order already marked dead", async () => {
    const rows = [{ id: 7, click_drop_sync_dead_at: null }];
    const store = fakeOrderDb(rows);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );

    await syncOneClickDropOrder(store.db, "key", makeOrder());

    expect(
      store.statements.every(
        (sql) => !sql.includes("click_drop_sync_attempts"),
      ),
    ).toBe(true);
  });
});

describe("syncOneClickDropOrder on a deleted Click & Drop order", () => {
  it("marks it dead once and drops it from later cron passes", async () => {
    const rows = [{ id: 7, click_drop_sync_dead_at: null }];
    const store = fakeOrderDb(rows);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );

    const first = await syncOneClickDropOrder(store.db, "key", makeOrder());

    expect(first).toMatchObject({ status: "skipped" });
    if (first.status === "skipped") expect(first.reason).toContain("99");
    expect(store.deadMarks()).toBe(1);
    expect(store.statements.join("\n")).toContain(
      "click_drop_sync_dead_at IS NULL",
    );
    expect(await listOrdersAwaitingClickDropSync(store.db)).toEqual([]);

    // A manual retry finds the guard already set: no second write.
    await syncOneClickDropOrder(store.db, "key", makeOrder());
    expect(store.deadMarks()).toBe(1);
  });

  it("does not mark a 5xx dead, so the sweep retries it", async () => {
    const rows = [{ id: 7, click_drop_sync_dead_at: null }];
    const store = fakeOrderDb(rows);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: "gateway exploded" }), {
            status: 503,
          }),
      ),
    );

    const outcome = await syncOneClickDropOrder(store.db, "key", makeOrder());

    expect(outcome).toMatchObject({ status: "error", uncertain: true });
    expect(store.deadMarks()).toBe(0);
    expect(rows[0]!.click_drop_sync_dead_at).toBeNull();
    expect(
      store.statements.some((sql) =>
        sql.includes("click_drop_sync_attempts = click_drop_sync_attempts + 1"),
      ),
    ).toBe(true);
  });

  it("does not mark a network failure dead", async () => {
    const rows = [{ id: 7, click_drop_sync_dead_at: null }];
    const store = fakeOrderDb(rows);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );

    const outcome = await syncOneClickDropOrder(store.db, "key", makeOrder());

    expect(outcome).toMatchObject({ status: "error", uncertain: true });
    expect(store.deadMarks()).toBe(0);
    expect(rows[0]!.click_drop_sync_dead_at).toBeNull();
  });
});

describe("syncOneClickDropOrder remaining branches", () => {
  it("skips an unpaid order without fetching or recording an attempt", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const outcome = await syncOneClickDropOrder(
      db,
      "key",
      makeOrder({ status: "pending" }),
    );
    expect(outcome).toMatchObject({ status: "skipped" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recordedAttempt()).toBe(false);
  });

  it("maps a definite non-404 provider error to an error outcome with backoff", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("denied", { status: 401 })),
    );
    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());
    expect(outcome).toMatchObject({ status: "error" });
    expect(outcome.status === "error" && outcome.uncertain).toBeFalsy();
    expect(recordedAttempt()).toBe(true);
  });

  it("reports a fulfill race: fulfilled by someone else vs still unfulfilled error", async () => {
    stubRemote({
      orderIdentifier: 99,
      trackingNumber: "TT1",
      shippedOn: "2026-08-28T09:00:00Z",
    });
    vi.mocked(fulfillOrder).mockResolvedValueOnce(false);
    vi.mocked(getOrder).mockResolvedValueOnce({
      fulfillment_status: "fulfilled",
    } as never);
    expect(await syncOneClickDropOrder(db, "key", makeOrder())).toEqual({
      status: "already_fulfilled",
    });
    expect(recordedAttempt()).toBe(false);

    stubRemote({
      orderIdentifier: 99,
      trackingNumber: "TT1",
      shippedOn: "2026-08-28T09:00:00Z",
    });
    vi.mocked(fulfillOrder).mockResolvedValueOnce(false);
    vi.mocked(getOrder).mockResolvedValueOnce({
      fulfillment_status: "unfulfilled",
    } as never);
    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());
    expect(outcome).toMatchObject({ status: "error" });
    expect(recordedAttempt()).toBe(true);
  });

  it("delivers order notifications after fulfillment only when origin and email conditions hold", async () => {
    stubRemote({
      orderIdentifier: 99,
      trackingNumber: "TT1",
      shippedOn: "2026-08-28T09:00:00Z",
    });
    const settings = { storeName: "Shop" };
    vi.mocked(getStoreSettings).mockResolvedValue(settings as never);
    vi.mocked(getOrder).mockResolvedValueOnce({
      id: 7,
      fulfillment_status: "fulfilled",
      email: "buyer@example.com",
      payment_method: "stripe",
    } as never);
    vi.mocked(shouldSendCustomerOrderEmail).mockReturnValue(true);
    vi.mocked(getEmailProvider).mockResolvedValue({ send: vi.fn() } as never);
    vi.mocked(deliverOrderNotifications).mockResolvedValue(undefined);

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder(), {
      origin: " https://shop.test ",
    });
    expect(outcome.status).toBe("fulfilled");
    expect(deliverOrderNotifications).toHaveBeenCalledWith(
      db,
      7,
      "https://shop.test",
      settings,
    );

    // No origin / blank origin skips the delivery lookup entirely.
    vi.mocked(deliverOrderNotifications).mockClear();
    vi.mocked(getOrder).mockClear();
    await syncOneClickDropOrder(db, "key", makeOrder(), { origin: "   " });
    expect(getOrder).not.toHaveBeenCalled();
    expect(deliverOrderNotifications).not.toHaveBeenCalled();

    // Missing email or no email provider skips delivery.
    vi.mocked(getOrder).mockResolvedValue({
      id: 7,
      fulfillment_status: "fulfilled",
      email: null,
      payment_method: "stripe",
    } as never);
    await syncOneClickDropOrder(db, "key", makeOrder(), {
      origin: "https://shop.test",
    });
    expect(deliverOrderNotifications).not.toHaveBeenCalled();
  });

  it("swallows and logs notification delivery failures", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    stubRemote({
      orderIdentifier: 99,
      trackingNumber: "TT1",
      shippedOn: "2026-08-28T09:00:00Z",
    });
    vi.mocked(getStoreSettings).mockResolvedValue({} as never);
    vi.mocked(getOrder).mockResolvedValueOnce({
      id: 7,
      fulfillment_status: "fulfilled",
      email: "buyer@example.com",
      payment_method: "stripe",
    } as never);
    vi.mocked(shouldSendCustomerOrderEmail).mockReturnValue(true);
    vi.mocked(getEmailProvider).mockResolvedValue({ send: vi.fn() } as never);
    vi.mocked(deliverOrderNotifications).mockRejectedValueOnce(
      new Error("email stack down"),
    );

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder(), {
      origin: "https://shop.test",
    });
    expect(outcome.status).toBe("fulfilled");
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("syncPendingClickDropOrders", () => {
  it("iterates awaiting orders and tallies fulfilled/pending/error/skipped outcomes", async () => {
    const captured: Array<{ sql: string; args: unknown[] }> = [];
    const orders = [
      makeOrder({ id: 1, click_drop_order_id: 11 }),
      makeOrder({ id: 2, click_drop_order_id: 12 }),
      makeOrder({ id: 3, click_drop_order_id: 13 }),
      makeOrder({
        id: 4,
        click_drop_order_id: 14,
        fulfillment_status: "fulfilled",
      }),
      makeOrder({ id: 5, click_drop_order_id: 15, status: "pending" }),
    ];
    const storeDb = {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            captured.push({ sql, args });
            return {
              run: async () => ({ success: true }),
              all: async () => ({
                results: sql.includes("click_drop_order_id IS NOT NULL")
                  ? orders
                  : [],
              }),
            };
          },
          async all() {
            return {
              results: sql.includes("click_drop_order_id IS NOT NULL")
                ? orders
                : [],
            };
          },
        };
      },
    } as unknown as D1Database;

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/orders/11")) {
        return new Response(JSON.stringify([{ orderIdentifier: 11 }]), {
          status: 200,
        });
      }
      if (url.endsWith("/orders/12")) {
        return new Response(
          JSON.stringify([
            {
              orderIdentifier: 12,
              trackingNumber: "TT12",
              shippedOn: "2026-08-28T09:00:00Z",
            },
          ]),
          { status: 200 },
        );
      }
      if (url.endsWith("/orders/13")) {
        return new Response(JSON.stringify({ message: "gateway exploded" }), {
          status: 503,
        });
      }
      return new Response("{}", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(fulfillOrder).mockResolvedValue(true);

    const result = await syncPendingClickDropOrders(storeDb, "key", {
      limit: 2,
      origin: null,
    });

    expect(result).toEqual({
      checked: 5,
      fulfilled: 1,
      pending: 1,
      errors: 1,
    });
    // Limit is bound onto the awaiting query.
    expect(
      captured.some(
        (c) =>
          c.sql.includes("click_drop_order_id IS NOT NULL") && c.args[0] === 2,
      ),
    ).toBe(true);
    // Already-fulfilled and unpaid-skipped orders never hit the remote API.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("handles an empty queue without errors", async () => {
    const emptyDb = {
      prepare: () => ({
        bind: () => ({
          all: async () => ({ results: [] }),
          run: async () => ({ success: true }),
        }),
      }),
    } as unknown as D1Database;
    expect(await syncPendingClickDropOrders(emptyDb, "key")).toEqual({
      checked: 0,
      fulfilled: 0,
      pending: 0,
      errors: 0,
    });
  });
});
