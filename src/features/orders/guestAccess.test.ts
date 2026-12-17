import { describe, it, expect, vi } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  claimOrderIdentity,
  deleteGuestAccessIfUnsettled,
  getGuestAccess,
  guestOrderUrl,
  reissueGuestAccess,
  resolveAccessToken,
  sweepAbandonedGuestAccess,
} from "./guestAccess";

describe("guestOrderUrl", () => {
  it("returns null when orderPublicId is null", async () => {
    const db = {} as any;
    const result = await guestOrderUrl(db, null, "https://example.com");
    expect(result).toBeNull();
  });

  it("returns the legacy URL for a non-ord_ public id", async () => {
    const db = {} as any;
    const result = await guestOrderUrl(
      db,
      "legacy_id_123",
      "https://example.com",
    );
    expect(result).toBe("https://example.com/order/legacy_id_123");
  });

  it("returns the access-token URL when a registry row exists", async () => {
    const db = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue({
            order_public_id: "ord_abc123",
            access_token: "otk_xK3mQ9vRt2LwZa8pYc4dNQ",
            generation: 1,
            created_at: "2026-12-16 12:00:00",
            rotated_at: null,
            hidden_at: null,
          }),
        }),
      }),
    } as any;
    const result = await guestOrderUrl(db, "ord_abc123", "https://example.com");
    expect(result).toBe("https://example.com/order/otk_xK3mQ9vRt2LwZa8pYc4dNQ");
  });

  it("returns null when a registry row does not exist", async () => {
    const db = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue(null),
        }),
      }),
    } as any;
    const result = await guestOrderUrl(db, "ord_abc123", "https://example.com");
    expect(result).toBeNull();
  });
});

describe("resolveAccessToken", () => {
  it("returns null for an invalid token shape", async () => {
    const db = {} as any;
    const result = await resolveAccessToken(db, "invalid");
    expect(result).toBeNull();
  });

  it("returns null for a non-string value", async () => {
    const db = {} as any;
    const result = await resolveAccessToken(db, 12345);
    expect(result).toBeNull();
  });

  it("returns the registry row for a valid token", async () => {
    const token = "otk_xK3mQ9vRt2LwZa8pYc4dNQ";
    const db = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue({
            order_public_id: "ord_abc123",
            access_token: token,
            generation: 1,
            created_at: "2026-12-16 12:00:00",
            rotated_at: null,
            hidden_at: null,
          }),
        }),
      }),
    } as any;
    const result = await resolveAccessToken(db, token);
    expect(result).toMatchObject({
      order_public_id: "ord_abc123",
      access_token: token,
    });
  });
});

describe("claimOrderIdentity", () => {
  function claimDb(
    failures: number,
    error = () =>
      new Error("UNIQUE constraint failed: order_guest_access.order_public_id"),
  ) {
    let calls = 0;
    const rows: unknown[][] = [];
    const db = {
      prepare: vi.fn(() => ({
        bind: (...args: unknown[]) => ({
          async run() {
            calls += 1;
            if (calls <= failures) throw error();
            rows.push(args);
          },
        }),
      })),
    } as any;
    return { db, rows, calls: () => calls };
  }

  it("claims an ord_ public id and otk_ token in the registry", async () => {
    const { db, rows, calls } = claimDb(0);
    const identity = await claimOrderIdentity(db);
    expect(identity.publicId).toMatch(/^ord_[0-9abcdefghjkmnpqrstvwxyz]{10}$/);
    expect(identity.accessToken).toMatch(/^otk_[A-Za-z0-9_-]+$/);
    expect(rows).toEqual([[identity.publicId, identity.accessToken]]);
    expect(calls()).toBe(1);
  });

  it("regenerates both ids on a unique conflict", async () => {
    const { db, rows, calls } = claimDb(1);
    const identity = await claimOrderIdentity(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual([identity.publicId, identity.accessToken]);
    expect(calls()).toBe(2);
  });

  it("rethrows non-collision errors immediately", async () => {
    const { db, calls } = claimDb(5, () => new Error("D1 unavailable"));
    await expect(claimOrderIdentity(db)).rejects.toThrow("D1 unavailable");
    expect(calls()).toBe(1);
  });

  it("throws after exhausting collision retries", async () => {
    const { db, calls } = claimDb(99);
    await expect(claimOrderIdentity(db)).rejects.toThrow(/retry exhausted/);
    expect(calls()).toBe(3);
  });
});

describe("reissueGuestAccess", () => {
  function reissueDb(config: {
    lookups: Array<{ generation: number; order_id: number } | null>;
    batches: Array<Array<{ meta: { changes: number } }> | Error>;
  }) {
    const lookups = [...config.lookups];
    const batches = [...config.batches];
    const batchCalls: unknown[][][] = [];
    const db = {
      prepare: vi.fn((sql: string) => {
        let binds: unknown[] = [];
        const stmt = {
          sql,
          binds,
          bind(...args: unknown[]) {
            binds = args;
            stmt.binds = args;
            return stmt;
          },
          async first() {
            return lookups.shift() ?? null;
          },
        };
        return stmt;
      }),
      batch: vi.fn(
        async (statements: Array<{ sql: string; binds: unknown[] }>) => {
          batchCalls.push(statements.map((s) => s.binds));
          const next = batches.shift();
          if (next instanceof Error) throw next;
          return next ?? [];
        },
      ),
    } as any;
    return { db, batchCalls };
  }

  it("returns null when the order is unknown or unsettled", async () => {
    const { db, batchCalls } = reissueDb({ lookups: [null], batches: [] });
    await expect(reissueGuestAccess(db, "ord_missing")).resolves.toBeNull();
    expect(batchCalls).toEqual([]);
  });

  it("rotates the token, bumps generation, and queues the reissue notification in one batch", async () => {
    const { db, batchCalls } = reissueDb({
      lookups: [{ generation: 1, order_id: 7 }],
      batches: [[{ meta: { changes: 1 } }, { meta: { changes: 1 } }]],
    });

    expect(await reissueGuestAccess(db, "ord_abc")).toEqual({ generation: 2 });
    expect(batchCalls).toHaveLength(1);
    const [updateBinds, insertBinds] = batchCalls[0]!;
    expect(updateBinds).toHaveLength(4);
    expect(updateBinds![1]).toBe(2); // new generation
    expect(updateBinds![2]).toBe("ord_abc");
    expect(updateBinds![3]).toBe(1); // optimistic guard on old generation
    expect(String(updateBinds![0])).toMatch(/^otk_/);
    expect(insertBinds).toEqual([7, "guest-link-reissue:2", "ord_abc", 2]);
  });

  it("retries a lost optimistic race by re-reading the row", async () => {
    const { db, batchCalls } = reissueDb({
      lookups: [
        { generation: 1, order_id: 7 },
        { generation: 2, order_id: 7 },
      ],
      batches: [
        [{ meta: { changes: 0 } }, { meta: { changes: 1 } }],
        [{ meta: { changes: 1 } }, { meta: { changes: 1 } }],
      ],
    });

    expect(await reissueGuestAccess(db, "ord_abc")).toEqual({ generation: 3 });
    expect(batchCalls).toHaveLength(2);
    expect(batchCalls[1]![0]![3]).toBe(2); // second attempt guards generation 2
  });

  it("throws after three lost races or non-conflict errors propagate", async () => {
    const exhausted = reissueDb({
      lookups: [
        { generation: 1, order_id: 7 },
        { generation: 1, order_id: 7 },
        { generation: 1, order_id: 7 },
      ],
      batches: [
        [{ meta: { changes: 0 } }, { meta: { changes: 1 } }],
        [{ meta: { changes: 0 } }, { meta: { changes: 1 } }],
        [{ meta: { changes: 0 } }, { meta: { changes: 1 } }],
      ],
    });
    await expect(reissueGuestAccess(exhausted.db, "ord_abc")).rejects.toThrow(
      /retry exhausted/,
    );

    const failing = reissueDb({
      lookups: [{ generation: 1, order_id: 7 }],
      batches: [new Error("D1_ERROR")],
    });
    await expect(reissueGuestAccess(failing.db, "ord_abc")).rejects.toThrow(
      "D1_ERROR",
    );
  });
});

describe("deleteGuestAccessIfUnsettled", () => {
  function deleteDb(changes: number) {
    const queries: Array<{ sql: string; binds: unknown[] }> = [];
    const db = {
      prepare: vi.fn((sql: string) => {
        const q = { sql, binds: [] as unknown[] };
        queries.push(q);
        return {
          bind: vi.fn((...args: unknown[]) => {
            q.binds = args;
            return {
              async run() {
                return { meta: { changes } };
              },
            };
          }),
        };
      }),
    } as any;
    return { db, queries };
  }

  it("reports true only when the guarded delete removed the row", async () => {
    const removed = deleteDb(1);
    await expect(
      deleteGuestAccessIfUnsettled(removed.db, "ord_abc"),
    ).resolves.toBe(true);
    const q = removed.queries[0]!;
    expect(q.binds).toEqual(["ord_abc"]);
    expect(q.sql).toContain(
      "NOT EXISTS (SELECT 1 FROM orders WHERE public_id = ?1)",
    );

    const kept = deleteDb(0);
    await expect(
      deleteGuestAccessIfUnsettled(kept.db, "ord_abc"),
    ).resolves.toBe(false);
  });
});

describe("guest access storage sweep (fake D1)", () => {
  function sweepDb() {
    return createFakeD1({
      seed: `
        INSERT INTO order_guest_access (order_public_id, access_token, created_at, hidden_at)
          VALUES
            ('ord_expired_recent', 'otk_1', datetime('now', '-10 days'), NULL),
            ('ord_expired_too_recent', 'otk_2', datetime('now', '-10 days'), NULL),
            ('ord_old_orphan', 'otk_3', datetime('now', '-8 days'), NULL),
            ('ord_old_reservation', 'otk_4', datetime('now', '-8 days'), NULL),
            ('ord_new_orphan', 'otk_5', datetime('now', '-2 days'), NULL),
            ('ord_old_pending_payment', 'otk_6', datetime('now', '-8 days'), NULL),
            ('ord_settled', 'otk_7', datetime('now', '-10 days'), NULL),
            ('ord_already_hidden', 'otk_8', datetime('now', '-1 days'), '2026-01-01 00:00:00');
        INSERT INTO checkout_reservations (public_id, items, payment_method, status, expires_at, terminal_at)
          VALUES
            ('ord_expired_recent', '[]', 'demo', 'expired', '2026-01-01 00:00:00', datetime('now', '-4 days')),
            ('ord_expired_too_recent', '[]', 'demo', 'expired', '2026-01-01 00:00:00', datetime('now', '-2 days')),
            ('ord_old_reservation', '[]', 'demo', 'active', '2026-12-20 00:00:00', NULL),
            ('ord_settled', '[]', 'demo', 'expired', '2026-01-01 00:00:00', datetime('now', '-4 days'));
        INSERT INTO orders (id, public_id, amount_total_cents) VALUES (1, 'ord_settled', 1000);
        INSERT INTO pending_payments (public_id, payment_hash, backend, amount_total_cents, currency)
          VALUES ('ord_old_pending_payment', 'hash_6', 'phoenixd', 1000, 'GBP');
      `,
    });
  }

  it("hides stale expired-reservation rows, deletes old orphans, and spares settled/live rows", async () => {
    const fake = sweepDb();
    const swept = await sweepAbandonedGuestAccess(fake.db);
    expect(swept).toBe(2); // hid ord_expired_recent; deleted ord_old_orphan

    const remaining = await fake.db
      .prepare(
        "SELECT order_public_id, hidden_at FROM order_guest_access ORDER BY order_public_id",
      )
      .all<{ order_public_id: string; hidden_at: string | null }>();
    const ids = remaining.results.map((r) => r.order_public_id);
    expect(ids).toEqual([
      "ord_already_hidden",
      "ord_expired_recent",
      "ord_expired_too_recent",
      "ord_new_orphan",
      "ord_old_pending_payment",
      "ord_old_reservation",
      "ord_settled",
    ]);
    const byId = new Map(
      remaining.results.map((r) => [r.order_public_id, r.hidden_at]),
    );
    expect(byId.get("ord_expired_recent")).toBeTruthy();
    expect(byId.get("ord_already_hidden")).toBe("2026-01-01 00:00:00"); // preserved
    expect(byId.get("ord_expired_too_recent")).toBeNull();
    expect(byId.get("ord_settled")).toBeNull(); // settled order protects it
    expect(byId.get("ord_old_reservation")).toBeNull();
    expect(byId.get("ord_old_pending_payment")).toBeNull();
    fake.close();
  });

  it("respects the per-pass limit and returns 0 on an empty sweep", async () => {
    const fake = sweepDb();
    const first = await sweepAbandonedGuestAccess(fake.db, 1);
    expect(first).toBe(2);
    fake.close();

    const empty = createFakeD1();
    await expect(sweepAbandonedGuestAccess(empty.db)).resolves.toBe(0);
    empty.close();
  });

  it("getGuestAccess finds registry rows by order public id", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO order_guest_access (order_public_id, access_token, generation)
          VALUES ('ord_abc', 'otk_token', 3);
      `,
    });
    expect(await getGuestAccess(fake.db, "ord_abc")).toMatchObject({
      order_public_id: "ord_abc",
      access_token: "otk_token",
      generation: 3,
    });
    expect(await getGuestAccess(fake.db, "ord_missing")).toBeNull();
    fake.close();
  });
});

describe("guest access fallback branches", () => {
  it("retries a reissue when batch results carry no meta and exhausts", async () => {
    const stmt = (sql: string) => {
      const shape = {
        sql,
        bind: () => shape,
        async first() {
          return { generation: 1, order_id: 7 };
        },
        async run() {
          return {};
        },
        async all() {
          return {};
        },
      };
      return shape;
    };
    const db = {
      prepare: stmt,
      batch: async () => [],
    } as unknown as D1Database;
    await expect(reissueGuestAccess(db, "ord_aaaaaaaaaa")).rejects.toThrow(
      /retry exhausted/,
    );
  });

  it("retries a reissue after a public-id conflict in the batch", async () => {
    const stmt = {
      bind: () => stmt,
      async first() {
        return { generation: 1, order_id: 7 };
      },
    };
    let batches = 0;
    const db = {
      prepare: () => stmt,
      batch: async () => {
        batches += 1;
        if (batches === 1) {
          throw new Error(
            "UNIQUE constraint failed: order_guest_access.access_token",
          );
        }
        return [{ meta: { changes: 1 } }];
      },
    } as unknown as D1Database;
    await expect(reissueGuestAccess(db, "ord_aaaaaaaaaa")).resolves.toEqual({
      generation: 2,
    });
    expect(batches).toBe(2);
  });

  it("rethrows non-conflict batch failures during a reissue", async () => {
    const stmt = {
      bind: () => stmt,
      async first() {
        return { generation: 1, order_id: 7 };
      },
    };
    const db = {
      prepare: () => stmt,
      batch: async () => {
        throw new Error("batch exploded");
      },
    } as unknown as D1Database;
    await expect(reissueGuestAccess(db, "ord_aaaaaaaaaa")).rejects.toThrow(
      "batch exploded",
    );
  });

  it("returns zero when sweep writes report no meta changes", async () => {
    const stmt = {
      bind: () => stmt,
      async run() {
        return { meta: {} };
      },
    };
    const db = { prepare: () => stmt } as unknown as D1Database;
    await expect(sweepAbandonedGuestAccess(db)).resolves.toBe(0);
  });
});
