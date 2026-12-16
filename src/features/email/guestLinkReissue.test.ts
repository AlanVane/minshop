import { describe, expect, it, vi } from "vitest";
import { guestLinkReissueEmail } from "./guestLinkReissue.ts";
import type { Order } from "../orders/db.ts";

vi.mock("../../i18n/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../i18n/index.ts")>();
  return { ...actual, storeI18n: () => actual.enI18n };
});
vi.mock("../../config", async () => {
  const actual =
    await vi.importActual<typeof import("../../config")>("../../config");
  return {
    ...actual,
    getConfig: () => ({
      ...actual.getConfig(),
      orderNumber: { offset: 1, step: 2, randomStep: 3 },
    }),
  };
});

const order = {
  id: 7,
  public_id: "ord_abc",
  email: "buyer@example.com",
} as Order;

describe("guestLinkReissueEmail", () => {
  const email = guestLinkReissueEmail(
    order,
    "Minishop",
    "https://shop.test/order/tok",
  );

  it("addresses the order email with the order reference in the subject", () => {
    expect(email.to).toBe("buyer@example.com");
    expect(email.subject).toMatch(/#\d+/);
  });

  it("carries the tokenized link in text and HTML button", () => {
    expect(email.text).toContain("https://shop.test/order/tok");
    expect(email.html).toContain('href="https://shop.test/order/tok"');
  });
});
