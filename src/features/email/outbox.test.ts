import { describe, it, expect, vi, beforeEach } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";

// The outbox's collaborators are mocked; what is under test here is the state
// machine — claim exclusivity, sent/skipped/dead transitions, retry counting.
// The SQL itself runs for real in test/integration/reservations.mjs (row birth in
// the order batch) and the wrangler integration gate.
vi.mock("./index", () => ({ getEmailProvider: vi.fn() }));
vi.mock("../orders/db", () => ({
  getOrder: vi.fn(),
  listOrderItemsWithImages: vi.fn(),
}));
vi.mock("../settings/db", () => ({
  getStoreSettings: vi.fn(),
  getSetting: vi.fn(async () => null),
  setSetting: vi.fn(async () => undefined),
}));
vi.mock("./orderConfirmation", () => ({
  orderConfirmationEmail: vi.fn(() => ({
    to: "c@x",
    subject: "r",
    html: "",
    text: "",
  })),
  orderNotificationEmail: vi.fn(() => ({
    to: "o@x",
    subject: "n",
    html: "",
    text: "",
  })),
  orderShippedEmail: vi.fn(() => ({
    to: "s@x",
    subject: "s",
    html: "",
    text: "",
  })),
}));
vi.mock("../shipments/db.ts", () => ({
  getShipmentByPublicId: vi.fn(async () => null),
  listShipments: vi.fn(async () => []),
}));
vi.mock("../orders/guestAccess.ts", () => ({
  guestOrderUrl: vi.fn(async () => null),
  getGuestAccess: vi.fn(async () => null),
}));

import { deliverOrderNotifications } from "./outbox";
import { isNotificationKind } from "./outboxStore";
import { getEmailProvider } from "./index";
import { getOrder, listOrderItemsWithImages } from "../orders/db";
import { getGuestAccess } from "../orders/guestAccess.ts";
import { getShipmentByPublicId, listShipments } from "../shipments/db.ts";
import { getStoreSettings } from "../settings/db";
import { orderConfirmationEmail, orderShippedEmail } from "./orderConfirmation";

interface Row {
  order_id: number;
  kind: string;
  state: string;
  attempts: number;
  lease_expires_at: string | null;
  next_attempt_at?: string | null;
  last_error: string | null;
}

/**
 * Tiny in-memory stand-in for the order_notifications table, interpreting the
 * exact statements outbox.ts issues (recognized by their SET clauses). Leases
 * are compared as ISO strings, same as SQLite's datetime() text ordering.
 */
function fakeDb(rows: Row[]): D1Database {
  const now = () => new Date().toISOString().slice(0, 19).replace("T", " ");
  const find = (id: number, kind: string) =>
    rows.find((r) => r.order_id === id && r.kind === kind);
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first() {
              if (sql.includes("SET state = 'processing'")) {
                const [id, kind] = args as [number, string];
                const r = find(id, kind);
                if (!r || r.attempts >= 5) return null;
                const claimable =
                  r.state === "pending" ||
                  (r.state === "processing" &&
                    r.lease_expires_at != null &&
                    r.lease_expires_at < now());
                if (!claimable) return null;
                r.state = "processing";
                r.attempts += 1;
                r.lease_expires_at = "9999-12-31 00:00:00";
                return { attempts: r.attempts };
              }
              throw new Error(`unexpected first(): ${sql}`);
            },
            async run() {
              if (sql.includes("SET state = 'dead'")) {
                // The park: abandoned claim with attempts exhausted.
                const [id, kind] = args as [number, string];
                const r = find(id, kind);
                if (
                  r?.state === "processing" &&
                  r.lease_expires_at != null &&
                  r.lease_expires_at < now() &&
                  r.attempts >= 5
                ) {
                  Object.assign(r, {
                    state: "dead",
                    lease_expires_at: null,
                    last_error:
                      r.last_error ??
                      "delivery repeatedly interrupted (lease expired)",
                  });
                }
                return {};
              }
              // Completion updates carry the fencing token as the last bind.
              if (
                sql.includes("state = 'sent'") ||
                sql.includes("SET state = 'sent'")
              ) {
                const [id, kind, attempts] = args as [number, string, number];
                const r = find(id, kind);
                if (r?.state === "processing" && r.attempts === attempts)
                  Object.assign(r, {
                    state: "sent",
                    lease_expires_at: null,
                    last_error: null,
                  });
                return {};
              }
              if (sql.includes("SET state = 'skipped'")) {
                const [id, kind, attempts] = args as [number, string, number];
                const r = find(id, kind);
                if (r?.state === "processing" && r.attempts === attempts)
                  Object.assign(r, {
                    state: "skipped",
                    lease_expires_at: null,
                  });
                return {};
              }
              if (
                sql.startsWith(
                  `UPDATE order_notifications\n          SET state = ?`,
                )
              ) {
                const [state, err, , id, kind, attempts] = args as [
                  string,
                  string,
                  string,
                  number,
                  string,
                  number,
                ];
                const r = find(id, kind);
                if (r?.state === "processing" && r.attempts === attempts)
                  Object.assign(r, {
                    state,
                    last_error: err,
                    lease_expires_at: null,
                    next_attempt_at:
                      state === "dead" ? null : "2999-01-01 00:00:00",
                  });
                return {};
              }
              throw new Error(`unexpected run(): ${sql}`);
            },
            async all() {
              // listUndeliveredKinds: the order's claimable kinds, so the
              // deliverer can pick up versioned reissue rows too.
              if (sql.includes("SELECT kind FROM order_notifications")) {
                const [id] = args as [number];
                return {
                  results: rows
                    .filter(
                      (r) =>
                        r.order_id === id &&
                        (r.state === "pending" ||
                          (r.state === "processing" &&
                            r.lease_expires_at != null &&
                            r.lease_expires_at < now())),
                    )
                    .map((r) => ({ kind: r.kind })),
                };
              }
              throw new Error(`unexpected all(): ${sql}`);
            },
          };
        },
      };
    },
  } as unknown as D1Database;
}

const SETTINGS = {
  emailNotifyTo: "owner@example.com",
  storeName: "Test Shop",
  imageDelivery: "original",
} as never;

const PUBLIC_ID = "a3d54f80-9c1e-4b7d-8f2a-6c0d9e1b2a34";
const ORDER = {
  id: 7,
  public_id: PUBLIC_ID,
  email: "buyer@example.com",
  payment_method: "stripe",
};

function freshRows(): Row[] {
  return ["customer-receipt", "owner-notification"].map((kind) => ({
    order_id: 7,
    kind,
    state: "pending",
    attempts: 0,
    lease_expires_at: null,
    last_error: null,
  }));
}

describe("deliverOrderNotifications", () => {
  const send = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getEmailProvider).mockResolvedValue({ send });
    vi.mocked(getOrder).mockResolvedValue(ORDER as never);
    vi.mocked(listOrderItemsWithImages).mockResolvedValue([] as never);
    vi.mocked(listShipments).mockResolvedValue([] as never);
    send.mockResolvedValue(undefined);
  });

  it("sends both kinds and marks them sent, keyed on the globally-unique public id", async () => {
    const rows = freshRows();
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows.map((r) => r.state)).toEqual(["sent", "sent"]);
    // public_id, NOT the numeric row id: D1 ids restart per store, and two
    // stores sharing a Resend account must never mint the same key.
    expect(send.mock.calls.map(([m]) => m.idempotencyKey)).toEqual([
      `customer-receipt/${PUBLIC_ID}`,
      `owner-notification/${PUBLIC_ID}`,
    ]);
  });

  it("falls back to the numeric id only for legacy orders without a public id", async () => {
    vi.mocked(getOrder).mockResolvedValue({
      ...ORDER,
      public_id: null,
    } as never);
    const rows = freshRows();
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(send.mock.calls.map(([m]) => m.idempotencyKey)).toEqual([
      "customer-receipt/7",
      "owner-notification/7",
    ]);
  });

  it("is a no-op on a second pass (claim exclusivity)", async () => {
    const rows = freshRows();
    const db = fakeDb(rows);
    await deliverOrderNotifications(db, 7, "https://x", SETTINGS);
    await deliverOrderNotifications(db, 7, "https://x", SETTINGS);
    expect(send).toHaveBeenCalledTimes(2); // not 4
  });

  it("skips the customer receipt for demo orders, still notifies the owner", async () => {
    vi.mocked(getOrder).mockResolvedValue({
      ...ORDER,
      payment_method: "demo",
    } as never);
    const rows = freshRows();
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows.map((r) => r.state)).toEqual(["skipped", "sent"]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("skips both when email is disabled, without consuming retries as failures", async () => {
    vi.mocked(getEmailProvider).mockResolvedValue(null);
    const rows = freshRows();
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows.map((r) => r.state)).toEqual(["skipped", "skipped"]);
    expect(send).not.toHaveBeenCalled();
  });

  it("releases a failed send back to pending with the error recorded", async () => {
    send.mockRejectedValueOnce(new Error("smtp down"));
    const rows = freshRows();
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0]).toMatchObject({
      state: "pending",
      attempts: 1,
      last_error: "smtp down",
    });
    expect(rows[1].state).toBe("sent"); // one kind's failure never blocks the other
  });

  it("parks a row as dead once attempts are exhausted", async () => {
    send.mockRejectedValue(new Error("hard bounce"));
    const rows = freshRows();
    const db = fakeDb(rows);
    for (let i = 0; i < 5; i++)
      await deliverOrderNotifications(db, 7, "https://x", SETTINGS);
    expect(rows[0]).toMatchObject({ state: "dead", attempts: 5 });
    await deliverOrderNotifications(db, 7, "https://x", SETTINGS);
    expect(rows[0].attempts).toBe(5); // dead rows are never re-claimed
  });

  it("parks an abandoned claim as dead once its attempts are spent", async () => {
    // The waitUntil-cancellation shape: the worker died mid-send five times —
    // attempts were consumed at claim time, but no completion mark ever ran.
    // The row sits in processing with an expired lease and must be parked,
    // not silently reclaimed forever (and never sent again).
    const rows = freshRows();
    rows[0] = {
      ...rows[0],
      state: "processing",
      attempts: 5,
      lease_expires_at: "2000-01-01 00:00:00",
    };
    rows[1].state = "sent";
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0]).toMatchObject({ state: "dead", attempts: 5 });
    expect(rows[0].last_error).toMatch(/interrupted/);
    expect(send).not.toHaveBeenCalled();
  });

  it("fences a stale claim: attempt 1 completing late cannot overwrite attempt 2's live claim", async () => {
    const rows = freshRows();
    rows[1].state = "sent";
    const db = fakeDb(rows);
    // Worker A: claim succeeds (attempts=1), but its send hangs past the lease.
    let releaseA!: () => void;
    send.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseA = () => resolve();
        }),
    );
    const a = deliverOrderNotifications(db, 7, "https://x", SETTINGS);
    await vi.waitFor(() => expect(rows[0].attempts).toBe(1));
    // A's lease expires; worker B reclaims (attempts=2) and is mid-send.
    rows[0].lease_expires_at = "2000-01-01 00:00:00";
    let releaseB!: () => void;
    send.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseB = () => resolve();
        }),
    );
    const b = deliverOrderNotifications(db, 7, "https://x", SETTINGS);
    await vi.waitFor(() => expect(rows[0].attempts).toBe(2));
    // A's send finally resolves — its markSent carries token 1, row is at 2.
    releaseA();
    await a;
    expect(rows[0].state).toBe("processing"); // B's live claim untouched
    expect(rows[0].lease_expires_at).not.toBeNull();
    // B completes normally with the matching token.
    releaseB();
    await b;
    expect(rows[0].state).toBe("sent");
  });

  it("delivers a guest-link reissue whose generation matches the registry", async () => {
    const ordPublicId = "ord_h5tm8qp3vn";
    vi.mocked(getOrder).mockResolvedValue({
      ...ORDER,
      public_id: ordPublicId,
    } as never);
    vi.mocked(getGuestAccess).mockResolvedValue({
      order_public_id: ordPublicId,
      access_token: "otk_zZ11abCDefGHijKLmnpQ",
      generation: 2,
      created_at: "",
      rotated_at: null,
    } as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "guest-link-reissue:2",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0].state).toBe("sent");
    // Its own versioned idempotency key — a second reissue can never collide.
    expect(send.mock.calls[0][0].idempotencyKey).toBe(
      `guest-link-reissue:2/${ordPublicId}`,
    );
    // The email is the only place the rotated token travels.
    expect(send.mock.calls[0][0].text).toContain("otk_zZ11abCDefGHijKLmnpQ");
  });

  it("skips (never sends) a stale reissue event superseded by a newer generation", async () => {
    const ordPublicId = "ord_h5tm8qp3vn";
    vi.mocked(getOrder).mockResolvedValue({
      ...ORDER,
      public_id: ordPublicId,
    } as never);
    // The registry has moved on to generation 3; the queued event says 2.
    vi.mocked(getGuestAccess).mockResolvedValue({
      order_public_id: ordPublicId,
      access_token: "otk_zZ11abCDefGHijKLmnpQ",
      generation: 3,
      created_at: "",
      rotated_at: null,
    } as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "guest-link-reissue:2",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0].state).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses to deliver a reissue for an order without a customer email", async () => {
    vi.mocked(getOrder).mockResolvedValue({
      ...ORDER,
      public_id: "ord_h5tm8qp3vn",
      email: null,
    } as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "guest-link-reissue:1",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0].state).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });

  it("reclaims an expired lease from a dead deliverer", async () => {
    const rows = freshRows();
    rows[0].state = "processing";
    rows[0].lease_expires_at = "2000-01-01 00:00:00";
    rows[1].state = "sent";
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0].state).toBe("sent");
  });

  it("sends one shipped mail with that package tracking", async () => {
    const shipment = {
      id: 1,
      public_id: "shp_h5tm8qp3vn",
      order_id: 7,
      status: "shipped",
      carrier: "usps",
      tracking_number: "9400PKG",
      label_url: null,
      shipped_at: "2026-01-01 00:00:00",
      created_at: "2026-01-01 00:00:00",
      updated_at: "2026-01-01 00:00:00",
    };
    vi.mocked(getShipmentByPublicId).mockResolvedValue(shipment as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "order-shipped:shp_h5tm8qp3vn",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(orderShippedEmail).toHaveBeenCalledWith(
      ORDER,
      "Test Shop",
      null,
      undefined,
      { carrier: "usps", number: "9400PKG" },
    );
    expect(rows[0].state).toBe("sent");
    expect(send.mock.calls[0][0].idempotencyKey).toBe(
      "order-shipped:shp_h5tm8qp3vn/shp_h5tm8qp3vn/2026-01-01T00:00:00",
    );
  });

  it("changes the idempotency key when a package is reshipped", async () => {
    const base = {
      id: 1,
      public_id: "shp_h5tm8qp3vn",
      order_id: 7,
      status: "shipped",
      carrier: "usps",
      tracking_number: "9400FIRST",
      label_url: null,
      shipped_at: "2026-01-01 00:00:00",
      created_at: "2026-01-01 00:00:00",
      updated_at: "2026-01-01 00:00:00",
    };
    vi.mocked(getShipmentByPublicId).mockResolvedValue(base as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "order-shipped:shp_h5tm8qp3vn",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);

    rows[0].state = "pending";
    rows[0].attempts = 0;
    vi.mocked(getShipmentByPublicId).mockResolvedValue({
      ...base,
      tracking_number: "9400SECOND",
      shipped_at: "2026-01-02 00:00:00",
      updated_at: "2026-01-02 00:00:00",
    } as never);
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);

    expect(send.mock.calls[0][0].idempotencyKey).toContain(
      "2026-01-01T00:00:00",
    );
    expect(send.mock.calls[1][0].idempotencyKey).toContain(
      "2026-01-02T00:00:00",
    );
    expect(send.mock.calls[0][0].idempotencyKey).not.toBe(
      send.mock.calls[1][0].idempotencyKey,
    );
  });

  it("skips a shipped mail whose package is no longer shipped", async () => {
    vi.mocked(getShipmentByPublicId).mockResolvedValue({
      id: 1,
      public_id: "shp_h5tm8qp3vn",
      order_id: 7,
      status: "pending",
      carrier: null,
      tracking_number: null,
      label_url: null,
      shipped_at: null,
      created_at: "2026-01-01 00:00:00",
      updated_at: "2026-01-01 00:00:00",
    } as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "order-shipped:shp_h5tm8qp3vn",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0].state).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });

  it("skips the legacy order-shipped row on a partly fulfilled multi-package order", async () => {
    vi.mocked(getOrder).mockResolvedValue({
      ...ORDER,
      fulfillment_status: "partially_fulfilled",
    } as never);
    vi.mocked(listShipments).mockResolvedValue([
      { status: "shipped" },
    ] as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "order-shipped",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    // One package went out; the order-level legacy mail must wait.
    expect(rows[0].state).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the legacy order-shipped row once the whole order is fulfilled", async () => {
    vi.mocked(getOrder).mockResolvedValue({
      ...ORDER,
      fulfillment_status: "fulfilled",
    } as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "order-shipped",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0].state).toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("deliverOrderNotifications fallback branches", () => {
  const send = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getEmailProvider).mockResolvedValue({ send });
    vi.mocked(getOrder).mockResolvedValue(ORDER as never);
    vi.mocked(listOrderItemsWithImages).mockResolvedValue([] as never);
    vi.mocked(listShipments).mockResolvedValue([] as never);
    vi.mocked(getStoreSettings).mockResolvedValue(SETTINGS);
    send.mockResolvedValue(undefined);
  });

  it("loads settings itself when the caller does not pass them", async () => {
    const rows = freshRows();
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x");
    expect(rows.map((r) => r.state)).toEqual(["sent", "sent"]);
    expect(getStoreSettings).toHaveBeenCalledTimes(1);
  });

  it("retries a reissue whose email provider is unavailable", async () => {
    vi.mocked(getEmailProvider).mockResolvedValue(null);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "guest-link-reissue:2",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0].state).not.toBe("skipped");
    expect(rows[0].last_error).toMatch(/provider unavailable/i);
  });

  it("parks a notification when its order row is missing", async () => {
    vi.mocked(getOrder).mockResolvedValue(null as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "customer-receipt",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0].state).toBe("dead");
    expect(rows[0].last_error).toMatch(/order row/i);
  });

  it("falls back to configured owner/store names and skips an empty owner address", async () => {
    vi.mocked(getStoreSettings).mockResolvedValue({
      ...(SETTINGS as Record<string, unknown>),
      emailNotifyTo: "",
      storeName: "",
    } as never);
    const rows = freshRows();
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x");
    expect(rows[0].state).toBe("sent");
    expect(rows[1].state).toBe("skipped");
    expect(orderConfirmationEmail).toHaveBeenCalledWith(
      ORDER,
      [],
      "https://x",
      "My Shop",
      "original",
      null,
    );
  });

  it("skips a reissue when the order has no public id", async () => {
    vi.mocked(getOrder).mockResolvedValue({
      ...ORDER,
      public_id: null,
    } as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "guest-link-reissue:1",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0].state).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });

  it("uses the numeric order id in keys for legacy orders without a public id", async () => {
    vi.mocked(getOrder).mockResolvedValue({
      ...ORDER,
      public_id: null,
      fulfillment_status: "fulfilled",
    } as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "order-shipped",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(rows[0].state).toBe("sent");
    expect(send.mock.calls[0][0].idempotencyKey).toBe("order-shipped/7");
  });

  it("falls back to updated_at when a shipped package has no shipped_at", async () => {
    vi.mocked(getShipmentByPublicId).mockResolvedValue({
      id: 1,
      public_id: "shp_h5tm8qp3vn",
      order_id: 7,
      status: "shipped",
      carrier: "usps",
      tracking_number: "9400",
      label_url: null,
      shipped_at: null,
      created_at: "2026-01-01 00:00:00",
      updated_at: "2026-02-01 00:00:00",
    } as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "order-shipped:shp_h5tm8qp3vn",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(send.mock.calls[0][0].idempotencyKey).toContain(
      "2026-02-01T00:00:00",
    );
  });

  it("includes tracking on the legacy shipped mail for a single shipped package", async () => {
    vi.mocked(getOrder).mockResolvedValue({
      ...ORDER,
      fulfillment_status: "fulfilled",
    } as never);
    vi.mocked(listShipments).mockResolvedValue([
      { status: "shipped", carrier: "royal_mail", tracking_number: "RM1" },
    ] as never);
    const rows: Row[] = [
      {
        order_id: 7,
        kind: "order-shipped",
        state: "pending",
        attempts: 0,
        lease_expires_at: null,
        last_error: null,
      },
    ];
    await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
    expect(orderShippedEmail).toHaveBeenCalledWith(
      { ...ORDER, fulfillment_status: "fulfilled" },
      "Test Shop",
      null,
      undefined,
      { carrier: "royal_mail", number: "RM1" },
    );
  });

  it("logs the unresolved-order fallback when delivery fails before loading the order", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(getEmailProvider).mockRejectedValue(
        new Error("provider lookup failed"),
      );
      const rows: Row[] = [
        {
          order_id: 7,
          kind: "customer-receipt",
          state: "pending",
          attempts: 0,
          lease_expires_at: null,
          last_error: null,
        },
      ];
      await deliverOrderNotifications(fakeDb(rows), 7, "https://x", SETTINGS);
      expect(
        log.mock.calls.some((call) =>
          String(call[0]).includes("(unresolved order)"),
        ),
      ).toBe(true);
    } finally {
      log.mockRestore();
    }
  });
});

describe("isNotificationKind", () => {
  it("accepts the fixed kinds and both versioned families", () => {
    expect(isNotificationKind("customer-receipt")).toBe(true);
    expect(isNotificationKind("owner-notification")).toBe(true);
    expect(isNotificationKind("order-shipped")).toBe(true);
    expect(isNotificationKind("order-shipped:shp_abc123")).toBe(true);
    expect(isNotificationKind("guest-link-reissue:3")).toBe(true);
  });

  it("rejects malformed versioned kinds and unknown values", () => {
    expect(isNotificationKind("order-shipped:")).toBe(false);
    expect(isNotificationKind("guest-link-reissue:")).toBe(false);
    expect(isNotificationKind("guest-link-reissue:0")).toBe(false);
    expect(isNotificationKind("guest-link-reissue:abc")).toBe(false);
    expect(isNotificationKind("whatever")).toBe(false);
  });
});
