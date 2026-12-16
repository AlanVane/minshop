import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { signSession } from "./session";
import {
  authenticateMemberCode,
  hashMemberCode,
  memberCodeIsActive,
  memberSessionCodeId,
  memberSessionIsActive,
  signMemberSession,
  verifyMemberCode,
} from "./member";

const SECRET = "test-auth-secret-for-member-sessions";

/** A token in the pre-domain-separation format, signed with the raw secret. */
async function legacyMemberToken(
  codeId: number,
  secret: string,
  now: number,
): Promise<string> {
  const payload = `v1.${codeId}.${Math.floor(now) + 30 * 24 * 60 * 60}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  const hex = [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${payload}.${hex}`;
}

describe("member access codes", () => {
  it("hashes and verifies a code", async () => {
    const encoded = await hashMemberCode("club-access-code-1234");
    expect(encoded.startsWith("pbkdf2-sha256$")).toBe(true);
    await expect(
      verifyMemberCode("club-access-code-1234", encoded),
    ).resolves.toBe(true);
    await expect(verifyMemberCode("wrong-code-here!!", encoded)).resolves.toBe(
      false,
    );
  });

  it("round-trips a signed member session", async () => {
    const token = await signMemberSession(7, SECRET, 1_700_000_000);
    await expect(
      memberSessionCodeId(token, SECRET, 1_700_000_000),
    ).resolves.toBe(7);
    await expect(
      memberSessionCodeId(token, SECRET, 1_700_000_000 + 31 * 24 * 60 * 60),
    ).resolves.toBeNull();
    await expect(
      memberSessionCodeId(token, "other-secret", 1_700_000_000),
    ).resolves.toBeNull();
  });

  it("rejects the pre-domain-separation member token", async () => {
    const now = 1_700_000_000;
    const legacy = await legacyMemberToken(7, SECRET, now);
    await expect(memberSessionCodeId(legacy, SECRET, now)).resolves.toBeNull();
  });

  it("does not accept an admin session token as a member session", async () => {
    const now = 1_700_000_000;
    const admin = await signSession(SECRET, "admin-password-hash", 3600, now);
    await expect(memberSessionCodeId(admin, SECRET, now)).resolves.toBeNull();
  });
});

describe("verifyMemberCode encoding guards", () => {
  it("rejects malformed encodings and short iteration counts", async () => {
    expect(await verifyMemberCode("x", "")).toBe(false);
    expect(await verifyMemberCode("x", "bcrypt$10000$aa$bb")).toBe(false);
    expect(await verifyMemberCode("x", "pbkdf2-sha256$10000$aa$bb")).toBe(
      false,
    ); // only 1 salt byte is fine hash-wise, but wrong expected
    expect(
      await verifyMemberCode(
        "x",
        "pbkdf2-sha256$9999$".padEnd(20, "a") + "$deadbeef",
      ),
    ).toBe(false);
    expect(await verifyMemberCode("x", "pbkdf2-sha256$10000$$deadbeef")).toBe(
      false,
    );
  });
});

describe("DB-backed member checks", () => {
  type CodeRow = {
    id: number;
    code_hash: string;
    enabled: number;
    expires_at: string | null;
    last_used_at: string | null;
  };

  function fakeD1(rows: CodeRow[]) {
    const updates: Array<{ id: number }> = [];
    const db = {
      prepare(sql: string) {
        let binds: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            binds = args;
            return stmt;
          },
          async all() {
            const active = rows.filter((r) => {
              if (r.enabled !== 1) return false;
              return (
                r.expires_at === null || Date.parse(r.expires_at) > Date.now()
              );
            });
            return {
              results: active.map(({ id, code_hash }) => ({ id, code_hash })),
            };
          },
          async first() {
            const id = binds[0] as number;
            if (sql.includes("FROM member_access_codes")) {
              const row = rows.find((r) => r.id === id);
              const active =
                row &&
                row.enabled === 1 &&
                (row.expires_at === null ||
                  Date.parse(row.expires_at) > Date.now());
              return active ? { active: 1 } : null;
            }
            return null;
          },
          async run() {
            if (sql.startsWith("UPDATE member_access_codes SET last_used_at")) {
              updates.push({ id: binds[0] as number });
              const row = rows.find((r) => r.id === binds[0]);
              if (row) row.last_used_at = new Date().toISOString();
            }
            return { meta: { changes: 1 } };
          },
        };
        return stmt;
      },
    };
    return { db: db as unknown as D1Database, updates };
  }

  const future = () => new Date(Date.now() + 3600_000).toISOString();
  const past = () => new Date(Date.now() - 3600_000).toISOString();

  it("authenticateMemberCode skips disabled/expired codes and matches across active ones", async () => {
    const code = "club-access-code-1234";
    const hash = await hashMemberCode(code);
    const { db, updates } = fakeD1([
      {
        id: 1,
        code_hash: hash,
        enabled: 0,
        expires_at: null,
        last_used_at: null,
      },
      {
        id: 2,
        code_hash: hash,
        enabled: 1,
        expires_at: past(),
        last_used_at: null,
      },
      {
        id: 3,
        code_hash: await hashMemberCode("another-code"),
        enabled: 1,
        expires_at: null,
        last_used_at: null,
      },
      {
        id: 4,
        code_hash: hash,
        enabled: 1,
        expires_at: future(),
        last_used_at: null,
      },
    ]);

    expect(await authenticateMemberCode(db, code)).toBe(4);
    expect(updates).toEqual([{ id: 4 }]);
    expect(await authenticateMemberCode(db, "no-match-at-all")).toBeNull();
  });

  it("memberCodeIsActive reflects enabled and expiry state", async () => {
    const { db } = fakeD1([
      {
        id: 1,
        code_hash: "x",
        enabled: 1,
        expires_at: future(),
        last_used_at: null,
      },
      {
        id: 2,
        code_hash: "x",
        enabled: 0,
        expires_at: null,
        last_used_at: null,
      },
      {
        id: 3,
        code_hash: "x",
        enabled: 1,
        expires_at: past(),
        last_used_at: null,
      },
    ]);
    expect(await memberCodeIsActive(db, 1)).toBe(true);
    expect(await memberCodeIsActive(db, 2)).toBe(false);
    expect(await memberCodeIsActive(db, 3)).toBe(false);
    expect(await memberCodeIsActive(db, 999)).toBe(false);
  });

  it("memberSessionIsActive requires both a valid signature and an active DB row", async () => {
    const now = 1_700_000_000;
    const { db } = fakeD1([
      {
        id: 7,
        code_hash: "x",
        enabled: 1,
        expires_at: null,
        last_used_at: null,
      },
      {
        id: 8,
        code_hash: "x",
        enabled: 0,
        expires_at: null,
        last_used_at: null,
      },
    ]);
    const active = await signMemberSession(7, SECRET, now);
    const disabled = await signMemberSession(8, SECRET, now);

    expect(await memberSessionIsActive(db, active, SECRET, now)).toBe(true);
    expect(await memberSessionIsActive(db, disabled, SECRET, now)).toBe(false);
    expect(await memberSessionIsActive(db, active, "wrong-secret", now)).toBe(
      false,
    );
    expect(await memberSessionIsActive(db, undefined, SECRET, now)).toBe(false);
  });
});
