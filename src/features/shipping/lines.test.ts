import { describe, expect, it } from "vitest";
import type { Product } from "../products/db";
import type { ProductVariant } from "../products/variants";
import {
  shipmentWeightFor,
  toWeightLine,
  type CheckoutLineLike,
} from "./lines";

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 1,
    name: "Tee",
    requires_shipping: 1,
    weight_grams: 200,
    ...overrides,
  } as Product;
}

function variant(overrides: Partial<ProductVariant> = {}): ProductVariant {
  return {
    id: 11,
    label: "Large",
    weight_grams: 250,
    ...overrides,
  } as ProductVariant;
}

describe("toWeightLine", () => {
  it("maps product fields and uses the product weight when no variant is set", () => {
    expect(toWeightLine({ product: product(), qty: 3 })).toEqual({
      productId: 1,
      variantId: null,
      name: "Tee",
      quantity: 3,
      requiresShipping: true,
      productWeightGrams: 200,
      variantWeightGrams: null,
    });
  });

  it("carries the variant weight and id", () => {
    const line = toWeightLine({
      product: product(),
      variant: variant(),
      qty: 1,
    });
    expect(line.variantId).toBe(11);
    expect(line.variantWeightGrams).toBe(250);
  });

  it("maps requires_shipping = 0 to false", () => {
    expect(
      toWeightLine({ product: product({ requires_shipping: 0 }), qty: 1 })
        .requiresShipping,
    ).toBe(false);
  });

  it("prefers the display name, falling back to the product name", () => {
    expect(
      toWeightLine({ product: product(), qty: 1, name: "Tee (Large)" }).name,
    ).toBe("Tee (Large)");
    expect(toWeightLine({ product: product(), qty: 1 }).name).toBe("Tee");
  });
});

describe("shipmentWeightFor", () => {
  it("sums mixed lines with variant weights overriding the product", () => {
    const lines: CheckoutLineLike[] = [
      { product: product({ id: 1, weight_grams: 200 }), qty: 2 },
      {
        product: product({ id: 2, weight_grams: 100 }),
        variant: variant({ weight_grams: 250 }),
        qty: 1,
      },
    ];
    expect(shipmentWeightFor(lines)).toEqual({
      shippingRequired: true,
      itemWeightGrams: 650,
      missingWeight: [],
    });
  });

  it("uses an explicit variant weight of 0 instead of inheriting", () => {
    const line: CheckoutLineLike = {
      product: product({ weight_grams: 200 }),
      variant: variant({ weight_grams: 0 }),
      qty: 2,
    };
    expect(shipmentWeightFor([line]).itemWeightGrams).toBe(0);
  });

  it("reports an unknown weight once per product/variant and returns null total", () => {
    const unknown = product({ id: 3, name: "Mystery", weight_grams: null });
    const result = shipmentWeightFor([
      { product: product(), qty: 1 },
      { product: unknown, qty: 1 },
      { product: unknown, qty: 2 },
    ]);
    expect(result.shippingRequired).toBe(true);
    expect(result.itemWeightGrams).toBeNull();
    expect(result.missingWeight).toEqual([
      { productId: 3, variantId: null, name: "Mystery" },
    ]);
  });

  it("skips digital lines entirely", () => {
    const digital = product({
      id: 4,
      requires_shipping: 0,
      weight_grams: null,
    });
    expect(shipmentWeightFor([{ product: digital, qty: 1 }])).toEqual({
      shippingRequired: false,
      itemWeightGrams: 0,
      missingWeight: [],
    });
  });

  it("ignores a missing weight on a digital line in a mixed cart", () => {
    const digital = product({
      id: 4,
      requires_shipping: 0,
      weight_grams: null,
    });
    const result = shipmentWeightFor([
      { product: product({ weight_grams: 150 }), qty: 2 },
      { product: digital, qty: 1 },
    ]);
    expect(result).toEqual({
      shippingRequired: true,
      itemWeightGrams: 300,
      missingWeight: [],
    });
  });
});
