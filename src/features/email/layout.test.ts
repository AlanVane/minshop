import { describe, expect, it, vi } from "vitest";
import {
  escapeHtml,
  emailButton,
  emailLabel,
  emailShell,
  emailItemsTable,
} from "./layout.ts";

vi.mock("../../i18n/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../i18n/index.ts")>();
  return { ...actual, storeI18n: () => actual.enI18n };
});

describe("escapeHtml", () => {
  it("escapes the five HTML-significant characters", () => {
    expect(escapeHtml('<a href="x">&\'</a>')).toBe(
      "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;",
    );
  });
});

describe("emailButton", () => {
  it("links the href and escapes the label", () => {
    const html = emailButton("https://shop.test/o", "View & order");
    expect(html).toContain('href="https://shop.test/o"');
    expect(html).toContain("View &amp; order");
  });
});

describe("emailLabel", () => {
  it("renders escaped muted label text", () => {
    expect(emailLabel("Ship & store")).toContain("Ship &amp; store");
  });
});

describe("emailShell", () => {
  it("renders store name, heading, and body", () => {
    const html = emailShell({
      storeName: "Minishop",
      heading: "Thanks",
      body: "<p>content</p>",
    });
    expect(html).toContain("Minishop");
    expect(html).toContain("Thanks");
    expect(html).toContain("<p>content</p>");
    expect(html).not.toContain("Questions about");
  });

  it("renders the subheading and footer when provided", () => {
    const html = emailShell({
      storeName: "Minishop",
      heading: "H",
      subheading: "Order #1",
      body: "",
      footer: "Reply anytime",
    });
    expect(html).toContain("Order #1");
    expect(html).toContain("Reply anytime");
  });
});

describe("emailItemsTable", () => {
  it("renders line items with amounts and strong totals", () => {
    const html = emailItemsTable(
      [{ thumb: "", name: "Tee & cap", quantity: 2, amount: "£20.00" }],
      [{ label: "Total", amount: "£20.00", strong: true }],
    );
    expect(html).toContain("Tee &amp; cap");
    expect(html).toContain("£20.00");
    expect(html).toContain("font-weight:600");
  });
});
