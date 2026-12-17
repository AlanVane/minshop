import { describe, expect, it } from "vitest";
import { SECURITY_HEADERS, withSecurityHeaders } from "./securityHeaders";

describe("withSecurityHeaders", () => {
  it("adds every security header", () => {
    const response = withSecurityHeaders(new Response("ok"));
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(response.headers.get(name), name).toBe(value);
    }
    expect(SECURITY_HEADERS["content-security-policy"]).toContain(
      "frame-ancestors 'none'",
    );
    expect(SECURITY_HEADERS["referrer-policy"]).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(SECURITY_HEADERS["permissions-policy"]).toContain("camera=()");
  });

  it("appends the static policy to an existing Astro page policy", () => {
    const pagePolicy = "script-src 'self' 'sha256-abc'";
    const response = withSecurityHeaders(
      new Response("ok", {
        headers: { "content-security-policy": pagePolicy },
      }),
    );
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp.startsWith(`${pagePolicy}, `)).toBe(true);
    for (const directive of SECURITY_HEADERS["content-security-policy"].split(
      "; ",
    )) {
      expect(csp).toContain(directive);
    }
  });

  it("keeps a page-specific no-referrer policy", () => {
    const response = withSecurityHeaders(
      new Response("pay", { headers: { "referrer-policy": "no-referrer" } }),
    );
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });

  it("hardens redirect responses", () => {
    const response = withSecurityHeaders(
      Response.redirect("https://pay.example/", 303),
    );
    expect(response.status).toBe(303);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(response.headers.get(name), name).toBe(value);
    }
  });

  it("has no restrictive script-src/style-src/default-src in the static policy", () => {
    // Astro's per-page CSP policy carries the generated hashes. A parallel
    // policy that restricts these directives would intersect with and block
    // every hashed inline script.
    const policy = SECURITY_HEADERS["content-security-policy"];
    expect(policy).not.toMatch(/(^|;\s*)(default-src|script-src|style-src)\b/);
  });
});
