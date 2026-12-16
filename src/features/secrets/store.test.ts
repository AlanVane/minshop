import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import type { D1Database } from "@cloudflare/workers-types";

const map = vi.hoisted(() => new Map<string, string>());
vi.mock("../settings/db", () => ({
  getSetting: vi.fn(async (_db: unknown, key: string) => map.get(key) ?? null),
  setSetting: vi.fn(async (_db: unknown, key: string, value: string | null) => {
    if (value == null || value === "") map.delete(key);
    else map.set(key, value);
  }),
}));

import { encryptSecret } from "./crypto";
import { getSecret, setSecret, vaultReady } from "./store";

const testEnv = env as unknown as { SECRETS_KEK?: string };
const db = {} as D1Database;

beforeEach(() => {
  map.clear();
  testEnv.SECRETS_KEK = "test-kek";
});

describe("vaultReady", () => {
  it("requires a non-empty SECRETS_KEK", () => {
    expect(vaultReady()).toBe(true);
    testEnv.SECRETS_KEK = "";
    expect(vaultReady()).toBe(false);
    delete testEnv.SECRETS_KEK;
    expect(vaultReady()).toBe(false);
  });
});

describe("setSecret / getSecret", () => {
  it("refuses to store anything without a KEK", async () => {
    delete testEnv.SECRETS_KEK;
    await expect(
      setSecret(db, "stripe_secret_key", "sk_test_123"),
    ).rejects.toThrow(/SECRETS_KEK/);
    expect(map.size).toBe(0);
  });

  it("encrypts and trims the plaintext under the enc: key", async () => {
    await setSecret(db, "stripe_secret_key", "  sk_test_123  ");
    const stored = map.get("enc:stripe_secret_key");
    expect(stored).toBeTruthy();
    expect(stored).not.toContain("sk_test_123");
    expect(stored!.startsWith("gcm$")).toBe(true);
    expect(await getSecret(db, "stripe_secret_key")).toBe("sk_test_123");
  });

  it("deletes the stored row when given an empty value", async () => {
    await setSecret(db, "resend_api_key", "re_key");
    expect(map.has("enc:resend_api_key")).toBe(true);

    await setSecret(db, "resend_api_key", "");
    expect(map.has("enc:resend_api_key")).toBe(false);

    await setSecret(db, "resend_api_key", "re_key");
    await setSecret(db, "resend_api_key", null);
    expect(map.has("enc:resend_api_key")).toBe(false);
  });

  it("returns null for missing secrets, dormant vault, wrong KEK, or tampered data", async () => {
    expect(await getSecret(db, "opennode_api_key")).toBeNull();

    await setSecret(db, "opennode_api_key", "od_key");
    delete testEnv.SECRETS_KEK;
    expect(await getSecret(db, "opennode_api_key")).toBeNull();

    testEnv.SECRETS_KEK = "rotated-kek";
    expect(await getSecret(db, "opennode_api_key")).toBeNull();

    testEnv.SECRETS_KEK = "test-kek";
    // GCM tampering: flip a character in the ciphertext part.
    const stored = map.get("enc:opennode_api_key")!;
    const [prefix, iv, ct] = stored.split("$");
    const tampered = `${prefix}$${iv}$${ct!.slice(0, -2)}${ct!.endsWith("AA") ? "BB" : "AA"}`;
    map.set("enc:opennode_api_key", tampered);
    expect(await getSecret(db, "opennode_api_key")).toBeNull();
  });

  it("reads a value encrypted externally under the same KEK", async () => {
    map.set(
      "enc:phoenixd_password",
      await encryptSecret("test-kek", "node-password"),
    );
    expect(await getSecret(db, "phoenixd_password")).toBe("node-password");
  });
});
