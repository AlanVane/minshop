import { describe, expect, it } from "vitest";
import { readBoundedText, readUrlEncodedForm } from "./requestBody";

const post = (body: BodyInit, headers?: HeadersInit) =>
  new Request("https://shop.example/api/webhook", {
    method: "POST",
    body,
    headers,
  });

const form = (body: BodyInit, headers?: HeadersInit) =>
  post(body, {
    "content-type": "application/x-www-form-urlencoded",
    ...headers,
  });

describe("readBoundedText", () => {
  it("reads a body under the cap", async () => {
    await expect(readBoundedText(post("hello"), 10)).resolves.toBe("hello");
  });

  it("rejects a declared content-length over the cap", async () => {
    await expect(
      readBoundedText(post("hello", { "content-length": "5" }), 4),
    ).resolves.toBeNull();
  });

  it("rejects a request with no content-type header", async () => {
    const request = new Request("https://shop.example/checkout");
    await expect(readUrlEncodedForm(request, 1024)).resolves.toEqual({
      ok: false,
      reason: "unsupported_content_type",
    });
  });

  it("rejects a streamed body over the cap without a declared length", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("hello"));
        controller.close();
      },
    });
    const request = new Request("https://shop.example/api/webhook", {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit);
    await expect(readBoundedText(request, 4)).resolves.toBeNull();
  });

  it("returns an empty string for a bodyless request", async () => {
    const request = new Request("https://shop.example/api/webhook", {
      method: "POST",
    });
    await expect(readBoundedText(request, 10)).resolves.toBe("");
  });
});

describe("readUrlEncodedForm", () => {
  it("parses fields and repeated keys", async () => {
    const result = await readUrlEncodedForm(
      form("email=ada%40example.com&extra=a&extra=b"),
      1024,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.form.get("email")).toBe("ada@example.com");
    expect(result.form.getAll("extra")).toEqual(["a", "b"]);
  });

  it("accepts a charset parameter", async () => {
    const result = await readUrlEncodedForm(
      form("a=1", {
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      }),
      1024,
    );
    expect(result.ok).toBe(true);
  });

  it("rejects a declared body over the cap", async () => {
    await expect(readUrlEncodedForm(form("hello"), 4)).resolves.toEqual({
      ok: false,
      reason: "too_large",
    });
  });

  it("rejects multipart instead of buffering it", async () => {
    const multipart = post(
      '--x\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--x--',
      {
        "content-type": "multipart/form-data; boundary=x",
      },
    );
    await expect(readUrlEncodedForm(multipart, 1024)).resolves.toEqual({
      ok: false,
      reason: "unsupported_content_type",
    });
  });

  it("rejects a missing content type", async () => {
    const request = new Request("https://shop.example/checkout", {
      method: "POST",
      body: "a=1",
    });
    await expect(readUrlEncodedForm(request, 1024)).resolves.toEqual({
      ok: false,
      reason: "unsupported_content_type",
    });
  });
});
