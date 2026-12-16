import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import {
  setAdminPassword,
  hasAdminRecoveryCode,
  createAdminRecoveryCode,
  recoverAdminPassword,
  changeAdminPassword,
  adminPasswordHash,
  adminCredential,
} from "./admin.ts";

const HASH_KEY = "admin_password_hash";
const RECOVERY_KEY = "admin_recovery_code_hash";

/**
 * In-memory D1 for the admin auth module. Understands the exact statements
 * admin.ts issues — including the conditional guards that prevent a recovery
 * code from being written or redeemed across a concurrent password rotation.
 */
function fakeD1() {
  const rows = new Map<string, string>();

  const prepare = (sql: string) => {
    let binds: string[] = [];
    const stmt = {
      bind(...args: unknown[]) {
        binds = args as string[];
        return stmt;
      },
      async run() {
        let changed = 0;

        if (sql.includes("ON CONFLICT(key) DO UPDATE")) {
          if (sql.includes("WHERE EXISTS")) {
            // createAdminRecoveryCode: guarded upsert. Binds:
            // key, value, guard key, guard value.
            const [key, value, guardKey, guardValue] = binds;
            if (rows.get(guardKey!) === guardValue) {
              rows.set(key!, value!);
              changed = 1;
            }
          } else {
            // setAdminPassword upsert. Binds: key, value.
            const [key, value] = binds;
            rows.set(key!, value!);
            changed = 1;
          }
        } else if (sql.startsWith("DELETE FROM settings WHERE key = ?\n")) {
          // replaceAdminPassword guard delete. Binds: key, hash key, new hash.
          const [key, guardKey, guardValue] = binds;
          if (rows.get(guardKey!) === guardValue) {
            if (rows.delete(key!)) changed = 1;
          }
        } else if (sql.startsWith("DELETE FROM settings")) {
          // setAdminPassword clear. Binds: key.
          if (rows.delete(binds[0]!)) changed = 1;
        } else if (sql.startsWith("UPDATE settings")) {
          // replaceAdminPassword guarded update. Binds:
          // new hash, key, expected hash, code hash, code key, code hash.
          const [value, key, expected, codeHash, codeKey, codeGuard] = binds;
          const codeOk = codeHash == null || rows.get(codeKey!) === codeGuard;
          if (rows.get(key!) === expected && codeOk) {
            rows.set(key!, value!);
            changed = 1;
          }
        }

        return { meta: { changes: changed } };
      },
      async first<T>() {
        if (
          sql.includes("SELECT 1 FROM settings WHERE key = ? AND value = ?")
        ) {
          const [key, expected] = binds;
          return (rows.get(key!) === expected ? { 1: 1 } : null) as T | null;
        }
        if (sql.includes("SELECT value FROM settings WHERE key = ?")) {
          const value = rows.get(binds[0]!);
          return (value === undefined ? null : { value }) as T | null;
        }
        return null as T | null;
      },
    };
    return stmt;
  };

  const db = {
    prepare,
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of statements) out.push(await s.run());
      return out;
    },
  };
  return db as unknown as D1Database;
}

describe("setAdminPassword / adminPasswordHash", () => {
  it("stores a hash", async () => {
    const db = fakeD1();
    await setAdminPassword(db, "s3cret");
    expect(await adminPasswordHash(db)).toBeTruthy();
  });

  it("clears hash and recovery code when given an empty password", async () => {
    const db = fakeD1();
    await setAdminPassword(db, "s3cret");
    const hash = await adminPasswordHash(db);
    await createAdminRecoveryCode(db, hash!);
    expect(await hasAdminRecoveryCode(db)).toBe(true);

    await setAdminPassword(db, "");
    expect(await adminPasswordHash(db)).toBeNull();
    expect(await hasAdminRecoveryCode(db)).toBe(false);
  });
});

describe("createAdminRecoveryCode", () => {
  it("stores a digest and returns the code in 6-character groups", async () => {
    const db = fakeD1();
    await setAdminPassword(db, "s3cret");
    const hash = (await adminPasswordHash(db))!;
    const code = await createAdminRecoveryCode(db, hash);
    // 24 random bytes = 48 hex chars = 8 groups of 6.
    expect(code).toMatch(/^[a-f0-9]{6}(-[a-f0-9]{6}){7}$/);
    expect(await hasAdminRecoveryCode(db)).toBe(true);
  });

  it("returns null when the credential rotated under the request", async () => {
    const db = fakeD1();
    await setAdminPassword(db, "s3cret");
    const code = await createAdminRecoveryCode(db, "stale-hash");
    expect(code).toBeNull();
    expect(await hasAdminRecoveryCode(db)).toBe(false);
  });

  it("returns null for an empty current hash", async () => {
    expect(await createAdminRecoveryCode(fakeD1(), "")).toBeNull();
  });
});

describe("recoverAdminPassword", () => {
  it("rejects malformed, oversized, and wrong codes", async () => {
    const db = fakeD1();
    await setAdminPassword(db, "old");
    const before = await adminPasswordHash(db);
    expect(await recoverAdminPassword(db, "zzz", "new")).toBe(false);
    expect(await recoverAdminPassword(db, "a".repeat(101), "new")).toBe(false);
    expect(await recoverAdminPassword(db, "f".repeat(48), "new")).toBe(false);
    expect(await adminPasswordHash(db)).toBe(before);
  });

  it("normalizes case and separators, swaps the password, and deletes the code", async () => {
    const db = fakeD1();
    await setAdminPassword(db, "old");
    const hash = (await adminPasswordHash(db))!;
    const code = (await createAdminRecoveryCode(db, hash))!;

    const normalized = code.toUpperCase().replace(/-/g, "  ");
    expect(await recoverAdminPassword(db, normalized, "new")).toBe(true);

    const newHash = await adminPasswordHash(db);
    expect(newHash).not.toBe(hash);
    expect(await hasAdminRecoveryCode(db)).toBe(false);

    const cred = await adminCredential(db);
    expect(await cred.verify("new")).toBe(true);
    expect(await cred.verify("old")).toBe(false);
  });

  it("rejects a code when no password is set", async () => {
    const db = fakeD1();
    expect(await recoverAdminPassword(db, "a".repeat(48), "new")).toBe(false);
  });
});

describe("changeAdminPassword", () => {
  it("rejects when the current hash does not match", async () => {
    const db = fakeD1();
    await setAdminPassword(db, "s3cret");
    const before = await adminPasswordHash(db);
    expect(await changeAdminPassword(db, "wrong", "new")).toBe(false);
    expect(await adminPasswordHash(db)).toBe(before);
  });

  it("rejects an empty current hash", async () => {
    expect(await changeAdminPassword(fakeD1(), "", "new")).toBe(false);
  });

  it("swaps the password and clears a recovery code when the hash matches", async () => {
    const db = fakeD1();
    await setAdminPassword(db, "s3cret");
    const before = (await adminPasswordHash(db))!;
    await createAdminRecoveryCode(db, before);

    expect(await changeAdminPassword(db, before, "rotated")).toBe(true);
    expect(await adminPasswordHash(db)).not.toBe(before);
    expect(await hasAdminRecoveryCode(db)).toBe(false);
  });
});

describe("adminCredential", () => {
  it("is disabled with an empty tag source when no password is set", async () => {
    const cred = await adminCredential(fakeD1());
    expect(cred.enabled).toBe(false);
    expect(cred.tagSource).toBe("");
    expect(await cred.verify("anything")).toBe(false);
  });

  it("verifies the typed password and tags the session by hash", async () => {
    const db = fakeD1();
    await setAdminPassword(db, "s3cret");
    const cred = await adminCredential(db);
    expect(cred.enabled).toBe(true);
    expect(cred.tagSource).toBe(await adminPasswordHash(db));
    expect(await cred.verify("s3cret")).toBe(true);
    expect(await cred.verify("wrong")).toBe(false);
  });
});
