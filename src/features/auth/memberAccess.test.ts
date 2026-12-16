import { describe, expect, it } from "vitest";
import {
  categoryRequiresMemberAccess,
  hideMembersOnlyProducts,
  isMemberPublicPath,
  memberAccessEnabled,
  memberAccessMode,
  memberLoginRedirect,
  productRequiresMemberAccess,
  publicProductVisibilitySql,
  readMemberAccessMode,
  readMemberAccessSettings,
} from "./memberAccess";

describe("memberAccessMode", () => {
  it("defaults to off", () => {
    expect(memberAccessMode(undefined)).toBe("off");
    expect(memberAccessMode({ memberAccessMode: "store" } as never)).toBe(
      "store",
    );
  });
});

// A settings read is what decides whether the storefront is gated, so a failed
// read must never look like "no settings" — memberAccessMode reads that as
// 'off' and the gate would fall open.
describe("readMemberAccessSettings", () => {
  it("returns the loaded settings", async () => {
    const settings = { memberAccessMode: "store" } as never;
    await expect(
      readMemberAccessSettings(async () => settings),
    ).resolves.toEqual({
      available: true,
      settings,
    });
  });

  it("reports an unreadable settings table instead of returning undefined", async () => {
    const result = await readMemberAccessSettings(async () => {
      throw new Error("D1_ERROR: no such table: settings");
    });
    expect(result).toEqual({ available: false });
    expect(result).not.toHaveProperty("settings");
  });
});

describe("readMemberAccessMode", () => {
  const dbWith = (value: string | null | Error) =>
    ({
      prepare() {
        return {
          async first() {
            if (value instanceof Error) throw value;
            return value === null ? null : { value };
          },
        };
      },
    }) as never;

  it("reads the mode without loading the full settings document", async () => {
    await expect(readMemberAccessMode(dbWith("store"))).resolves.toBe("store");
    await expect(readMemberAccessMode(dbWith("selective"))).resolves.toBe(
      "selective",
    );
    await expect(readMemberAccessMode(dbWith(null))).resolves.toBe("off");
  });

  it("returns null when even the mode row is unreadable", async () => {
    await expect(
      readMemberAccessMode(dbWith(new Error("no such table: settings"))),
    ).resolves.toBeNull();
  });
});

describe("isMemberPublicPath", () => {
  it("allows login, webhooks, and admin without a session", () => {
    expect(isMemberPublicPath("/login")).toBe(true);
    expect(isMemberPublicPath("/api/webhook/stripe")).toBe(true);
    expect(isMemberPublicPath("/api/paypal/return")).toBe(true);
    expect(isMemberPublicPath("/api/sumup/return")).toBe(true);
    expect(isMemberPublicPath("/admin/products")).toBe(true);
    expect(isMemberPublicPath("/products/tee")).toBe(false);
    expect(isMemberPublicPath("/api/products")).toBe(false);
    // Capability URLs carry their own token; email links must work on a new device.
    expect(isMemberPublicPath("/order/ord_token")).toBe(true);
    expect(isMemberPublicPath("/order/ord_token/download/itm_1")).toBe(true);
    expect(isMemberPublicPath("/pay/otk_token")).toBe(true);
  });
});

describe("publicProductVisibilitySql", () => {
  it("excludes product and category flags", () => {
    expect(publicProductVisibilitySql("p")).toContain("p.members_only = 0");
    expect(publicProductVisibilitySql("p")).toContain("c.members_only = 1");
  });

  it("qualifies columns for a non-default alias", () => {
    const sql = publicProductVisibilitySql("prod");
    expect(sql).toContain("prod.members_only = 0");
    expect(sql).toContain("pc.product_id = prod.id");
  });
});

describe("memberAccessEnabled", () => {
  it("is false for off or missing settings", () => {
    expect(memberAccessEnabled(undefined)).toBe(false);
    expect(memberAccessEnabled(null)).toBe(false);
    expect(memberAccessEnabled({ memberAccessMode: "off" } as never)).toBe(
      false,
    );
  });

  it("is true for store and selective modes", () => {
    expect(memberAccessEnabled({ memberAccessMode: "store" } as never)).toBe(
      true,
    );
    expect(
      memberAccessEnabled({ memberAccessMode: "selective" } as never),
    ).toBe(true);
  });
});

describe("hideMembersOnlyProducts", () => {
  it("hides gated products only in selective mode for anonymous visitors", () => {
    expect(
      hideMembersOnlyProducts(
        { memberAccessMode: "selective" } as never,
        false,
      ),
    ).toBe(true);
    expect(
      hideMembersOnlyProducts(
        { memberAccessMode: "selective" } as never,
        undefined,
      ),
    ).toBe(true);
  });

  it("shows them when authenticated, in store-wide mode, or when off", () => {
    expect(
      hideMembersOnlyProducts({ memberAccessMode: "selective" } as never, true),
    ).toBe(false);
    expect(
      hideMembersOnlyProducts({ memberAccessMode: "store" } as never, false),
    ).toBe(false);
    expect(
      hideMembersOnlyProducts({ memberAccessMode: "off" } as never, false),
    ).toBe(false);
    expect(hideMembersOnlyProducts(null, false)).toBe(false);
  });
});

describe("memberLoginRedirect", () => {
  it("is a bare login path without a next target", () => {
    expect(memberLoginRedirect()).toBe("/login");
    expect(memberLoginRedirect("")).toBe("/login");
  });

  it("encodes an internal path as the next target", () => {
    expect(memberLoginRedirect("/account/orders")).toBe(
      "/login?next=%2Faccount%2Forders",
    );
    expect(memberLoginRedirect("/search?q=a&page=2")).toBe(
      `/login?next=${encodeURIComponent("/search?q=a&page=2")}`,
    );
  });

  it("drops absolute, protocol-relative, and non-root paths", () => {
    expect(memberLoginRedirect("https://evil.example/steal")).toBe("/login");
    expect(memberLoginRedirect("//evil.example/steal")).toBe("/login");
    expect(memberLoginRedirect("dashboard")).toBe("/login");
  });
});

describe("member access lookups", () => {
  const dbWith = (answer: unknown) => {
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
            return answer;
          },
        };
      },
    } as never;
    return { db, queries };
  };

  it("productRequiresMemberAccess returns the query result as a boolean", async () => {
    const yes = dbWith({ gated: 1 });
    await expect(productRequiresMemberAccess(yes.db, 42)).resolves.toBe(true);
    expect(yes.queries[0]!.binds).toEqual([42]);
    expect(yes.queries[0]!.sql).toContain("p.members_only = 1");

    const no = dbWith(null);
    await expect(productRequiresMemberAccess(no.db, 42)).resolves.toBe(false);
    await expect(
      productRequiresMemberAccess(dbWith({ gated: 0 }).db, 42),
    ).resolves.toBe(false);
  });

  it("categoryRequiresMemberAccess maps members_only and missing rows", async () => {
    const yes = dbWith({ members_only: 1 });
    await expect(categoryRequiresMemberAccess(yes.db, 7)).resolves.toBe(true);
    expect(yes.queries[0]!.binds).toEqual([7]);

    await expect(
      categoryRequiresMemberAccess(dbWith({ members_only: 0 }).db, 7),
    ).resolves.toBe(false);
    await expect(
      categoryRequiresMemberAccess(dbWith(null).db, 7),
    ).resolves.toBe(false);
  });
});
