import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { emptyUsage, isUnused, mediaUsage, mediaUsageForIds } from "./usage";

function fakeDb(state: {
  products?: unknown[];
  pages?: unknown[];
  logoKey?: string | null;
  logoMediaId?: number | null;
}) {
  const queries: Array<{ sql: string; binds: unknown[] }> = [];
  const batchCalls: Array<Array<{ sql: string; binds: unknown[] }>> = [];
  const db = {
    prepare(sql: string) {
      const q = { sql, binds: [] as unknown[] };
      queries.push(q);
      const stmt = {
        sql,
        get binds() {
          return q.binds;
        },
        bind(...args: unknown[]) {
          q.binds = args;
          return stmt;
        },
        async first() {
          if (sql.includes("SELECT id FROM media WHERE image_key = ?")) {
            return state.logoMediaId == null ? null : { id: state.logoMediaId };
          }
          return null;
        },
      };
      return stmt;
    },
    async batch(statements: Array<{ sql: string; binds: unknown[] }>) {
      batchCalls.push(statements.map((s) => ({ sql: s.sql, binds: s.binds })));
      return [
        { results: state.products ?? [] },
        { results: state.pages ?? [] },
        { results: state.logoKey ? [{ value: state.logoKey }] : [] },
      ];
    },
  } as unknown as D1Database;
  return { db, queries, batchCalls };
}

describe("emptyUsage / isUnused", () => {
  it("is unused only when products, pages, and logo are all absent", () => {
    expect(emptyUsage()).toEqual({ products: [], pages: [], logo: false });
    expect(isUnused(emptyUsage())).toBe(true);
    expect(
      isUnused({
        products: [{ id: 1, public_id: null, name: "Tee" }],
        pages: [],
        logo: false,
      }),
    ).toBe(false);
    expect(
      isUnused({
        products: [],
        pages: [{ id: 2, public_id: null, title: "About" }],
        logo: false,
      }),
    ).toBe(false);
    expect(isUnused({ products: [], pages: [], logo: true })).toBe(false);
  });
});

describe("mediaUsageForIds", () => {
  it("returns an empty map without querying when no ids are given", async () => {
    const { db, queries } = fakeDb({});
    expect((await mediaUsageForIds(db, [])).size).toBe(0);
    expect(queries).toEqual([]);
  });

  it("maps product, page, and logo usage per media id in one batch", async () => {
    const { db, queries, batchCalls } = fakeDb({
      products: [
        {
          media_id: 1,
          product_id: 10,
          product_public_id: "prod_aaaaaaaaaa",
          product_name: "Tee",
        },
      ],
      pages: [
        {
          media_id: 1,
          page_id: 20,
          page_public_id: "page_aaaaaaaaaa",
          page_title: "About",
        },
      ],
      logoKey: "media/logo.png",
      logoMediaId: 2,
    });

    const usage = await mediaUsageForIds(db, [1, 2, 3]);

    expect(usage.get(1)).toEqual({
      products: [{ id: 10, public_id: "prod_aaaaaaaaaa", name: "Tee" }],
      pages: [{ id: 20, public_id: "page_aaaaaaaaaa", title: "About" }],
      logo: false,
    });
    expect(usage.get(2)).toEqual({ products: [], pages: [], logo: true });
    expect(usage.get(3)).toEqual(emptyUsage());

    // Both usage joins bound the id list; logo lookup used the key.
    expect(batchCalls).toHaveLength(1);
    expect(batchCalls[0]!.map((s) => s.binds)).toEqual([
      [1, 2, 3],
      [1, 2, 3],
      [],
    ]);
    expect(queries[0]!.sql).toContain("FROM media m");
    expect(queries[3]!.sql).toContain("WHERE image_key = ?");
    expect(queries[3]!.binds).toEqual(["media/logo.png"]);
  });

  it("ignores a logo key whose media row no longer exists", async () => {
    const { db } = fakeDb({ logoKey: "media/gone.png", logoMediaId: null });
    const usage = await mediaUsageForIds(db, [1]);
    expect(usage.get(1)!.logo).toBe(false);
  });

  it("does not query the logo media row when no logo is set", async () => {
    const { db, queries } = fakeDb({ logoKey: null });
    await mediaUsageForIds(db, [1]);
    expect(queries.map((q) => q.sql)).toHaveLength(3); // batch only, no logo lookup
  });

  it("treats missing batch results as empty usage", async () => {
    const stmt = {
      bind() {
        return stmt;
      },
    };
    const db = {
      prepare() {
        return stmt;
      },
      async batch() {
        return [{}, {}, {}];
      },
    } as unknown as D1Database;
    const usage = await mediaUsageForIds(db, [1]);
    expect(usage.get(1)).toEqual({ products: [], pages: [], logo: false });
  });

  it("mediaUsage delegates to the single-id lookup", async () => {
    const { db } = fakeDb({
      products: [
        {
          media_id: 5,
          product_id: 55,
          product_public_id: null,
          product_name: "Cap",
        },
      ],
    });
    expect(await mediaUsage(db, 5)).toEqual({
      products: [{ id: 55, public_id: null, name: "Cap" }],
      pages: [],
      logo: false,
    });
    expect(isUnused(await mediaUsage(db, 99))).toBe(true);
  });
});
