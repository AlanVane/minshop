import { describe, expect, it } from "vitest";
import { catalogJson, catalogPreflight } from "./http";

describe("catalogJson", () => {
  it("returns pretty-printed JSON with open CORS headers and the default status", async () => {
    const data = { products: [{ id: "prod_aaaaaaaaaa" }] };
    const res = catalogJson(data);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-methods")).toBe(
      "GET, OPTIONS",
    );
    expect(await res.text()).toBe(JSON.stringify(data, null, 2));
  });

  it("uses the requested error status while keeping CORS", async () => {
    const res = catalogJson({ error: "Product not found" }, 404);
    expect(res.status).toBe(404);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(JSON.parse(await res.text())).toEqual({
      error: "Product not found",
    });
  });
});

describe("catalogPreflight", () => {
  it("returns an empty 204 with CORS headers", async () => {
    const res = catalogPreflight();
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-methods")).toBe(
      "GET, OPTIONS",
    );
    expect(await res.text()).toBe("");
  });
});
