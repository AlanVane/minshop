import { describe, it, expect } from "vitest";
import type { I18n } from "../../i18n/core";
import { attachError, describeUsage, usageLinks, validateUpload } from "./text";

describe("attachError", () => {
  it("explains a duplicate attach in words", () => {
    expect(attachError("already_attached")).toBe(
      "That image is already in this product’s gallery.",
    );
  });
  it("explains a missing-library attach in words", () => {
    expect(attachError("media_missing")).toBe(
      "That image is no longer in the media library.",
    );
  });
});

describe("validateUpload", () => {
  const file = (type: string, size: number) => ({ type, size }) as File;
  const i18n = { t: (key: string) => `<${key}>` } as unknown as I18n;

  it("accepts every supported image type at or below the byte limit", () => {
    for (const type of ["image/jpeg", "image/png", "image/webp", "image/gif"]) {
      expect(validateUpload(file(type, 1024))).toBeNull();
    }
    expect(validateUpload(file("image/png", 5 * 1024 * 1024))).toBeNull();
  });

  it("rejects unsupported types including SVG", () => {
    expect(validateUpload(file("image/svg+xml", 10), i18n)).toBe(
      "<adminProducts.media.badType>",
    );
    expect(validateUpload(file("application/pdf", 10))).toBe(
      "Image must be JPEG, PNG, WebP, or GIF.",
    );
  });

  it("rejects oversized images by one byte", () => {
    expect(validateUpload(file("image/png", 5 * 1024 * 1024 + 1), i18n)).toBe(
      "<adminProducts.media.tooLarge>",
    );
  });

  it("checks type before size", () => {
    expect(validateUpload(file("image/svg+xml", 6 * 1024 * 1024), i18n)).toBe(
      "<adminProducts.media.badType>",
    );
  });
});

describe("usageLinks", () => {
  const i18n = {
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `<${key}:${JSON.stringify(params)}>` : `<${key}>`,
  } as unknown as I18n;

  it("returns no links for an unused item", () => {
    expect(usageLinks({ products: [], pages: [], logo: false })).toEqual([]);
  });

  it("builds product, page, and logo links with tooltips", () => {
    const links = usageLinks(
      {
        products: [
          { id: 1, public_id: "prod_aaaaaaaaaa", name: "Tee" },
          { id: 2, public_id: null, name: "Cap" },
        ],
        pages: [{ id: 3, public_id: "page_bbbbbbbbbb", title: "About" }],
        logo: true,
      },
      i18n,
    );
    expect(links).toEqual([
      {
        href: "/admin/products/prod_aaaaaaaaaa/edit",
        label: "Tee",
        kind: "product",
        title: '<adminProducts.media.editProduct:{"name":"Tee"}>',
      },
      {
        href: "/admin/products/null/edit",
        label: "Cap",
        kind: "product",
        title: '<adminProducts.media.editProduct:{"name":"Cap"}>',
      },
      {
        href: "/admin/pages/page_bbbbbbbbbb/edit",
        label: "About",
        kind: "page",
        title: '<adminProducts.media.editPage:{"title":"About"}>',
      },
      {
        href: "/admin/settings",
        label: "<adminProducts.media.storeLogo>",
        kind: "logo",
        title: "<adminProducts.media.changeLogo>",
      },
    ]);
  });
});

describe("describeUsage", () => {
  const i18n = {
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `<${key}:${JSON.stringify(params)}>` : `<${key}>`,
  } as unknown as I18n;

  it("returns an empty string when unused", () => {
    expect(describeUsage({ products: [], pages: [], logo: false }, i18n)).toBe(
      "",
    );
  });

  it("describes a single usage kind", () => {
    expect(
      describeUsage(
        {
          products: [{ id: 1, public_id: null, name: "Tee" }],
          pages: [],
          logo: false,
        },
        i18n,
      ),
    ).toBe('<adminProducts.media.usageProducts:{"count":1,"names":"Tee"}>');
    expect(
      describeUsage(
        {
          products: [],
          pages: [{ id: 1, public_id: null, title: "About" }],
          logo: false,
        },
        i18n,
      ),
    ).toContain("usagePages");
    expect(describeUsage({ products: [], pages: [], logo: true }, i18n)).toBe(
      "<adminProducts.media.usageLogo>",
    );
  });

  it("joins kinds with the localized usageAnd phrase", () => {
    const result = describeUsage(
      {
        products: [{ id: 1, public_id: null, name: "Tee" }],
        pages: [{ id: 2, public_id: null, title: "About" }],
        logo: true,
      },
      i18n,
    );
    expect(result).toContain("usageAnd");
    expect(result).toContain("usageProducts");
    expect(result).toContain("usagePages");
    expect(result).toContain("usageLogo");
  });
});
