import { describe, it, expect, afterEach, vi } from "vitest";
import { createLnbitsBackend } from "./lnbits";

const URL = "https://lnbits.example.com";
const KEY = "invoice-read-key";

afterEach(() => vi.unstubAllGlobals());

describe("LNbits backend", () => {
  it("createInvoice maps payment_request→bolt11 and includes the per-invoice webhook", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(
          JSON.stringify({ payment_hash: "h1", payment_request: "lnbc2..." }),
          {
            status: 200,
          },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const inv = await createLnbitsBackend(URL, KEY).createInvoice({
      amountSat: 500,
      description: "order",
      webhookUrl: "https://shop.example.com/api/webhook",
    });
    expect(inv).toEqual({ bolt11: "lnbc2...", paymentHash: "h1" });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://lnbits.example.com/api/v1/payments");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body).toMatchObject({
      out: false,
      amount: 500,
      webhook: "https://shop.example.com/api/webhook",
    });
    expect((init as RequestInit).headers).toMatchObject({ "X-Api-Key": KEY });
  });

  it("getIncoming reports paid", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ paid: true }), { status: 200 }),
      ),
    );
    expect(await createLnbitsBackend(URL, KEY).getIncoming("h1")).toEqual({
      paid: true,
    });
  });

  it("verifyWebhook extracts the payment hash (unsigned)", async () => {
    const evt = await createLnbitsBackend(URL, KEY).verifyWebhook(
      JSON.stringify({ payment_hash: "h1", paid: true }),
      new Headers(),
    );
    expect(evt).toEqual({ paymentHash: "h1", paid: true });
  });

  it("trims trailing slashes and includes all optional invoice fields", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ payment_hash: "h1", payment_request: "lnbc" }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    await createLnbitsBackend(
      "https://lnbits.example.com///",
      KEY,
    ).createInvoice({
      amountSat: 123,
      description: "Order #1",
      expirySeconds: 900,
      webhookUrl: "https://shop.test/w",
      externalId: "ord_abc",
    });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe(
      "https://lnbits.example.com/api/v1/payments",
    );
    const body = JSON.parse(
      ((fetchMock.mock.calls[0] as unknown[])[1] as RequestInit).body as string,
    );
    expect(body).toEqual({
      out: false,
      amount: 123,
      memo: "Order #1",
      expiry: 900,
      webhook: "https://shop.test/w",
      extra: { externalId: "ord_abc" },
    });
  });

  it("omits optional invoice fields when absent", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ payment_hash: "h1", payment_request: "lnbc" }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    await createLnbitsBackend(URL, KEY).createInvoice({
      amountSat: 10,
      description: "order",
    });
    const body = JSON.parse(
      ((fetchMock.mock.calls[0] as unknown[])[1] as RequestInit).body as string,
    );
    expect(body).toEqual({ out: false, amount: 10, memo: "order" });
  });

  it("retries transient network failures and 5xx responses up to three attempts", async () => {
    vi.useFakeTimers();
    try {
      let fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new Error("socket hang up"))
        .mockRejectedValueOnce(new Error("timeout"))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ payment_hash: "h1", payment_request: "lnbc" }),
            { status: 200 },
          ),
        );
      vi.stubGlobal("fetch", fetchMock);
      const p1 = createLnbitsBackend(URL, KEY).createInvoice({
        amountSat: 1,
        description: "x",
      });
      await vi.advanceTimersByTimeAsync(1000);
      await expect(p1).resolves.toEqual({ bolt11: "lnbc", paymentHash: "h1" });
      expect(fetchMock).toHaveBeenCalledTimes(3);

      fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
        .mockResolvedValueOnce(new Response("gateway timeout", { status: 504 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ payment_hash: "h2", payment_request: "lnbc2" }),
            { status: 200 },
          ),
        );
      vi.stubGlobal("fetch", fetchMock);
      const p2 = createLnbitsBackend(URL, KEY).createInvoice({
        amountSat: 1,
        description: "x",
      });
      await vi.advanceTimersByTimeAsync(1000);
      await expect(p2).resolves.toEqual({ bolt11: "lnbc2", paymentHash: "h2" });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws after exhausting network retries with the last error message", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new Error("first"))
        .mockRejectedValueOnce(new Error("second"))
        .mockRejectedValueOnce(new Error("final network error"));
      vi.stubGlobal("fetch", fetchMock);
      const promise = createLnbitsBackend(URL, KEY).createInvoice({
        amountSat: 1,
        description: "x",
      });
      const assertion = expect(promise).rejects.toThrow(
        "LNbits createinvoice failed: final network error",
      );
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry 4xx responses and throws the status", async () => {
    const fetchMock = vi.fn(
      async () => new Response("forbidden", { status: 403 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      createLnbitsBackend(URL, KEY).createInvoice({
        amountSat: 1,
        description: "x",
      }),
    ).rejects.toThrow("LNbits createinvoice failed: 403");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws after exhaustingly repeated 5xx responses", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(
        async () => new Response("down", { status: 500 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const promise = createLnbitsBackend(URL, KEY).createInvoice({
        amountSat: 1,
        description: "x",
      });
      const assertion = expect(promise).rejects.toThrow(
        "LNbits createinvoice failed: 500",
      );
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects malformed invoice responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ payment_request: "only-half" }), {
            status: 200,
          }),
      ),
    );
    await expect(
      createLnbitsBackend(URL, KEY).createInvoice({
        amountSat: 1,
        description: "x",
      }),
    ).rejects.toThrow("LNbits: malformed invoice response");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ payment_hash: "only-hash" }), {
            status: 200,
          }),
      ),
    );
    await expect(
      createLnbitsBackend(URL, KEY).createInvoice({
        amountSat: 1,
        description: "x",
      }),
    ).rejects.toThrow("LNbits: malformed invoice response");
  });

  it("getIncoming treats 404 as unpaid, throws on other non-ok, and encodes the hash", async () => {
    let fetchMock = vi.fn(
      async () => new Response("not found", { status: 404 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      createLnbitsBackend(URL, KEY).getIncoming("a/b c"),
    ).resolves.toEqual({
      paid: false,
    });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe(
      "https://lnbits.example.com/api/v1/payments/a%2Fb%20c",
    );
    const init = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit;
    expect((init.headers as Record<string, string>)["X-Api-Key"]).toBe(KEY);
    expect(init.signal).toBeTruthy();

    fetchMock = vi.fn(async () => new Response("boom", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      createLnbitsBackend(URL, KEY).getIncoming("h1"),
    ).rejects.toThrow("LNbits getIncoming failed: 500");
  });

  it("getIncoming reports false when paid is absent or false", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ paid: false }), { status: 200 }),
      ),
    );
    expect(await createLnbitsBackend(URL, KEY).getIncoming("h1")).toEqual({
      paid: false,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })),
    );
    expect(await createLnbitsBackend(URL, KEY).getIncoming("h1")).toEqual({
      paid: false,
    });
  });

  it("verifyWebhook rejects missing hash and malformed JSON, and preserves paid=false", async () => {
    const backend = createLnbitsBackend(URL, KEY);
    await expect(
      backend.verifyWebhook(JSON.stringify({ paid: true }), new Headers()),
    ).rejects.toThrow("LNbits: webhook missing payment_hash");
    await expect(
      backend.verifyWebhook("not json", new Headers()),
    ).rejects.toThrow();
    expect(
      await backend.verifyWebhook(
        JSON.stringify({ payment_hash: "h1", paid: false }),
        new Headers(),
      ),
    ).toEqual({
      paymentHash: "h1",
      paid: false,
    });
    expect(
      await backend.verifyWebhook(
        JSON.stringify({ payment_hash: "h1" }),
        new Headers(),
      ),
    ).toEqual({
      paymentHash: "h1",
      paid: true,
    });
  });
});
