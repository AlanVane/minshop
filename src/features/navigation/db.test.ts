import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import type { I18n } from "../../i18n/core";
import {
  addMenuItem,
  catalogIsOrphaned,
  getMenuItemIdByPublicId,
  getMenus,
  groupMenus,
  isMenuLocation,
  isMenuTargetType,
  isSingleton,
  menuItemIdsByPublicId,
  MENU_CAPS,
  MENU_ITEMS_SQL,
  moveMenuItem,
  normalizeLabel,
  removeMenuItem,
  reorderMenuItems,
  resolveMenuHref,
  setMenuItemLabel,
  singletonLabel,
  toMenuItem,
  visibleItems,
  type MenuItemRow,
} from "./db";

describe("navigation/db pure helpers", () => {
  it("resolves hrefs per target type, honoring the storefront home-page override", () => {
    expect(resolveMenuHref("home", null, null)).toBe("/");
    expect(resolveMenuHref("catalog", null, null)).toBe("/");
    expect(resolveMenuHref("catalog", null, "page:1")).toBe("/products");
    expect(resolveMenuHref("page", "about", null)).toBe("/pages/about");
    expect(resolveMenuHref("product", "tee", null)).toBe("/products/tee");
    expect(resolveMenuHref("category", "hats", null)).toBe("/categories/hats");
  });

  it("validates locations/types and detects singletons", () => {
    expect(isMenuLocation("header")).toBe(true);
    expect(isMenuLocation("footer")).toBe(true);
    expect(isMenuLocation("sidebar")).toBe(false);
    expect(isMenuLocation(null)).toBe(false);
    expect(isMenuTargetType("home")).toBe(true);
    expect(isMenuTargetType("page")).toBe(true);
    expect(isMenuTargetType("url")).toBe(false);
    expect(isSingleton("home")).toBe(true);
    expect(isSingleton("catalog")).toBe(true);
    expect(isSingleton("page")).toBe(false);
  });

  it("normalizes labels: trims, nulls blanks, and caps at 60 chars", () => {
    expect(normalizeLabel("  Sale  ")).toBe("Sale");
    expect(normalizeLabel("   ")).toBeNull();
    expect(normalizeLabel(null)).toBeNull();
    expect(normalizeLabel(undefined)).toBeNull();
    expect(normalizeLabel("x".repeat(100))).toHaveLength(60);
  });

  it("translates singleton labels", () => {
    const i18n = { t: (key: string) => `<${key}>` } as unknown as I18n;
    expect(singletonLabel("home", i18n)).toBe(
      "<adminContent.navigation.singletonHome>",
    );
    expect(singletonLabel("catalog", i18n)).toBe(
      "<adminContent.navigation.singletonCatalog>",
    );
    expect(singletonLabel("home")).toBe("Home");
    expect(singletonLabel("catalog")).toBe("Shop");
  });

  const row = (overrides: Partial<MenuItemRow> = {}): MenuItemRow => ({
    id: 1,
    public_id: "nav_aaaaaaaaaa",
    location: "header",
    target_type: "page",
    target_id: 5,
    position: 0,
    label: null,
    target_name: "About",
    target_slug: "about",
    available: 1,
    ...overrides,
  });

  it("toMenuItem builds display text, fallback names, href, and flags", () => {
    expect(toMenuItem(row(), null)).toMatchObject({
      text: "About",
      targetName: "About",
      href: "/pages/about",
      available: true,
      targetExists: true,
    });
    expect(toMenuItem(row({ label: "Custom" }), null).text).toBe("Custom");
    expect(
      toMenuItem(
        row({
          target_type: "catalog",
          target_id: null,
          target_name: "Shop",
          target_slug: null,
        }),
        "page:1",
      ),
    ).toMatchObject({
      text: "Shop",
      href: "/products",
      available: true,
      targetExists: true,
    });
    // A deleted target keeps a custom label but marks targetExists false.
    expect(
      toMenuItem(
        row({
          target_name: null,
          target_slug: null,
          label: "Gone",
          available: 0,
        }),
        null,
      ),
    ).toMatchObject({
      text: "Gone",
      targetName: null,
      available: false,
      targetExists: false,
    });
    // No label and no target name renders empty text.
    expect(
      toMenuItem(
        row({
          target_name: null,
          target_slug: null,
          label: null,
          available: 0,
        }),
        null,
      ).text,
    ).toBe("");
  });

  it("groupMenus splits header/footer and ignores unknown locations", () => {
    const menus = groupMenus(
      [
        row({ id: 1, location: "header" }),
        row({
          id: 2,
          location: "footer",
          target_type: "category",
          target_name: "Hats",
          target_slug: "hats",
        }),
        row({ id: 3, location: "sidebar" as never }),
      ],
      null,
    );
    expect(menus.header.map((i) => i.id)).toEqual([1]);
    expect(menus.footer.map((i) => i.id)).toEqual([2]);
  });

  it("visibleItems drops unavailable items and empty text", () => {
    const visible = (label: string, available: boolean) =>
      toMenuItem(
        row({ label, target_name: "About", available: available ? 1 : 0 }),
        null,
      );
    expect(
      visibleItems([
        visible("Shown", true),
        visible("Broken", false),
        toMenuItem(row({ label: null, target_name: null, available: 1 }), null),
      ]).map((i) => i.text),
    ).toEqual(["Shown"]);
  });
});

function seededMenus() {
  return createFakeD1({
    seed: `
      INSERT INTO pages (id, title, slug, published) VALUES (1, 'About', 'about', 1), (2, 'Draft', 'draft', 0);
      INSERT INTO products (id, name, slug, price_cents, active) VALUES (1, 'Tee', 'tee', 1000, 1), (2, 'Hidden', 'hidden', 1000, 0);
      INSERT INTO categories (id, name, slug) VALUES (1, 'Hats', 'hats');
      INSERT INTO menu_items (id, location, target_type, target_id, position, label, public_id)
        VALUES
          (1, 'header', 'home', NULL, 0, NULL, 'nav_aaaaaaaaaa'),
          (2, 'header', 'page', 1, 1, 'Custom About', 'nav_bbbbbbbbbb'),
          (3, 'header', 'product', 2, 2, NULL, 'nav_cccccccccc'),
          (4, 'header', 'page', 999, 3, 'Company', 'nav_dddddddddd'),
          (5, 'footer', 'catalog', NULL, 0, NULL, 'nav_eeeeeeeeee'),
          (6, 'footer', 'category', 1, 1, NULL, 'nav_ffffffffff');
    `,
  });
}

describe("getMenus", () => {
  it("resolves menu rows with availability, names, and hrefs", async () => {
    const fake = seededMenus();
    const menus = await getMenus(fake.db, null);
    expect(menus.header.map((i) => i.id)).toEqual([1, 2, 3, 4]);
    expect(menus.footer.map((i) => i.id)).toEqual([5, 6]);

    expect(menus.header[0]).toMatchObject({
      text: "Home",
      targetName: "Home",
      href: "/",
      available: true,
      targetExists: true,
    });
    expect(menus.header[1]).toMatchObject({
      text: "Custom About",
      targetName: "About",
      href: "/pages/about",
      available: true,
      targetExists: true,
    });
    expect(menus.header[2]).toMatchObject({
      text: "Hidden",
      href: "/products/hidden",
      available: false,
      targetExists: true,
    });
    expect(menus.header[3]).toMatchObject({
      text: "Company",
      targetName: null,
      available: false,
      targetExists: false,
    });
    expect(menus.footer[0]).toMatchObject({
      text: "Shop",
      targetName: "Shop",
      href: "/",
      available: true,
    });
    expect(menus.footer[1]).toMatchObject({
      text: "Hats",
      href: "/categories/hats",
      available: true,
    });
    fake.close();
  });

  it("uses /products for the catalog link once the home page is overridden", async () => {
    const fake = seededMenus();
    const menus = await getMenus(fake.db, "page:1");
    expect(menus.footer[0]?.href).toBe("/products");
    fake.close();
  });

  it("returns empty menus when there are no items", async () => {
    const fake = createFakeD1();
    await expect(getMenus(fake.db, null)).resolves.toEqual({
      header: [],
      footer: [],
    });
    expect(MENU_ITEMS_SQL).toContain("LIMIT 6");
    fake.close();
  });
});

describe("addMenuItem", () => {
  function navigationDb() {
    return createFakeD1({
      seed: `
        INSERT INTO pages (id, title, slug, published) VALUES (1, 'About', 'about', 1), (2, 'Draft', 'draft', 0);
        INSERT INTO products (id, name, slug, price_cents, active) VALUES (1, 'Tee', 'tee', 1000, 1), (2, 'Hidden', 'hidden', 1000, 0);
        INSERT INTO categories (id, name, slug) VALUES (1, 'Hats', 'hats');
      `,
    });
  }

  it("adds available targets, appending the next position", async () => {
    const fake = navigationDb();
    const first = await addMenuItem(fake.db, {
      location: "header",
      targetType: "page",
      targetId: 1,
      label: null,
    });
    expect(first.ok).toBe(true);
    const second = await addMenuItem(fake.db, {
      location: "header",
      targetType: "category",
      targetId: 1,
      label: "Shop hats",
    });
    expect(second.ok).toBe(true);
    const rows = await fake.db
      .prepare(
        "SELECT target_type, label, position, public_id FROM menu_items ORDER BY position",
      )
      .all<Record<string, unknown>>();
    expect(rows.results).toMatchObject([
      { target_type: "page", label: null, position: 0 },
      { target_type: "category", label: "Shop hats", position: 1 },
    ]);
    expect(String(rows.results[0]!.public_id)).toMatch(/^nav_/);
    fake.close();
  });

  it("refuses draft pages, inactive products, and unknown/missing targets", async () => {
    const fake = navigationDb();
    const draft = await addMenuItem(fake.db, {
      location: "header",
      targetType: "page",
      targetId: 2,
      label: null,
    });
    expect(draft).toEqual({ ok: false, reason: "unavailable" });
    const inactive = await addMenuItem(fake.db, {
      location: "header",
      targetType: "product",
      targetId: 2,
      label: null,
    });
    expect(inactive).toEqual({ ok: false, reason: "unavailable" });
    const missing = await addMenuItem(fake.db, {
      location: "header",
      targetType: "category",
      targetId: 999,
      label: null,
    });
    expect(missing).toEqual({ ok: false, reason: "unavailable" });
    // A singleton with a non-null target id is invalid too.
    expect(
      await addMenuItem(fake.db, {
        location: "header",
        targetType: "home",
        targetId: 1,
        label: null,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
    fake.close();
  });

  it("allows one singleton per location and reports duplicate", async () => {
    const fake = navigationDb();
    expect(
      await addMenuItem(fake.db, {
        location: "header",
        targetType: "home",
        targetId: null,
        label: null,
      }),
    ).toMatchObject({ ok: true });
    expect(
      await addMenuItem(fake.db, {
        location: "header",
        targetType: "home",
        targetId: null,
        label: null,
      }),
    ).toEqual({ ok: false, reason: "duplicate" });
    // Same singleton in the other menu is allowed.
    expect(
      await addMenuItem(fake.db, {
        location: "footer",
        targetType: "home",
        targetId: null,
        label: null,
      }),
    ).toMatchObject({ ok: true });
    fake.close();
  });

  it("refuses another item once the location cap is reached", async () => {
    const fake = navigationDb();
    for (let i = 0; i < MENU_CAPS.header; i++) {
      expect(
        await addMenuItem(fake.db, {
          location: "header",
          targetType: "category",
          targetId: 1,
          label: null,
        }),
      ).toMatchObject({ ok: true });
    }
    expect(
      await addMenuItem(fake.db, {
        location: "header",
        targetType: "category",
        targetId: 1,
        label: null,
      }),
    ).toEqual({ ok: false, reason: "full" });
    fake.close();
  });
});

describe("menu item lookups and mutations", () => {
  it("resolves public ids to row ids and maps one menu's items", async () => {
    const fake = seededMenus();
    expect(await getMenuItemIdByPublicId(fake.db, "nav_aaaaaaaaaa")).toBe(1);
    expect(await getMenuItemIdByPublicId(fake.db, "nav_missing000")).toBeNull();

    await fake.db
      .prepare(
        "INSERT INTO menu_items (location, target_type, target_id, position, public_id) VALUES ('header', 'category', 1, 9, NULL)",
      )
      .run();
    const map = await menuItemIdsByPublicId(fake.db, "footer");
    expect(map.get("nav_eeeeeeeeee")).toBe(5);
    expect(map.get("nav_ffffffffff")).toBe(6);
    expect(map.has("nav_aaaaaaaaaa")).toBe(false);
    expect(map.size).toBe(2);
    fake.close();
  });

  it("removes items and sets labels", async () => {
    const fake = seededMenus();
    await removeMenuItem(fake.db, 2);
    expect(
      await fake.db
        .prepare("SELECT COUNT(*) AS n FROM menu_items WHERE id = 2")
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });

    await setMenuItemLabel(fake.db, 1, "Start");
    expect(
      await fake.db
        .prepare("SELECT label FROM menu_items WHERE id = 1")
        .first<{ label: string }>(),
    ).toEqual({ label: "Start" });
    await setMenuItemLabel(fake.db, 1, null);
    expect(
      await fake.db
        .prepare("SELECT label FROM menu_items WHERE id = 1")
        .first<{ label: null }>(),
    ).toEqual({ label: null });
    fake.close();
  });

  it("moveMenuItem swaps positions with the previous/next neighbour and no-ops at edges", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO menu_items (id, location, target_type, target_id, position, public_id)
          VALUES (1, 'header', 'category', 1, 0, 'nav_aaaaaaaaaa'),
                 (2, 'header', 'category', 1, 1, 'nav_bbbbbbbbbb'),
                 (3, 'header', 'category', 1, 2, 'nav_cccccccccc');
      `,
    });
    const positions = async () =>
      (
        await fake.db
          .prepare("SELECT id, position FROM menu_items ORDER BY position, id")
          .all<{ id: number; position: number }>()
      ).results;

    await moveMenuItem(fake.db, 2, "up");
    expect((await positions()).map((r) => r.id)).toEqual([2, 1, 3]);

    await moveMenuItem(fake.db, 2, "up"); // no neighbour above
    expect((await positions()).map((r) => r.id)).toEqual([2, 1, 3]);

    await moveMenuItem(fake.db, 3, "down"); // no neighbour below
    expect((await positions()).map((r) => r.id)).toEqual([2, 1, 3]);

    await moveMenuItem(fake.db, 2, "down");
    expect((await positions()).map((r) => r.id)).toEqual([1, 2, 3]);

    await moveMenuItem(fake.db, 999, "up"); // missing row
    expect((await positions()).map((r) => r.id)).toEqual([1, 2, 3]);
    fake.close();
  });

  it("reorderMenuItems validates a complete duplicate-free permutation scoped by location", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO menu_items (id, location, target_type, target_id, position, public_id)
          VALUES (1, 'header', 'category', 1, 0, 'nav_aaaaaaaaaa'),
                 (2, 'header', 'category', 1, 1, 'nav_bbbbbbbbbb'),
                 (3, 'footer', 'category', 1, 0, 'nav_cccccccccc');
      `,
    });
    const order = async () =>
      (
        await fake.db
          .prepare(
            "SELECT id FROM menu_items WHERE location = 'header' ORDER BY position, id",
          )
          .all<{ id: number }>()
      ).results.map((r) => r.id);

    expect(await reorderMenuItems(fake.db, "header", [2, 1, 2])).toBe(false); // duplicate
    expect(await reorderMenuItems(fake.db, "header", [1])).toBe(false); // incomplete
    expect(await reorderMenuItems(fake.db, "header", [1, 2, 3])).toBe(false); // wrong location row
    expect(await reorderMenuItems(fake.db, "header", [])).toBe(false); // nonempty menu

    expect(await reorderMenuItems(fake.db, "header", [2, 1])).toBe(true);
    expect(await order()).toEqual([2, 1]);
    // Footer item untouched.
    expect(
      await fake.db
        .prepare("SELECT id, position FROM menu_items WHERE id = 3")
        .first(),
    ).toEqual({ id: 3, position: 0 });

    expect(await reorderMenuItems(fake.db, "header", [])).toBe(false);
    // Empty menu accepts an empty list.
    await fake.db
      .prepare("DELETE FROM menu_items WHERE location = 'footer'")
      .run();
    expect(await reorderMenuItems(fake.db, "footer", [])).toBe(true);
    fake.close();
  });

  it("reorderMenuItems chunks large menus into bounded CASE updates", async () => {
    const fake = createFakeD1();
    for (let i = 1; i <= 31; i++) {
      await fake.db
        .prepare(
          "INSERT INTO menu_items (location, target_type, target_id, position, public_id) VALUES ('footer', 'category', 1, ?, ?)",
        )
        .bind(i - 1, `nav_${String(i).padStart(10, "a")}`)
        .run();
    }
    const ids = Array.from({ length: 31 }, (_, i) => i + 1).reverse();
    expect(await reorderMenuItems(fake.db, "footer", ids)).toBe(true);
    const rows = await fake.db
      .prepare(
        "SELECT id, position FROM menu_items WHERE location = 'footer' ORDER BY position",
      )
      .all<{ id: number; position: number }>();
    expect(rows.results.map((r) => r.id)).toEqual(ids);
    fake.close();
  });
});

describe("catalogIsOrphaned", () => {
  function orphanDb() {
    return createFakeD1({
      seed: `
        INSERT INTO pages (id, title, slug, published) VALUES (1, 'About', 'about', 1), (2, 'Draft', 'draft', 0);
        INSERT INTO products (id, name, slug, price_cents, active) VALUES (1, 'Tee', 'tee', 1000, 1), (2, 'Hidden', 'hidden', 1000, 0);
      `,
    });
  }

  it("is false when home is the catalog, the override is dangling, or no link is needed", async () => {
    const fake = orphanDb();
    expect(await catalogIsOrphaned(fake.db, null)).toBe(false);
    expect(await catalogIsOrphaned(fake.db, "")).toBe(false);
    expect(await catalogIsOrphaned(fake.db, "page:2")).toBe(false); // draft unlinking
    expect(await catalogIsOrphaned(fake.db, "page:999")).toBe(false);
    expect(await catalogIsOrphaned(fake.db, "product:2")).toBe(false);
    expect(await catalogIsOrphaned(fake.db, "bogus:1")).toBe(false);
    fake.close();
  });

  it("is true for a live home override with no catalog menu item", async () => {
    const fake = orphanDb();
    expect(await catalogIsOrphaned(fake.db, "page:1")).toBe(true);
    expect(await catalogIsOrphaned(fake.db, "product:1")).toBe(true);
    fake.close();
  });

  it("is false once any catalog item exists in a menu", async () => {
    const fake = orphanDb();
    await fake.db
      .prepare(
        "INSERT INTO menu_items (location, target_type, target_id, position, public_id) VALUES ('footer', 'catalog', NULL, 0, 'nav_aaaaaaaaaa')",
      )
      .run();
    expect(await catalogIsOrphaned(fake.db, "page:1")).toBe(false);
    fake.close();
  });
});
