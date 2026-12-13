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
  listOrdersAwaitingClickDropSync,
  syncOneClickDropOrder,
} from "./clickDropSync.ts";
import { fulfillOrder, getOrder } from "../orders/db.ts";
import { listRemainingOrderItems, listShipments } from "../shipments/db.ts";

const db = {} as D1Database;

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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fulfillOrder).mockResolvedValue(true);
  vi.mocked(getOrder).mockResolvedValue(null);
  vi.mocked(listShipments).mockResolvedValue([]);
  vi.mocked(listRemainingOrderItems).mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("syncOneClickDropOrder", () => {
  it("leaves a printed-but-not-despatched parcel pending", async () => {
    const fetchMock = stubRemote({ orderIdentifier: 99 });

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());

    expect(outcome.status).toBe("pending");
    expect(fulfillOrder).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.parcel.royalmail.com/api/v1/orders/99",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer key" }),
      }),
    );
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
  });

  it("skips a multi-package order", async () => {
    vi.mocked(listShipments).mockResolvedValue([{}, {}] as never);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());

    expect(outcome).toMatchObject({ status: "skipped" });
    if (outcome.status === "skipped")
      expect(outcome.reason).toContain("more than one package");
    expect(fetchMock).not.toHaveBeenCalled();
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
  });

  it("propagates an uncertain remote failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );

    const outcome = await syncOneClickDropOrder(db, "key", makeOrder());

    expect(outcome).toMatchObject({ status: "error", uncertain: true });
    expect(fulfillOrder).not.toHaveBeenCalled();
  });
});

/**
 * Minimal D1 stand-in for the dead-order write and the cron list read: only
 * the statements this sweep issues are modelled.
 */
function fakeOrderDb(
  rows: Array<{ id: number; click_drop_sync_dead_at: string | null }>,
) {
  const statements: string[] = [];
  let deadMarks = 0;
  const db = {
    prepare(sql: string) {
      statements.push(sql);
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
  return { db, statements, deadMarks: () => deadMarks };
}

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
    expect((await listOrdersAwaitingClickDropSync(store.db)).length).toBe(1);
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
    expect((await listOrdersAwaitingClickDropSync(store.db)).length).toBe(1);
  });
});
