import { describe, expect, it, vi } from "vitest";
import { createI18n } from "../../i18n/core";
import {
  orderConfirmationEmail,
  orderNotificationEmail,
  orderRefundedEmail,
  orderShippedEmail,
} from "./orderConfirmation.ts";
import type { Order, OrderItemWithImage } from "../orders/db.ts";

vi.mock("../../config", async () => {
  const actual =
    await vi.importActual<typeof import("../../config")>("../../config");
  return {
    ...actual,
    getConfig: () => ({
      orderNumber: { offset: 1, step: 2, randomStep: 3 },
      images: { baseUrl: "" },
    }),
  };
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

const shipAddress = JSON.stringify({
  name: "王小明",
  line1: "南京東路一段 1 號",
  line2: "",
  city: "台北市",
  state: "台北",
  postal: "104",
  country: "TW",
});

describe("transactional email rendering by locale", () => {
  it("renders the order confirmation in Traditional Chinese", () => {
    const zh = createI18n("zh-TW");
    const email = orderConfirmationEmail(
      order({ discount_cents: 500, tax_cents: 200 }),
      [item()],
      "https://shop.test",
      "Minishop",
      "original",
      "https://shop.test/order/tok",
      zh,
    );
    expect(email.subject).toContain("你的 Minishop 訂單");
    expect(email.text).toContain("感謝訂購！");
    expect(email.text).toContain("運費：");
    expect(email.text).toContain("折扣：");
    expect(email.text).toContain("稅金：");
    expect(email.text).toContain(`總計：${zh.money(2900, "GBP")}`);
    expect(email.text).toContain("查看訂單：https://shop.test/order/tok");
    expect(email.html).toContain("感謝你的訂購");
    expect(email.html).toContain("查看我的訂單");
    expect(email.html).toContain(zh.money(2000, "GBP"));
    expect(email.text).toContain("Tee × 2");
    expect(email.text).not.toMatch(/email\.[a-z]/);
    expect(email.text).not.toContain("Thank you");
    expect(email.text).not.toContain("Shipping");
    expect(email.html).not.toContain("Thank you");
    expect(email.html).not.toContain("Shipping");
  });

  it("renders the store-owner notification in Traditional Chinese", () => {
    const zh = createI18n("zh-TW");
    const email = orderNotificationEmail(
      order({ ship_address: shipAddress }),
      [item()],
      "owner@example.com",
      "https://shop.test",
      "Minishop",
      "original",
      zh,
    );
    expect(email.subject).toContain("新訂單");
    expect(email.text).toContain("收到新訂單");
    expect(email.text).toContain("顧客：buyer@example.com");
    expect(email.text).toContain("收件地址：");
    expect(email.text).toContain("王小明");
    expect(email.text).toContain("南京東路一段 1 號");
    expect(email.text).toContain(`總計：${zh.money(2900, "GBP")}`);
    expect(email.html).toContain("前往後台查看");
    expect(email.html).toContain(`https://shop.test/admin/orders/ord_abc`);
    expect(email.text).not.toMatch(/email\.[a-z]/);
    expect(email.text).not.toContain("New order");
    expect(email.html).not.toContain("Ship to");
    expect(email.html).not.toContain("View in admin");
  });

  it("renders refund and shipment notices in Traditional Chinese", () => {
    const zh = createI18n("zh-TW");
    const refunded = orderRefundedEmail(
      order({ payment_method: "stripe" }),
      500,
      500,
      "Minishop",
      "https://shop.test/order/tok",
      zh,
    );
    expect(refunded.subject).toContain("有一筆退款");
    expect(refunded.text).toContain("已辦理部分退款");
    expect(refunded.text).toContain(`已退款：${zh.money(500, "GBP")}`);
    expect(refunded.text).toContain("信用卡退款通常在");
    expect(refunded.html).toContain("退款處理中");
    expect(refunded.text).not.toMatch(/email\.[a-z]/);
    expect(refunded.text).not.toContain("Refunded");

    const shipped = orderShippedEmail(
      order({
        delivery_method: "shipping",
        tracking_carrier: "royal_mail",
        tracking_number: "AB123456GB",
      }),
      "Minishop",
      "https://shop.test/order/tok",
      zh,
      { carrier: "royal_mail", number: "AB123456GB" },
    );
    expect(shipped.subject).toContain("已出貨");
    expect(shipped.text).toContain("已出貨");
    expect(shipped.text).toContain("Royal Mail");
    expect(shipped.text).toContain("AB123456GB");
    expect(shipped.html).toContain("查詢配送進度");
    expect(shipped.text).not.toMatch(/email\.[a-z]/);
    expect(shipped.text).not.toContain("Your order");
    expect(shipped.html).not.toContain("Track package");
  });

  it("renders the order confirmation in Polish with localized money", () => {
    const pl = createI18n("pl");
    const email = orderConfirmationEmail(
      order({
        currency: "PLN",
        amount_total_cents: 14900,
        shipping_cents: 1000,
      }),
      [item({ price_cents: 6950 })],
      "https://shop.test",
      "Minishop",
      "original",
      "https://shop.test/order/tok",
      pl,
    );
    expect(email.subject).toContain("Twoje zamówienie nr");
    expect(email.text).toContain("Dziękujemy za zamówienie!");
    expect(email.text).toContain("Dostawa:");
    expect(email.text).toContain("Razem:");
    expect(email.text).toContain("139,00");
    expect(email.text).toContain("10,00");
    expect(email.html).toContain("Dziękujemy za zamówienie");
    expect(email.html).toContain("Zobacz zamówienie");
    expect(email.text).not.toMatch(/email\.[a-z]/);
    expect(email.text).not.toContain("Thank you");
    expect(email.html).not.toContain("Thank you for your order");
  });
});
