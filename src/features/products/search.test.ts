import { describe, it, expect, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import {
  toFtsQuery,
  editDistance,
  countSearchProducts,
  searchProducts,
  suggestQuery,
} from "./search";

describe("toFtsQuery", () => {
  it("prefix-matches each token", () => {
    expect(toFtsQuery("red mug")).toBe("red* mug*");
  });

  it("strips FTS5 special characters that would cause syntax errors", () => {
    expect(toFtsQuery('"tee-shirt!')).toBe("tee* shirt*");
  });

  it("lowercases", () => {
    expect(toFtsQuery("MUG")).toBe("mug*");
  });

  it("returns null for empty or symbol-only input", () => {
    expect(toFtsQuery("   ")).toBeNull();
    expect(toFtsQuery("!!!")).toBeNull();
  });
});

describe("editDistance", () => {
  it("is 0 for identical strings", () => {
    expect(editDistance("mug", "mug")).toBe(0);
  });

  it("counts single edits (insert/substitute)", () => {
    expect(editDistance("mug", "moug")).toBe(1);
    expect(editDistance("comfy", "comfey")).toBe(1);
  });

  it("matches the classic kitten→sitting example", () => {
    expect(editDistance("kitten", "sitting")).toBe(3);
  });

  it("handles empty strings", () => {
    expect(editDistance("", "abc")).toBe(3);
    expect(editDistance("abc", "")).toBe(3);
  });
});

function fakeDb(
  options: {
    countRow?: { n: number } | null;
    rows?: Array<Record<string, unknown>> | null;
    vocab?: Array<{ name: string; description: string | null }> | null;
  } = {},
) {
  const queries: Array<{ sql: string; binds: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      const q = { sql, binds: [] as unknown[] };
      queries.push(q);
      return {
        bind(...args: unknown[]) {
          q.binds = args;
          return this;
        },
        async first() {
          return options.countRow === undefined ? { n: 0 } : options.countRow;
        },
        async all() {
          if (sql.startsWith("SELECT name, description FROM products")) {
            return { results: options.vocab ?? [] };
          }
          return { results: options.rows ?? [] };
        },
      };
    },
  } as unknown as D1Database;
  return { db, queries };
}

describe("countSearchProducts", () => {
  it("returns 0 without querying for an empty or symbol-only query", async () => {
    const { db, queries } = fakeDb({ countRow: { n: 5 } });
    expect(await countSearchProducts(db, "   ")).toBe(0);
    expect(await countSearchProducts(db, "!!!")).toBe(0);
    expect(queries).toEqual([]);
  });

  it("binds the FTS query and exclusion ids and returns the counted total", async () => {
    const { db, queries } = fakeDb({ countRow: { n: 7 } });
    expect(await countSearchProducts(db, "Red Mug", [1, 2])).toBe(7);
    expect(queries[0]!.binds).toEqual(["red* mug*", 1, 2]);
    expect(queries[0]!.sql).toContain("p.id NOT IN (?,?)");
    expect(queries[0]!.sql).not.toContain("members_only");
  });

  it("adds the public visibility predicate only when publicOnly is true", async () => {
    const { db, queries } = fakeDb({ countRow: { n: 1 } });
    await countSearchProducts(db, "tee", [], true);
    expect(queries[0]!.sql).toContain("p.members_only = 0");
    expect(queries[0]!.sql).not.toContain("NOT IN");
  });

  it("treats a missing count row as 0", async () => {
    const { db } = fakeDb({ countRow: null });
    expect(await countSearchProducts(db, "tee")).toBe(0);
  });
});

describe("searchProducts", () => {
  it("returns empty without querying when the query is blank or the limit is non-positive", async () => {
    const { db, queries } = fakeDb({ rows: [{ id: 1 }] });
    expect(await searchProducts(db, "   ")).toEqual([]);
    expect(await searchProducts(db, "tee", 0)).toEqual([]);
    expect(await searchProducts(db, "tee", -5)).toEqual([]);
    expect(queries).toEqual([]);
  });

  it("maps available_stock onto stock and forwards paging, ids, and publicOnly", async () => {
    const { db, queries } = fakeDb({
      rows: [{ id: 1, stock: 2, available_stock: 9, name: "Tee" }],
    });
    const result = await searchProducts(db, "Tee", 10, 20, [4, 5], true);
    expect(result).toEqual([
      { id: 1, stock: 9, available_stock: 9, name: "Tee" },
    ]);
    expect(queries[0]!.binds).toEqual(["tee*", 4, 5, 10, 20]);
    expect(queries[0]!.sql).toContain("p.id NOT IN (?,?)");
    expect(queries[0]!.sql).toContain("p.members_only = 0");
    expect(queries[0]!.sql).toContain("LIMIT ? OFFSET ?");
  });

  it("uses default limit/offset and treats a null result set as empty", async () => {
    const { db, queries } = fakeDb({ rows: null });
    expect(await searchProducts(db, "tee")).toEqual([]);
    expect(queries[0]!.binds).toEqual(["tee*", 50, 0]);
    expect(queries[0]!.sql).not.toContain("members_only");
  });
});

describe("suggestQuery", () => {
  const vocab = [
    { name: "Leather Jacket", description: "Warm coat for winter" },
    { name: "Blue Mug", description: null },
  ];

  it("returns null without querying when there are no tokens or no vocabulary", async () => {
    const none = fakeDb({ vocab: [] });
    expect(await suggestQuery(none.db, "!!!")).toBeNull();
    expect(none.queries).toEqual([]);

    const emptyVocab = fakeDb({ vocab: [] });
    expect(await suggestQuery(emptyVocab.db, "leathe")).toBeNull();
    expect(emptyVocab.queries[0]!.sql).toBe(
      "SELECT name, description FROM products WHERE active = 1",
    );
  });

  it("corrects each mistyped token using vocabulary from names and descriptions", async () => {
    const { db } = fakeDb({ vocab });
    expect(await suggestQuery(db, "leathe wintr")).toBe("leather winter");
    expect(await suggestQuery(db, "jakcet")).toBe("jacket");
  });

  it("keeps tokens that are already known and returns null when nothing changes", async () => {
    const { db } = fakeDb({ vocab });
    expect(await suggestQuery(db, "leather coat")).toBeNull();
    expect(await suggestQuery(db, "mug blue")).toBeNull();
  });

  it("allows only one edit for short tokens and prunes large length differences", async () => {
    const { db } = fakeDb({ vocab });
    // "mug" is in vocabulary; "muk" is one edit away, "mxx" is two.
    expect(await suggestQuery(db, "muk")).toBe("mug");
    expect(await suggestQuery(db, "mxx")).toBeNull();
    // Length difference > 2 is pruned before distance is computed.
    expect(await suggestQuery(db, "abcdef")).toBeNull();
  });
});
