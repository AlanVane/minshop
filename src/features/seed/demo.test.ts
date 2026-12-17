import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { catalogIsEmpty, seedDemoCatalog } from "./demo";

interface FakeStatement {
  sql: string;
  value?: string;
  bind(value: string): FakeStatement;
}

function fakeDb(onBatch: (statements: FakeStatement[]) => Promise<unknown>) {
  const batches: FakeStatement[][] = [];
  const db = {
    prepare(sql: string): FakeStatement {
      const statement: FakeStatement = {
        sql,
        bind(value: string) {
          statement.value = value;
          return statement;
        },
      };
      return statement;
    },
    async batch(statements: FakeStatement[]) {
      batches.push(statements);
      return onBatch(statements);
    },
  } as unknown as D1Database;
  return { db, batches };
}

describe("catalogIsEmpty", () => {
  const dbReturning = (row: { n: number } | null) =>
    ({
      prepare() {
        return {
          async first() {
            return row;
          },
        };
      },
    }) as unknown as D1Database;

  it("is true when the product count is zero or the row is missing", async () => {
    await expect(catalogIsEmpty(dbReturning({ n: 0 }))).resolves.toBe(true);
    await expect(catalogIsEmpty(dbReturning(null))).resolves.toBe(true);
  });

  it("is false as soon as a product exists", async () => {
    await expect(catalogIsEmpty(dbReturning({ n: 1 }))).resolves.toBe(false);
  });
});

describe("seedDemoCatalog", () => {
  it("stamps the store currency in the same batch as the seed inserts", async () => {
    const { db, batches } = fakeDb(async () => []);
    await seedDemoCatalog(db, "gbp");
    expect(batches).toHaveLength(1);
    const statements = batches[0]!;
    expect(statements.length).toBeGreaterThan(1);
    const stamp = statements.at(-1)!;
    expect(stamp.sql).toBe(
      "UPDATE products SET currency = ? WHERE currency = 'usd'",
    );
    expect(stamp.value).toBe("gbp");
  });

  it("propagates a batch failure instead of writing currency separately", async () => {
    const { db, batches } = fakeDb(async () => {
      throw new Error("seed failed");
    });
    await expect(seedDemoCatalog(db, "gbp")).rejects.toThrow("seed failed");
    expect(batches).toHaveLength(1);
  });
});
