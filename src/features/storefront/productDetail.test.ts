import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { loadProductDetail } from "./productDetail";
import {
  getProductBySlug,
  listProductImages,
  type Product,
} from "../products/db";
import { listVariants, listExtras } from "../products/variants";
import { categoriesForProduct, relatedProducts } from "../categories/db";
import { getRelatedStored, storeRelatedIds } from "../search";
import { enabledMethods } from "../payments";
import { markdownExcerpt, renderMarkdown } from "../pages/markdown.ts";
import { productImageSources, productImageUrl } from "../products/image";

vi.mock("../products/db", () => ({
  getProductBySlug: vi.fn(),
  listProductImages: vi.fn(),
}));
vi.mock("../products/variants", () => ({
  listVariants: vi.fn(),
  listExtras: vi.fn(),
}));
vi.mock("../categories/db", () => ({
  categoriesForProduct: vi.fn(),
  relatedProducts: vi.fn(),
}));
vi.mock("../search", () => ({
  getRelatedStored: vi.fn(),
  storeRelatedIds: vi.fn(),
}));
vi.mock("../payments", () => ({ enabledMethods: vi.fn() }));
vi.mock("../pages/markdown.ts", () => ({
  markdownExcerpt: vi.fn(() => "excerpt"),
  renderMarkdown: vi.fn(() => "<p>html</p>"),
}));
vi.mock("../products/image", () => ({
  productImageSources: vi.fn(),
  productImageUrl: vi.fn(() => "/images/media/hero.png"),
}));
vi.mock("./productCard", () => ({ buildProductCard: vi.fn(() => ({})) }));

const product = (over: Partial<Product> = {}): Product => ({
  id: 7,
  public_id: "prod_aaaaaaaaaa",
  name: "Tee",
  slug: "tee",
  description: null,
  price_cents: 1200,
  currency: "gbp",
  image_key: "media/hero.png",
  stock: 0,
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
  related_ids: null,
  created_at: "2026-01-01 10:00:00",
  ...over,
});

const settings = {
  cartEnabled: true,
  buyNowEnabled: true,
  homePage: null,
} as never;

function options(over: Record<string, unknown> = {}) {
  return {
    slug: "tee",
    searchParams: new URLSearchParams(),
    settings: undefined,
    imageBaseUrl: "",
    delivery: undefined,
    currency: "gbp",
    origin: "https://shop.test",
    pathname: "/products/tee",
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProductBySlug).mockResolvedValue(product());
  vi.mocked(categoriesForProduct).mockResolvedValue([]);
  vi.mocked(getRelatedStored).mockResolvedValue([]);
  vi.mocked(listVariants).mockResolvedValue([]);
  vi.mocked(listExtras).mockResolvedValue([]);
  vi.mocked(listProductImages).mockResolvedValue([]);
  vi.mocked(relatedProducts).mockResolvedValue([]);
  vi.mocked(enabledMethods).mockReturnValue([]);
  vi.mocked(productImageSources).mockReturnValue({
    src: "/img/hero.png",
  } as never);
  vi.mocked(productImageUrl).mockReturnValue("/images/media/hero.png");
});

describe("loadProductDetail", () => {
  it("returns not_found without querying when no slug is supplied", async () => {
    await expect(
      loadProductDetail({} as D1Database, options({ slug: undefined })),
    ).resolves.toEqual({ status: "not_found" });
    expect(getProductBySlug).not.toHaveBeenCalled();
  });

  it("handles a shop with no description, no gallery, sold-out stock, and pending related ids", async () => {
    vi.mocked(getRelatedStored).mockResolvedValue(null as never);
    const loaded = await loadProductDetail({} as D1Database, options());
    expect(loaded.status).toBe("ok");
    if (loaded.status !== "ok") return;

    expect(loaded.model.descriptionHtml).toBeNull();
    expect(loaded.seo.description).toBeNull();
    expect(loaded.model.soldOut).toBe(true);
    expect(loaded.model.heroImage).toEqual({
      src: "/img/hero.png",
      alt: "Tee",
      priority: true,
    });
    expect(loaded.purchase.showBuyNow).toBe(false);
    expect(enabledMethods).not.toHaveBeenCalled();
    expect(loaded.seo.jsonLd).toContain("schema.org/OutOfStock");
    expect(loaded.seo.jsonLd).not.toContain('"description"');

    expect(loaded.backfillRelated).toBeInstanceOf(Function);
    await loaded.backfillRelated!();
    expect(storeRelatedIds).toHaveBeenCalledWith(7, 4);
  });

  it("renders descriptions, settings rails, image/variant anchors, and related cards", async () => {
    vi.mocked(getProductBySlug).mockResolvedValue(
      product({
        description: "## Tee\n\nSoft cotton.",
        stock: 10,
        variant_label: "Size",
      }),
    );
    vi.mocked(categoriesForProduct).mockResolvedValue([
      { name: "Tops", slug: "tops" } as never,
    ]);
    vi.mocked(getRelatedStored).mockResolvedValue([
      { id: 2, public_id: "prod_bbbbbbbbbb" } as never,
    ]);
    vi.mocked(listProductImages).mockResolvedValue([
      {
        id: 10,
        public_id: "pimg_aaaaaaaaaa",
        image_key: "media/hero.png",
        alt: "",
      } as never,
    ]);
    vi.mocked(listVariants).mockResolvedValue([
      {
        id: 1,
        public_id: "var_aaaaaaaaaa",
        label: "Small",
        price_cents: 1200,
        stock: 3,
        image_id: 10,
      } as never,
      {
        id: 2,
        public_id: "var_bbbbbbbbbb",
        label: "Large",
        price_cents: 1400,
        stock: 0,
        image_id: 99,
      } as never,
      {
        id: 3,
        public_id: "var_cccccccccc",
        label: "Medium",
        price_cents: 1200,
        stock: 2,
        image_id: null,
      } as never,
    ]);
    vi.mocked(enabledMethods).mockReturnValue(["stripe"]);

    const loaded = await loadProductDetail(
      {} as D1Database,
      options({
        settings,
        searchParams: new URLSearchParams("error=declined"),
      }),
    );
    expect(loaded.status).toBe("ok");
    if (loaded.status !== "ok") return;

    expect(loaded.model.descriptionHtml).toBe("<p>html</p>");
    expect(loaded.seo.description).toBe("excerpt");
    expect(loaded.model.priceVaries).toBe(true);
    expect(loaded.model.related).toHaveLength(1);
    expect(loaded.model.categories).toEqual([
      { text: "Tops", href: "/categories/tops" },
    ]);
    expect(loaded.purchase.showBuyNow).toBe(true);
    expect(loaded.purchase.variants.map((v) => v.imageAnchor)).toEqual([
      "pimg_aaaaaaaaaa",
      "",
      "",
    ]);
    expect(loaded.model.error).toBe("declined");
    expect(loaded.seo.jsonLd).toContain("schema.org/InStock");
    expect(markdownExcerpt).toHaveBeenCalledWith(
      "## Tee\n\nSoft cotton.",
      5000,
    );
    expect(markdownExcerpt).toHaveBeenCalledWith("## Tee\n\nSoft cotton.", 160);
    expect(renderMarkdown).toHaveBeenCalledWith("## Tee\n\nSoft cotton.", {
      baseUrl: "",
    });
  });
});
