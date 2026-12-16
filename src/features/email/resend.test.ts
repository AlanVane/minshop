import { afterEach, describe, expect, it, vi } from "vitest";
import { createResendEmail } from "./resend";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: {
  ok: boolean;
  status: number;
  text?: () => Promise<string>;
}) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: response.ok,
    status: response.status,
    text: response.text ?? (async () => ""),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const message = {
  to: "buyer@example.com",
  subject: "Your order",
  html: "<p>Hi</p>",
  text: "Hi",
};

describe("createResendEmail", () => {
  it("posts to the Resend API with bearer auth and the from header", async () => {
    const fetchMock = stubFetch({ ok: true, status: 200 });
    const provider = createResendEmail("re_test_key", {
      email: "shop@example.com",
      name: "Minishop",
    });
    await provider.send(message);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer re_test_key");
    expect(headers["content-type"]).toBe("application/json");
    expect(headers).not.toHaveProperty("idempotency-key");

    expect(JSON.parse(init.body as string)).toEqual({
      from: "Minishop <shop@example.com>",
      to: ["buyer@example.com"],
      subject: "Your order",
      html: "<p>Hi</p>",
      text: "Hi",
    });
  });

  it("sends idempotency-key only when provided", async () => {
    const fetchMock = stubFetch({ ok: true, status: 200 });
    const provider = createResendEmail("re_key", {
      email: "shop@example.com",
      name: "",
    });
    await provider.send({ ...message, idempotencyKey: "order-123" });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["idempotency-key"]).toBe("order-123");
    expect(JSON.parse(init.body as string).from).toBe("shop@example.com");
  });

  it("throws with the status and response text on non-2xx", async () => {
    stubFetch({ ok: false, status: 422, text: async () => "invalid from" });
    const provider = createResendEmail("re_key", {
      email: "shop@example.com",
      name: "S",
    });
    await expect(provider.send(message)).rejects.toThrow(
      "Resend send failed (422): invalid from",
    );
  });

  it("still throws a status error when reading the error body fails", async () => {
    stubFetch({
      ok: false,
      status: 500,
      text: async () => {
        throw new Error("stream gone");
      },
    });
    const provider = createResendEmail("re_key", {
      email: "shop@example.com",
      name: "S",
    });
    await expect(provider.send(message)).rejects.toThrow(
      "Resend send failed (500): ",
    );
  });
});
