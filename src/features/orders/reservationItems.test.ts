import { describe, expect, it } from "vitest";
import { reservationItems, type ReservationLine } from "./reservationItems.ts";
import type { Product } from "../products/db.ts";

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 1,
    public_id: null,
    name: "Tee",
    slug: "tee",
    description: null,
    price_cents: 1000,
    currency: "GBP",
    image_key: null,
    stock: 10,
    active: 1,
    variant_label: null,
    weight_grams: null,
    requires_shipping: 1,
    hs_code: null,
    country_of_origin: null,
    customs_description: null,
    members_only: 0,
    file_key: null,
    file_name: null,
    file_mime: null,
    file_size_bytes: null,
    ...overrides,
  } as Product;
}

function line(overrides: Partial<ReservationLine> = {}): ReservationLine {
  return {
    product: product(),
    qty: 2,
    name: "Tee",
    unitPriceCents: 1000,
    variantId: null,
    ...overrides,
  };
}

describe("reservationItems", () => {
  it("copies product identity, price, and quantity into the snapshot", () => {
    const [item] = reservationItems([line()]);
    expect(item).toMatchObject({
      productId: 1,
      variantId: null,
      name: "Tee",
      priceCents: 1000,
      quantity: 2,
    });
  });

  it("converts requires_shipping 0 to false", () => {
    const [item] = reservationItems([
      line({ product: product({ requires_shipping: 0 }) }),
    ]);
    expect(item.requiresShipping).toBe(false);
  });

  it("omits file fields when the product has no file_key", () => {
    const [item] = reservationItems([line()]);
    expect(item).not.toHaveProperty("fileKey");
  });

  it("copies the digital entitlement when the product carries a file", () => {
    const p = product({
      requires_shipping: 0,
      file_key: "digital/zine.pdf",
      file_name: "zine.pdf",
      file_mime: "application/pdf",
      file_size_bytes: 12345,
    });
    const [item] = reservationItems([line({ product: p })]);
    expect(item).toMatchObject({
      fileKey: "digital/zine.pdf",
      fileName: "zine.pdf",
      fileMime: "application/pdf",
      fileSizeBytes: 12345,
    });
  });
});
