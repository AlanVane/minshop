import { afterEach, describe, it, expect, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createOpenNodeProvider, settleOpenNodeCharge } from "./opennode";

const KEY = "opennode-api-key";
const API = "https://api.test";
const CHARGE_ID = "charge-123";

const chargeResponse = (status: string) =>
  new Response(JSON.stringify({ data: { status } }), { status: 200 });

/** Stub the authoritative charge lookup; returns the spy for call assertions. */
function stubCharge(status: string) {
  const fetchMock = vi.fn(async () => chargeResponse(status));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function hmacHex(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    k,
    new TextEncoder().encode(msg),
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const pendingRow = {
  id: 1,
  public_id: "pub-1",
  payment_hash: CHARGE_ID,
  backend: "opennode",
  bolt11: null,
  amount_sat: null,
  amount_total_cents: 4200,
  currency: "usd",
  email: null,
  items: JSON.stringify([{ id: 7, q: 2, n: "Mug", p: 2100 }]),
  reservation_id: null,
  status: "pending",
  expires_at: null,
  created_at: "2026-06-17 00:00:00",
};

// Minimal D1 stand-in: SELECT returns the pending row, UPDATE is a no-op.
function fakeDb(row: unknown): D1Database {
  return {
    prepare(sql: string) {
      return {
        bind() {
          return {
            first: async () =>
              sql.trimStart().toUpperCase().startsWith("SELECT") ? row : null,
            run: async () => ({}),
          };
        },
      };
    },
  } as unknown as D1Database;
}

function webhookBody(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("OpenNode provider — createCheckout", () => {
  it("records the expiry used by the stale-charge sweep", async () => {
    const binds: unknown[][] = [];
    const db = {
      prepare() {
        return {
          bind(...args: unknown[]) {
            binds.push(args);
            return { run: async () => ({}) };
          },
        };
      },
    } as unknown as D1Database;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: { id: CHARGE_ID, hosted_checkout_url: "https://pay.test" },
            }),
            { status: 200 },
          ),
      ),
    );

    const provider = createOpenNodeProvider(db, KEY);
    await provider.createCheckout({
      lineItems: [
        { name: "Mug", amountCents: 4200, currency: "usd", quantity: 1 },
      ],
      successUrl: "https://shop.test/order/ord_x",
      cancelUrl: "https://shop.test/cart",
      metadata: { public_id: "ord_x", reservation_id: "res-1" },
    });

    expect(binds).toHaveLength(1);
    // Columns: … ship_address, expires_at, reservation_id.
    const expiresAt = binds[0][14];
    expect(typeof expiresAt).toBe("string");
    expect(Date.parse(expiresAt as string)).toBeGreaterThan(Date.now());
  });

  it("defaults optional checkout fields and rejects failed or malformed charges", async () => {
    const binds: unknown[][] = [];
    const db = {
      prepare() {
        return {
          bind(...args: unknown[]) {
            binds.push(args);
            return { run: async () => ({}) };
          },
        };
      },
    } as unknown as D1Database;
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: { id: CHARGE_ID, hosted_checkout_url: "https://pay.test" },
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    // Empty line items exercises the default currency, and missing metadata a
    // generated order reference; no shipping means no address JSON.
    await createOpenNodeProvider(db, KEY).createCheckout({
      lineItems: [],
      successUrl: "https://shop.test/order/ord_x",
      cancelUrl: "https://shop.test/cart",
    });
    expect(binds).toHaveLength(1);
    expect(binds[0][6]).toBe("usd");
    expect(binds[0][13]).toBeNull();
    expect(binds[0][15]).toBeNull();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("bad", { status: 502 })),
    );
    await expect(
      createOpenNodeProvider(db, KEY).createCheckout({
        lineItems: [
          { name: "Mug", amountCents: 100, currency: "usd", quantity: 1 },
        ],
        successUrl: "https://shop.test/order/ord_x",
        cancelUrl: "https://shop.test/cart",
      }),
    ).rejects.toThrow("OpenNode charge failed: 502");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ data: {} }))),
    );
    await expect(
      createOpenNodeProvider(db, KEY).createCheckout({
        lineItems: [
          { name: "Mug", amountCents: 100, currency: "usd", quantity: 1 },
        ],
        successUrl: "https://shop.test/order/ord_x",
        cancelUrl: "https://shop.test/cart",
      }),
    ).rejects.toThrow("malformed charge response");
  });
});

describe("settleOpenNodeCharge", () => {
  it("settles a charge OpenNode reports paid", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => chargeResponse("paid")),
    );
    const result = await settleOpenNodeCharge(
      fakeDb(pendingRow),
      KEY,
      "https://api.test/",
      CHARGE_ID,
    );
    expect(result.type).toBe("opennode.paid");
    expect(result.order?.providerSessionId).toBe(CHARGE_ID);
    expect(fetch).toHaveBeenCalledWith(
      `https://api.test/v1/charge/${CHARGE_ID}`,
      expect.objectContaining({ headers: { Authorization: KEY } }),
    );
  });

  it.each(["expired", "failed"])(
    "releases a terminal non-payment: %s",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => chargeResponse(status)),
      );
      const result = await settleOpenNodeCharge(
        fakeDb(pendingRow),
        KEY,
        "https://api.test",
        CHARGE_ID,
      );
      expect(result.type).toBe(`opennode.${status}`);
      expect(result.releaseReservationId).toBe(pendingRow.public_id);
    },
  );

  it("parks an underpaid charge for a human instead of releasing the hold", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => chargeResponse("underpaid")),
    );
    const result = await settleOpenNodeCharge(
      fakeDb(pendingRow),
      KEY,
      "https://api.test",
      CHARGE_ID,
    );
    expect(result.type).toBe("opennode.underpaid");
    expect(result.releaseReservationId).toBeUndefined();
  });

  it("keeps the hold while the invoice may still be payable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => chargeResponse("processing")),
    );
    const result = await settleOpenNodeCharge(
      fakeDb(pendingRow),
      KEY,
      "https://api.test",
      CHARGE_ID,
    );
    expect(result.type).toBe("opennode.processing");
    expect(result.releaseReservationId).toBeUndefined();
  });

  it("returns unknown for a missing or non-OpenNode pending row", async () => {
    expect(
      await settleOpenNodeCharge(fakeDb(null), KEY, API, CHARGE_ID),
    ).toEqual({
      type: "opennode.unknown",
    });
    expect(
      await settleOpenNodeCharge(
        fakeDb({ ...pendingRow, backend: "stripe" }),
        KEY,
        API,
        CHARGE_ID,
      ),
    ).toEqual({ type: "opennode.unknown" });
  });

  it("throws on an API error or malformed charge response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 500 })),
    );
    await expect(
      settleOpenNodeCharge(fakeDb(pendingRow), KEY, API, CHARGE_ID),
    ).rejects.toThrow("OpenNode charge lookup failed: 500");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })),
    );
    await expect(
      settleOpenNodeCharge(fakeDb(pendingRow), KEY, API, CHARGE_ID),
    ).rejects.toThrow("malformed charge response");
  });

  it("uses the default API base and treats a missing status as unknown", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ data: {} }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await settleOpenNodeCharge(
      fakeDb(pendingRow),
      KEY,
      undefined,
      CHARGE_ID,
    );
    expect(result).toEqual({ type: "opennode.unknown" });
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.opennode.com/v1/charge/${CHARGE_ID}`,
      expect.anything(),
    );
  });
});

describe("OpenNode provider — verifyWebhook", () => {
  async function signedBody(status: string): Promise<string> {
    return webhookBody({
      id: CHARGE_ID,
      status,
      hashed_order: await hmacHex(KEY, CHARGE_ID),
    });
  }

  it("polls the API and settles only what OpenNode reports paid", async () => {
    const fetchMock = stubCharge("paid");
    const provider = createOpenNodeProvider(fakeDb(pendingRow), KEY, API);
    const result = await provider.verifyWebhook(
      await signedBody("paid"),
      new Headers(),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `${API}/v1/charge/${CHARGE_ID}`,
      expect.objectContaining({ headers: { Authorization: KEY } }),
    );
    expect(result.type).toBe("opennode.paid");
    expect(result.settlePendingPaymentId).toBe(CHARGE_ID);
    expect(result.order?.providerSessionId).toBe(CHARGE_ID);
    expect(result.order?.amountTotalCents).toBe(4200);
    expect(result.order?.reservationId).toBeUndefined();
    expect(result.order?.items).toEqual([
      {
        productId: 7,
        variantId: null,
        name: "Mug",
        priceCents: 2100,
        quantity: 2,
      },
    ]);
  });

  it("links only new pending payments to an explicit inventory reservation", async () => {
    stubCharge("paid");
    const provider = createOpenNodeProvider(
      fakeDb({ ...pendingRow, reservation_id: "reservation-1" }),
      KEY,
      API,
    );
    const result = await provider.verifyWebhook(
      await signedBody("paid"),
      new Headers(),
    );
    expect(result.order?.reservationId).toBe("reservation-1");
  });

  it("rejects a forged signature without calling the API", async () => {
    const fetchMock = stubCharge("paid");
    const provider = createOpenNodeProvider(fakeDb(pendingRow), KEY, API);
    const payload = webhookBody({
      id: CHARGE_ID,
      status: "paid",
      hashed_order: "deadbeef",
    });
    await expect(
      provider.verifyWebhook(payload, new Headers()),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a webhook missing its id or signature", async () => {
    const provider = createOpenNodeProvider(fakeDb(pendingRow), KEY, API);
    await expect(
      provider.verifyWebhook(webhookBody({ id: CHARGE_ID }), new Headers()),
    ).rejects.toThrow("missing id/hashed_order");
    await expect(
      provider.verifyWebhook(
        webhookBody({ hashed_order: "abc" }),
        new Headers(),
      ),
    ).rejects.toThrow("missing id/hashed_order");
  });

  it.each(["processing", "unpaid"])(
    "ignores a signed paid body when the API reports %s: no order, nothing released",
    async (status) => {
      stubCharge(status);
      const provider = createOpenNodeProvider(fakeDb(pendingRow), KEY, API);
      const result = await provider.verifyWebhook(
        await signedBody("paid"),
        new Headers(),
      );
      expect(result.type).toBe(`opennode.${status}`);
      expect(result.order).toBeUndefined();
      expect(result.settlePendingPaymentId).toBeUndefined();
      expect(result.releaseReservationId).toBeUndefined();
    },
  );

  it("settles when the API reports paid even if the body says expired", async () => {
    stubCharge("paid");
    const provider = createOpenNodeProvider(fakeDb(pendingRow), KEY, API);
    const result = await provider.verifyWebhook(
      await signedBody("expired"),
      new Headers(),
    );
    expect(result.type).toBe("opennode.paid");
    expect(result.settlePendingPaymentId).toBe(CHARGE_ID);
    expect(result.order?.providerSessionId).toBe(CHARGE_ID);
    expect(result.releaseReservationId).toBeUndefined();
  });

  it.each(["expired", "failed"])(
    "releases the hold when the API reports terminal %s, whatever the body says",
    async (status) => {
      stubCharge(status);
      const provider = createOpenNodeProvider(fakeDb(pendingRow), KEY, API);
      const result = await provider.verifyWebhook(
        await signedBody("paid"),
        new Headers(),
      );
      expect(result.type).toBe(`opennode.${status}`);
      expect(result.order).toBeUndefined();
      expect(result.releaseReservationId).toBe(pendingRow.public_id);
    },
  );

  it("parks underpaid without releasing, whatever the body says", async () => {
    stubCharge("underpaid");
    const provider = createOpenNodeProvider(fakeDb(pendingRow), KEY, API);
    const result = await provider.verifyWebhook(
      await signedBody("paid"),
      new Headers(),
    );
    expect(result.type).toBe("opennode.underpaid");
    expect(result.order).toBeUndefined();
    expect(result.releaseReservationId).toBeUndefined();
  });

  it("returns the settled order on a replay without polling the API", async () => {
    const fetchMock = stubCharge("paid");
    const provider = createOpenNodeProvider(
      fakeDb({ ...pendingRow, status: "settled" }),
      KEY,
      API,
    );
    const result = await provider.verifyWebhook(
      await signedBody("paid"),
      new Headers(),
    );
    expect(result.type).toBe("opennode.paid");
    expect(result.settlePendingPaymentId).toBe(CHARGE_ID);
    expect(result.order?.providerSessionId).toBe(CHARGE_ID);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
