import { describe, expect, it, vi } from "vitest";
import {
  orderConfirmationEmail,
  orderNotificationEmail,
  orderRefundedEmail,
  orderShippedEmail,
} from "./orderConfirmation.ts";
import type { Order, OrderItemWithImage } from "../orders/db.ts";

vi.mock("../../i18n/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../i18n/index.ts")>();
  return { ...actual, storeI18n: () => actual.enI18n };
});

const config = vi.hoisted(() => ({
  orderNumber: { offset: 1, step: 2, randomStep: 3 },
  images: { baseUrl: "" },
}));
vi.mock("../../config", async () => {
  const actual =
    await vi.importActual<typeof import("../../config")>("../../config");
  return { ...actual, getConfig: () => config };
});

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 7,
    public_id: "ord_abc",
    provider_session_id: null,
    email: "buyer@example.com",
    amount_total_cents: 2900,
    shipping_cents: 400,
    shipping_label: null,
    shipping_weight_grams: null,
    discount_cents: 0,
    tax_cents: 0,
    currency: "GBP",
    status: "paid",
    payment_method: null,
    provider_payment_id: null,
    provider_refunded_cents: 0,
    external_refunded_cents: 0,
    refund_review_reason: null,
    refund_reviewed_at: null,
    refund_reviewed_by: null,
    refunded_cents: 0,
    fulfillment_status: "unfulfilled",
    tracking_carrier: null,
    tracking_number: null,
    fulfilled_at: null,
    label_url: null,
    click_drop_order_id: null,
    click_drop_pushed_at: null,
    click_drop_push_uncertain_at: null,
    click_drop_sync_dead_at: null,
    click_drop_synced_at: null,
    click_drop_sync_attempts: 0,
    ship_address: null,
    delivery_method: null,
    ...overrides,
  } as Order;
}

function item(overrides: Partial<OrderItemWithImage> = {}): OrderItemWithImage {
  return {
    id: 1,
    order_id: 7,
    product_id: 1,
    variant_id: null,
    name: "Tee",
    price_cents: 1000,
    quantity: 2,
    public_id: null,
    file_key: null,
    file_name: null,
    file_mime: null,
    file_size_bytes: null,
    image_key: null,
    ...overrides,
  } as OrderItemWithImage;
}

describe("orderConfirmationEmail", () => {
  it("prices item lines as price × quantity", () => {
    const email = orderConfirmationEmail(
      order(),
      [item()],
      "https://shop.test",
      "Minishop",
    );
    expect(email.text).toContain("Tee × 2: £20.00");
  });

  it("shows shipping/discount/tax/total rows conditionally", () => {
    const email = orderConfirmationEmail(
      order(),
      [item()],
      "https://shop.test",
      "Minishop",
    );
    expect(email.text).toContain("Shipping");
    expect(email.text).not.toContain("Discount");
    expect(email.html).toContain("Total");
  });

  it("omits shipping when zero, shows discount and tax when set", () => {
    const email = orderConfirmationEmail(
      order({ shipping_cents: 0, discount_cents: 500, tax_cents: 200 }),
      [item()],
      "https://shop.test",
      "Minishop",
    );
    expect(email.text).not.toContain("Shipping");
    expect(email.text).toContain("Discount");
    expect(email.text).toContain("Tax");
  });

  it("adds the download note only for digital items with a guest link", () => {
    const digital = [item({ file_key: "dl/zine.pdf" })];
    const withUrl = orderConfirmationEmail(
      order(),
      digital,
      "https://shop.test",
      "Minishop",
      "original",
      "https://shop.test/order/tok",
    );
    expect(withUrl.text).toContain("download");
    const noUrl = orderConfirmationEmail(
      order(),
      digital,
      "https://shop.test",
      "Minishop",
    );
    expect(noUrl.text).not.toContain("download");
    const physical = orderConfirmationEmail(
      order(),
      [item()],
      "https://shop.test",
      "Minishop",
      "original",
      "https://shop.test/order/tok",
    );
    expect(physical.text).not.toContain("download");
  });

  it("includes the view-order button and link only with a guest URL", () => {
    const withUrl = orderConfirmationEmail(
      order(),
      [item()],
      "https://shop.test",
      "Minishop",
      "original",
      "https://shop.test/order/tok",
    );
    expect(withUrl.text).toContain("https://shop.test/order/tok");
    expect(withUrl.html).toContain('href="https://shop.test/order/tok"');
    const noUrl = orderConfirmationEmail(
      order(),
      [item()],
      "https://shop.test",
      "Minishop",
    );
    expect(noUrl.text).not.toContain("View your order");
    expect(noUrl.html).not.toContain("/order/tok");
  });

  it("renders an image thumbnail cell with the site origin", () => {
    const email = orderConfirmationEmail(
      order(),
      [item({ image_key: "media/tee.png" })],
      "https://shop.test",
      "Minishop",
    );
    expect(email.html).toContain(
      'src="https://shop.test/images/media/tee.png"',
    );
  });
});

describe("orderNotificationEmail", () => {
  it("includes address, totals, admin link, and the public id in the subject", () => {
    const email = orderNotificationEmail(
      order({
        shipping_cents: 0,
        discount_cents: 300,
        tax_cents: 100,
        ship_address: JSON.stringify({
          name: "A B",
          line1: "1 High St",
          city: "London",
          country: "GB",
        }),
      }),
      [item()],
      "owner@example.com",
      "https://shop.test",
      "Minishop",
    );
    expect(email.to).toBe("owner@example.com");
    expect(email.subject).toContain("ord_abc");
    expect(email.text).toContain("1 High St");
    expect(email.text).toContain("https://shop.test/admin/orders/ord_abc");
    expect(email.text).toContain("buyer@example.com");
  });

  it("omits the admin link for legacy rows without a public id", () => {
    const email = orderNotificationEmail(
      order({ public_id: null }),
      [item()],
      "owner@example.com",
      "https://shop.test",
      "Minishop",
    );
    expect(email.subject).not.toContain(" - ");
    expect(email.text).not.toContain("/admin/orders/");
  });
});

describe("orderShippedEmail", () => {
  it("renders carrier, tracking number, and track link for shipping orders", () => {
    const email = orderShippedEmail(
      order({
        delivery_method: "shipping",
        tracking_carrier: "royal_mail",
        tracking_number: "AB123",
      }),
      "Minishop",
      null,
      undefined,
      { carrier: "royal_mail", number: "AB123" },
    );
    expect(email.text).toContain("AB123");
    expect(email.text).toMatch(/https:\/\/[^\s]*royal[^\s]*/i);
  });

  it("uses ready/pickup copy for pickup and digital orders", () => {
    expect(
      orderShippedEmail(
        order({ delivery_method: "pickup" }),
        "Minishop",
        undefined,
        undefined,
        {
          carrier: null,
          number: null,
        },
      ).text.toLowerCase(),
    ).toContain("ready");
    expect(orderShippedEmail(order(), "Minishop").text.toLowerCase()).toContain(
      "ready",
    );
  });

  it("adds the guest footer link when both tracking and a guest URL exist", () => {
    const email = orderShippedEmail(
      order({ delivery_method: "shipping" }),
      "Minishop",
      "https://shop.test/order/tok",
      undefined,
      { carrier: null, number: null },
    );
    expect(email.text).toContain("https://shop.test/order/tok");
  });
});

describe("orderRefundedEmail", () => {
  it("describes full refunds in card timing for null/legacy methods", () => {
    const email = orderRefundedEmail(order(), 2900, 2900, "Minishop");
    expect(email.subject.toLowerCase()).toContain("refund");
    expect(email.text).not.toContain("still");
  });

  it("shows prior total and remaining balance for partial refunds on other rails", () => {
    const email = orderRefundedEmail(
      order({ payment_method: "lightning" }),
      1000,
      1500,
      "Minishop",
    );
    expect(email.text).toContain("£10.00");
    expect(email.text).toContain("£14.00"); // remaining (29.00 - 15.00)
    expect(email.text).toContain("£15.00"); // refunded so far
  });
});
