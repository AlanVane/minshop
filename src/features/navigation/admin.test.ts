import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { I18n } from "../../i18n/core";
import type { MenuItem, MenuTargetType } from "./db";
import {
  menuReferencesFor,
  targetChoices,
  targetTypeLabel,
  unavailableReason,
} from "./admin";

const i18n = {
  t: (key: string) => `<${key}>`,
  th: (key: string) => `<${key}>`,
  intl: undefined,
} as unknown as I18n;

function item(overrides: Partial<MenuItem> = {}): MenuItem {
  return {
    id: 1,
    publicId: "nav_aaaaaaaaaa",
    location: "header",
    targetType: "page",
    targetId: 5,
    position: 0,
    label: null,
    text: "About",
    targetName: "About",
    href: "/pages/about",
    available: true,
    targetExists: true,
    ...overrides,
  };
}

describe("unavailableReason", () => {
  it("returns null for an available item", () => {
    expect(unavailableReason(item({ available: true }), i18n)).toBeNull();
  });

  it("reports a missing target before checking the target type or label", () => {
    expect(
      unavailableReason(
        item({
          available: false,
          targetExists: false,
          targetType: "page",
          label: "Custom label survives",
        }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.targetMissing>");
  });

  it("reports draft pages", () => {
    expect(
      unavailableReason(
        item({ available: false, targetExists: true, targetType: "page" }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.pageDraft>");
  });

  it("reports inactive products", () => {
    expect(
      unavailableReason(
        item({ available: false, targetExists: true, targetType: "product" }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.productInactive>");
  });

  it("reports a deleted category as missing", () => {
    expect(
      unavailableReason(
        item({ available: false, targetExists: false, targetType: "category" }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.targetMissing>");
    expect(
      unavailableReason(
        item({ available: false, targetExists: true, targetType: "category" }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.targetMissing>");
  });

  it("falls back to the generic unavailable copy for unknown/singleton types", () => {
    expect(
      unavailableReason(
        item({ available: false, targetExists: true, targetType: "home" }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.unavailable>");
    expect(
      unavailableReason(
        item({
          available: false,
          targetExists: true,
          targetType: "mystery" as MenuTargetType,
        }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.unavailable>");
  });

  it("defaults to the English catalog", () => {
    expect(unavailableReason(item({ available: true }))).toBeNull();
    expect(
      unavailableReason(
        item({ available: false, targetExists: true, targetType: "page" }),
      ),
    ).toBe("Draft — hidden on the storefront");
  });
});

describe("targetTypeLabel", () => {
  it.each([
    ["home", "adminContent.navigation.typeHome"],
    ["catalog", "adminContent.navigation.typeCatalog"],
    ["page", "adminContent.navigation.typePage"],
    ["product", "adminContent.navigation.typeProduct"],
    ["category", "adminContent.navigation.typeCategory"],
  ] as Array<[MenuTargetType, string]>)("translates %s", (type, key) => {
    expect(targetTypeLabel(type, i18n)).toBe(`<${key}>`);
    expect(targetTypeLabel(type)).toBeTruthy();
  });
});

function choicesDb(listResults: unknown[], count: number) {
  const queries: Array<{ sql: string; binds: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      const q = { sql, binds: [] as unknown[] };
      queries.push(q);
      const stmt = {
        sql,
        binds: q.binds,
        bind(...args: unknown[]) {
          q.binds = args;
          return stmt;
        },
      };
      return stmt;
    },
    async batch(statements: Array<{ sql: string }>) {
      return statements.map((s) =>
        s.sql.includes("COUNT(*)")
          ? { results: [{ c: count }] }
          : { results: listResults },
      );
    },
  } as unknown as D1Database;
  return { db, queries };
}

describe("targetChoices", () => {
  it("returns no options for types without a picker source", async () => {
    const { db, queries } = choicesDb([], 0);
    expect(await targetChoices(db, "home", "")).toEqual({
      options: [],
      remaining: 0,
    });
    expect(await targetChoices(db, "catalog", "")).toEqual({
      options: [],
      remaining: 0,
    });
    expect(queries).toEqual([]);
  });

  it("queries available pages with a trimmed search pattern and reports remaining", async () => {
    const options = [
      { id: 1, public_id: "page_aaaaaaaaaa", name: "About" },
      { id: 2, public_id: "page_bbbbbbbbbb", name: "About us" },
    ];
    const { db, queries } = choicesDb(options, 60);

    const result = await targetChoices(db, "page", "  About  ");

    expect(result).toEqual({ options, remaining: 58 });
    expect(queries).toHaveLength(2);
    expect(queries[0]!.sql).toContain("FROM pages");
    expect(queries[0]!.sql).toContain("published = 1");
    expect(queries[0]!.sql).toContain("LIMIT 50");
    expect(queries[0]!.binds).toEqual(["%About%"]);
    expect(queries[1]!.sql).toContain("COUNT(*)");
    expect(queries[1]!.binds).toEqual(["%About%"]);
  });

  it("omits the LIKE filter for a blank query and uses the product/category tables", async () => {
    const { db, queries } = choicesDb([], 0);
    expect(await targetChoices(db, "product", "   ")).toEqual({
      options: [],
      remaining: 0,
    });
    expect(queries[0]!.sql).toContain("FROM products");
    expect(queries[0]!.sql).toContain("active = 1");
    expect(queries[0]!.sql).not.toContain("LIKE");
    expect(queries[0]!.binds).toEqual([]);

    await targetChoices(db, "category", "hat");
    expect(queries[2]!.sql).toContain("FROM categories");
    expect(queries[2]!.sql).not.toContain("published");
    expect(queries[2]!.binds).toEqual(["%hat%"]);
  });

  it("caps an oversized search term at 60 characters", async () => {
    const { db, queries } = choicesDb([], 0);
    await targetChoices(db, "product", "x".repeat(100));
    expect(queries[0]!.binds).toEqual([`%${"x".repeat(60)}%`]);
  });

  it("never reports a negative remaining count and tolerates empty results", async () => {
    const { db } = choicesDb([], 0);
    expect(await targetChoices(db, "page", "")).toEqual({
      options: [],
      remaining: 0,
    });

    const over = choicesDb([{ id: 1, public_id: null, name: "A" }], 0);
    expect((await targetChoices(over.db, "page", "")).remaining).toBe(0);
  });
});

describe("menuReferencesFor", () => {
  function refsDb(handler: (callIndex: number, binds: unknown[]) => unknown[]) {
    const calls: Array<{ sql: string; binds: unknown[] }> = [];
    const db = {
      prepare(sql: string) {
        const q = { sql, binds: [] as unknown[] };
        calls.push(q);
        return {
          bind(...args: unknown[]) {
            q.binds = args;
            return this;
          },
          async all() {
            return { results: handler(calls.length - 1, q.binds) };
          },
        };
      },
    } as unknown as D1Database;
    return { db, calls };
  }

  it("returns an empty map without querying for no ids", async () => {
    const { db, calls } = refsDb(() => []);
    const result = await menuReferencesFor(db, "page", []);
    expect(result.size).toBe(0);
    expect(calls).toEqual([]);
  });

  it("groups distinct locations per target id", async () => {
    const { db, calls } = refsDb(() => [
      { target_id: 1, location: "header" },
      { target_id: 1, location: "footer" },
      { target_id: 1, location: "header" },
      { target_id: 2, location: "footer" },
    ]);

    const result = await menuReferencesFor(db, "page", [1, 2]);

    expect(result.get(1)).toEqual(["header", "footer"]);
    expect(result.get(2)).toEqual(["footer"]);
    expect(result.has(3)).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.binds).toEqual(["page", 1, 2]);
    expect(calls[0]!.sql).toContain("target_id IN (?, ?)");
  });

  it("chunks ids under D1's 100-parameter ceiling and merges results", async () => {
    const ids = Array.from({ length: 91 }, (_, i) => i + 1);
    const { db, calls } = refsDb((callIndex, binds) => {
      const chunk = binds.slice(1) as number[];
      const last = chunk[chunk.length - 1]!;
      return last === 90
        ? [{ target_id: 1, location: "header" }]
        : [{ target_id: 91, location: "footer" }];
    });

    const result = await menuReferencesFor(db, "product", ids);

    expect(calls).toHaveLength(2);
    expect(calls[0]!.binds).toHaveLength(91); // target_type + 90 ids
    expect(calls[1]!.binds).toEqual(["product", 91]);
    expect(result.get(1)).toEqual(["header"]);
    expect(result.get(91)).toEqual(["footer"]);
  });
});
