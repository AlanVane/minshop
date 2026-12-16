import { describe, expect, it, vi } from "vitest";
import { loginLinkEmail } from "./loginLink.ts";

vi.mock("../../i18n/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../i18n/index.ts")>();
  return { ...actual, storeI18n: () => actual.enI18n };
});

describe("loginLinkEmail", () => {
  const email = loginLinkEmail(
    "buyer@example.com",
    "https://shop.test/account/login?token=abc",
    "Minishop",
  );

  it("addresses the customer and the store", () => {
    expect(email.to).toBe("buyer@example.com");
    expect(email.subject).toContain("Minishop");
  });

  it("puts the link in both plain text and HTML", () => {
    expect(email.text).toContain("https://shop.test/account/login?token=abc");
    expect(email.html).toContain(
      'href="https://shop.test/account/login?token=abc"',
    );
  });
});
