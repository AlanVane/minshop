import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AstroCookies } from "astro";
import {
  cartCount,
  clearCart,
  COUNT_COOKIE,
  readCart,
  resolveCart,
  writeCart,
} from "./cart";
import type { Product } from "../products/db";
import type { ProductExtra, ProductVariant } from "../products/variants";

const mockProducts = vi.hoisted(() => [] as Product[]);
const mockVariants = vi.hoisted(() => [] as ProductVariant[]);
const mockExtras = vi.hoisted(() => [] as ProductExtra[]);
vi.mock("../products/db", () => ({
  getProductsByPublicIds: vi.fn(async () => mockProducts),
}));
vi.mock("../products/variants", () => ({
  getActiveVariantsByPublicIds: vi.fn(async () => mockVariants),
  getActiveExtrasByPublicIds: vi.fn(async () => mockExtras),
}));

const P = "prod_k7m2qx8vn6";
const V = "var_n9fx2km7qc";
const X1 = "xtra_aaaaaaaaaa";
const X2 = "xtra_bbbbbbbbbb";

/** Minimal AstroCookies stand-in serving one raw `cart` cookie value. */
const cookiesWith = (value: unknown): AstroCookies =>
  ({
    get: (name: string) =>
      name === "cart" ? { json: () => value } : undefined,
  }) as unknown as AstroCookies;

interface SetCall {
  name: string;
  value: unknown;
  opts: Record<string, unknown>;
}
function recordingCookies() {
  const sets: SetCall[] = [];
  const deletes: Array<{ name: string; opts: unknown }> = [];
  const cookies = {
    set(name: string, value: unknown, opts: Record<string, unknown> = {}) {
      sets.push({ name, value, opts });
    },
    delete(name: string, opts: unknown) {
      deletes.push({ name, opts });
    },
  } as unknown as AstroCookies;
  return { cookies, sets, deletes };
}

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 1,
    public_id: P,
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

function variant(overrides: Partial<ProductVariant> = {}): ProductVariant {
  return {
    id: 10,
    public_id: V,
    product_id: 1,
    label: "Large",
    price_cents: 1200,
    stock: 3,
    sku: null,
    position: 0,
    active: 1,
    image_id: null,
    weight_grams: null,
    ...overrides,
  } as ProductVariant;
}

function extra(overrides: Partial<ProductExtra> = {}): ProductExtra {
  return {
    id: 20,
    public_id: X1,
    product_id: 1,
    label: "Gift wrap",
    price_delta_cents: 250,
    position: 0,
    active: 1,
    ...overrides,
  } as ProductExtra;
}

beforeEach(() => {
  mockProducts.length = 0;
  mockVariants.length = 0;
  mockExtras.length = 0;
});

describe("cartCount", () => {
  it("sums line quantities", () => {
    expect(cartCount({ [P]: 2, [`${P}:${V}`]: 3 })).toBe(5);
  });

  it("is 0 for an empty cart", () => {
    expect(cartCount({})).toBe(0);
  });
});

describe("readCart (cookie v2)", () => {
  it("reads a v2 cookie of public-ID keys", () => {
    expect(
      readCart(cookiesWith({ v: 2, items: { [P]: 2, [`${P}:${V}`]: 1 } })),
    ).toEqual({
      [P]: 2,
      [`${P}:${V}`]: 1,
    });
  });

  it("expires a pre-cutover cookie (bare map, no version marker)", () => {
    expect(readCart(cookiesWith({ "5": 2, "5:12#3,7": 1 }))).toEqual({});
  });

  it("expires any other cookie version", () => {
    expect(readCart(cookiesWith({ v: 1, items: { [P]: 2 } }))).toEqual({});
    expect(readCart(cookiesWith({ v: 3, items: { [P]: 2 } }))).toEqual({});
  });

  it("drops numeric legacy keys even inside a v2 envelope", () => {
    expect(readCart(cookiesWith({ v: 2, items: { "5": 2, [P]: 1 } }))).toEqual({
      [P]: 1,
    });
  });

  it("drops malformed quantities and clamps oversized ones", () => {
    expect(
      readCart(cookiesWith({ v: 2, items: { [P]: "x", [`${P}:${V}`]: 500 } })),
    ).toEqual({ [`${P}:${V}`]: 99 });
  });

  it("is empty for a missing or non-object cookie", () => {
    expect(readCart(cookiesWith(undefined))).toEqual({});
    expect(readCart(cookiesWith("nope"))).toEqual({});
  });
});

describe("writeCart / clearCart", () => {
  it("writes a v2 envelope plus the script-readable count cookie", () => {
    const { cookies, sets } = recordingCookies();
    writeCart(cookies, { [P]: 2, [`${P}:${V}`]: 1 }, true);

    expect(sets).toHaveLength(2);
    const [cart, count] = sets;
    expect(cart.name).toBe("cart");
    expect(cart.value).toEqual({ v: 2, items: { [P]: 2, [`${P}:${V}`]: 1 } });
    expect(cart.opts).toMatchObject({
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      maxAge: 60 * 60 * 24 * 30,
    });

    expect(count.name).toBe(COUNT_COOKIE);
    expect(count.value).toBe("3");
    expect(count.opts).toMatchObject({
      path: "/",
      httpOnly: false,
      sameSite: "lax",
      secure: true,
      maxAge: 60 * 60 * 24 * 30,
    });
  });

  it("honors secure=false in non-HTTPS contexts", () => {
    const { cookies, sets } = recordingCookies();
    writeCart(cookies, {}, false);
    expect(sets.every((s) => s.opts.secure === false)).toBe(true);
    expect(sets[1].value).toBe("0");
  });

  it("clearCart deletes both cookies at the root path", () => {
    const { cookies, deletes } = recordingCookies();
    clearCart(cookies);
    expect(deletes).toEqual([
      { name: "cart", opts: { path: "/" } },
      { name: COUNT_COOKIE, opts: { path: "/" } },
    ]);
  });
});

describe("resolveCart", () => {
  it("returns empty for an empty cart and for malformed keys", async () => {
    expect(await resolveCart(null as never, {})).toEqual({
      lines: [],
      subtotalCents: 0,
    });
    expect(await resolveCart(null as never, { "5": 2, bogus: 1 })).toEqual({
      lines: [],
      subtotalCents: 0,
    });
  });

  it("drops products missing from the active catalog", async () => {
    mockProducts.push(product());
    const result = await resolveCart(null as never, {
      [P]: 1,
      prod_zzzzzzzzzz: 2,
    });
    expect(result.lines.map((l) => l.key)).toEqual([P]);
  });

  it("drops a variant that does not belong to the product (cross-product)", async () => {
    mockProducts.push(product());
    mockVariants.push(variant({ product_id: 999 }));
    const result = await resolveCart(null as never, { [`${P}:${V}`]: 1 });
    expect(result.lines).toEqual([]);
    expect(result.subtotalCents).toBe(0);
  });

  it("keeps only active extras belonging to the product and prices them in", async () => {
    mockProducts.push(product());
    mockExtras.push(
      extra({ id: 20, public_id: X1, product_id: 1, price_delta_cents: 250 }),
      extra({ id: 21, public_id: X2, product_id: 2, price_delta_cents: 999 }),
    );
    const key = `${P}#${X1},${X2}`;
    const result = await resolveCart(null as never, { [key]: 2 });
    expect(result.lines).toHaveLength(1);
    const line = result.lines[0]!;
    expect(line.extras.map((e) => e.public_id)).toEqual([X1]);
    expect(line.unitPriceCents).toBe(1250);
    expect(line.lineTotalCents).toBe(2500);
    expect(result.subtotalCents).toBe(2500);
  });

  it("prices variant + extras from the DB and uses variant stock", async () => {
    mockProducts.push(product({ stock: 10, price_cents: 1000 }));
    mockVariants.push(variant({ stock: 3, price_cents: 1200 }));
    mockExtras.push(extra({ price_delta_cents: 250 }));
    const key = `${P}:${V}#${X1}`;
    const result = await resolveCart(null as never, { [key]: 2 });
    const line = result.lines[0]!;
    expect(line.variant?.public_id).toBe(V);
    expect(line.unitPriceCents).toBe(1450);
    expect(line.availableStock).toBe(3);
    expect(line.product.price_cents).toBe(1000);
  });

  it("falls back to product stock when the line has no variant", async () => {
    mockProducts.push(product({ stock: 7 }));
    const result = await resolveCart(null as never, { [P]: 1 });
    expect(result.lines[0]!.availableStock).toBe(7);
    expect(result.lines[0]!.unitPriceCents).toBe(1000);
  });
});
