import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  countCustomers,
  getCustomerOrders,
  getCustomerSummary,
  listCustomers,
} from "./db";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO orders (id, email, amount_total_cents, provider_refunded_cents, external_refunded_cents, created_at)
        VALUES
          (1, 'alice@example.com', 5000, 0, 0, '2026-01-01 10:00:00'),
          (2, 'alice@example.com', 3000, 0, 500, '2026-01-03 10:00:00'),
          (3, 'bob@example.com', 2000, 500, 0, '2026-01-02 10:00:00'),
          (4, NULL, 1000, 0, 0, '2026-01-04 10:00:00'),
          (5, '', 1000, 0, 0, '2026-01-05 10:00:00');
    `,
  });
}

describe("customers/db", () => {
  it("listCustomers groups by email, computes lifetime value, and sorts by default", async () => {
    const fake = seeded();
    const customers = await listCustomers(fake.db);
    expect(customers).toEqual([
      {
        email: "alice@example.com",
        orders: 2,
        lifetime_cents: 7500, // 5000 + (3000 - 500)
        last_order: "2026-01-03 10:00:00",
      },
      {
        email: "bob@example.com",
        orders: 1,
        lifetime_cents: 1500, // 2000 - 500
        last_order: "2026-01-02 10:00:00",
      },
    ]);
    fake.close();
  });

  it("listCustomers applies limit, offset, and a whitelisted order column", async () => {
    const fake = seeded();
    expect(
      (await listCustomers(fake.db, "lifetime_cents DESC", 1, 1)).map(
        (c) => c.email,
      ),
    ).toEqual(["bob@example.com"]);
    expect(
      (await listCustomers(fake.db, "email ASC", 10, 0)).map((c) => c.email),
    ).toEqual(["alice@example.com", "bob@example.com"]);
    fake.close();
  });

  it("countCustomers counts distinct non-empty emails", async () => {
    const fake = seeded();
    await expect(countCustomers(fake.db)).resolves.toBe(2);
    fake.close();
  });

  it("getCustomerSummary normalizes the email and returns null for unknown", async () => {
    const fake = seeded();
    const summary = await getCustomerSummary(fake.db, "  Alice@Example.com ");
    expect(summary).toEqual({
      email: "alice@example.com",
      orders: 2,
      lifetime_cents: 7500,
      last_order: "2026-01-03 10:00:00",
    });
    expect(await getCustomerSummary(fake.db, "nobody@example.com")).toBeNull();
    fake.close();
  });

  it("getCustomerOrders normalizes email and returns newest first with paging", async () => {
    const fake = seeded();
    const orders = await getCustomerOrders(fake.db, " ALICE@example.com ");
    expect(orders.map((o) => o.id)).toEqual([2, 1]);

    expect(
      (await getCustomerOrders(fake.db, "alice@example.com", 1, 1)).map(
        (o) => o.id,
      ),
    ).toEqual([1]);
    expect(await getCustomerOrders(fake.db, "unknown@example.com")).toEqual([]);
    fake.close();
  });

  it("treats a blank email as an empty string instead of querying null", async () => {
    const fake = createFakeD1();
    expect(await getCustomerSummary(fake.db, "   ")).toBeNull();
    expect(await getCustomerOrders(fake.db, "   ")).toEqual([]);
    fake.close();
  });

  it("returns safe defaults when D1 omits row or results", async () => {
    const stmt = {
      bind() {
        return stmt;
      },
      async all() {
        return {};
      },
      async first() {
        return null;
      },
    };
    const db = {
      prepare() {
        return stmt;
      },
    } as unknown as D1Database;
    expect(await listCustomers(db)).toEqual([]);
    expect(await countCustomers(db)).toBe(0);
    expect(await getCustomerOrders(db, "buyer@example.com")).toEqual([]);
  });
});
