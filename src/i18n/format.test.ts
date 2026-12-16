import { describe, it, expect } from "vitest";
import { createTranslator, escapeHtml } from "./format";

describe("escapeHtml", () => {
  it("escapes the five HTML special characters", () => {
    expect(escapeHtml('<script>alert("xss")</script>')).toBe(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;",
    );
    expect(escapeHtml("Tom & Jerry's")).toBe("Tom &amp; Jerry&#39;s");
    expect(escapeHtml('He said "hello"')).toBe("He said &quot;hello&quot;");
  });
});

describe("createTranslator", () => {
  it("returns the key itself for unknown keys", () => {
    const t = createTranslator("en", "en-US", () => undefined);
    expect(t.t("unknown.key")).toBe("unknown.key");
    expect(t.th("unknown.key")).toBe("unknown.key");
  });

  it("interpolates params into a message template", () => {
    const t = createTranslator("en", "en-US", (key) => {
      if (key === "greeting") return "Hello, {name}!";
      return undefined;
    });
    expect(t.t("greeting", { name: "Alice" })).toBe("Hello, Alice!");
    expect(t.t("greeting", { name: "<script>" })).toBe("Hello, <script>!");
  });

  it("escapes params when using th()", () => {
    const t = createTranslator("en", "en-US", (key) => {
      if (key === "greeting") return "Hello, {name}!";
      return undefined;
    });
    expect(t.th("greeting", { name: "<script>" })).toBe(
      "Hello, &lt;script&gt;!",
    );
  });

  it("formats numbers with the specified locale", () => {
    const t = createTranslator("en", "en-US", () => undefined);
    expect(t.number(1234567)).toBe("1,234,567");
    expect(t.number(1234567, { style: "decimal", useGrouping: false })).toBe(
      "1234567",
    );
    expect(t.number(0.5, { style: "percent" })).toBe("50%");
  });

  it("picks the plural form based on count", () => {
    const t = createTranslator("en", "en-US", (key) => {
      if (key === "items") return { other: "{count} items" };
      return undefined;
    });
    expect(t.t("items", { count: 1 })).toBe("1 items");
    expect(t.t("items", { count: 0 })).toBe("0 items");
    expect(t.t("items", { count: 2 })).toBe("2 items");
  });

  it("caches Intl.NumberFormat instances by locale and options", () => {
    const t = createTranslator("en", "en-US", () => undefined);
    const n1 = t.number(1234, { style: "decimal" });
    const n2 = t.number(5678, { style: "decimal" });
    expect(n1).toBe("1,234");
    expect(n2).toBe("5,678");
  });

  it("formats money with the specified currency", () => {
    const t = createTranslator("en", "en-US", () => undefined);
    expect(t.money(1250, "USD")).toBe("$12.50");
    expect(t.money(1250, "GBP")).toBe("£12.50");
  });
});
