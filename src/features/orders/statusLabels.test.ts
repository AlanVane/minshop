import { describe, expect, it } from "vitest";
import type { I18n } from "../../i18n/core";
import { orderStatusLabel, snapshotSourceLabel } from "./statusLabels";

const i18n = {
  t: (key: string) => `<${key}>`,
  th: (key: string) => `<${key}>`,
  intl: undefined,
} as unknown as I18n;

describe("orderStatusLabel", () => {
  it("translates known payment statuses", () => {
    expect(orderStatusLabel("paid", i18n)).toBe("<adminOrders.status.paid>");
    expect(orderStatusLabel("refunded", i18n)).toBe(
      "<adminOrders.status.refunded>",
    );
    expect(orderStatusLabel("pending", i18n)).toBe(
      "<adminOrders.status.pending>",
    );
  });

  it("returns an unknown status verbatim", () => {
    expect(orderStatusLabel("disputed", i18n)).toBe("disputed");
  });

  it("does not resolve prototype-property names through the lookup table", () => {
    expect(orderStatusLabel("toString", i18n)).toBe("toString");
    expect(orderStatusLabel("constructor", i18n)).toBe("constructor");
    expect(orderStatusLabel("__proto__", i18n)).toBe("__proto__");
    expect(orderStatusLabel("hasOwnProperty", i18n)).toBe("hasOwnProperty");
  });

  it("defaults to the English catalog", () => {
    expect(orderStatusLabel("paid")).toBe("paid");
  });
});

describe("snapshotSourceLabel", () => {
  it("translates known snapshot sources", () => {
    expect(snapshotSourceLabel("stripe", i18n)).toBe(
      "<adminOrders.snapshotSource.stripe>",
    );
    expect(snapshotSourceLabel("pending_payment", i18n)).toBe(
      "<adminOrders.snapshotSource.pendingPayment>",
    );
  });

  it("returns an unknown source verbatim", () => {
    expect(snapshotSourceLabel("legacy", i18n)).toBe("legacy");
  });

  it("does not resolve prototype-property names", () => {
    expect(snapshotSourceLabel("toString", i18n)).toBe("toString");
    expect(snapshotSourceLabel("__proto__", i18n)).toBe("__proto__");
  });

  it("defaults to the English catalog", () => {
    expect(snapshotSourceLabel("stripe")).toBe("Stripe checkout");
  });
});
