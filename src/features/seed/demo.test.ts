import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { seedDemoCatalog } from "./demo";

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
