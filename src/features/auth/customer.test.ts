import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { AstroCookies } from "astro";
import { env } from "cloudflare:workers";
import { getEmailProvider } from "../email";
import { loginLinkEmail } from "../email/loginLink";
import { getSetting } from "../settings/db";
import {
  accountsEnabled,
  clearCustomerSession,
  getCustomerEmail,
  isValidEmail,
  requestLogin,
  setCustomerSession,
  verifyLoginToken,
} from "./customer";
import { signToken } from "./token";

vi.mock("../email", () => ({ getEmailProvider: vi.fn() }));
vi.mock("../email/loginLink", () => ({ loginLinkEmail: vi.fn() }));
vi.mock("../settings/db", () => ({ getSetting: vi.fn() }));

const testEnv = env as unknown as { AUTH_SECRET?: string; DB: D1Database };
const sendEmail = vi.fn(async (_message: { text: string }) => {});
const nonces = new Map<
  string,
  { email: string; expiresAt: number; usedAt: number | null }
>();

const nowSeconds = () => Math.floor(Date.now() / 1000);

function statement(sql: string, binds: unknown[] = []) {
  return {
    sql,
    binds,
    bind(...args: unknown[]) {
      return statement(sql, args);
    },
    async run() {
      if (sql.includes("INSERT INTO customer_login_nonces")) {
        const [hash, email, modifier] = binds as [string, string, string];
        const seconds = Number(
          modifier.replace("+", "").replace(" seconds", ""),
        );
        nonces.set(hash, {
          email,
          expiresAt: nowSeconds() + seconds,
          usedAt: null,
        });
      }
      if (sql.includes("DELETE FROM customer_login_nonces")) {
        for (const [hash, row] of nonces) {
          if (row.expiresAt <= nowSeconds()) nonces.delete(hash);
        }
      }
      return {};
    },
    async first() {
      if (!sql.includes("UPDATE customer_login_nonces")) return null;
      const hash = String(binds[0]);
      const row = nonces.get(hash);
      if (!row || row.usedAt !== null || row.expiresAt <= nowSeconds())
        return null;
      row.usedAt = nowSeconds();
      return { email: row.email };
    },
  };
}

function fakeDb(): D1Database {
  return {
    prepare(sql: string) {
      return statement(sql);
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      for (const st of statements) await st.run();
      return [];
    },
  } as unknown as D1Database;
}

function fakeCookies(): AstroCookies {
  let value: string | undefined;
  return {
    set(_name: string, next: string) {
      value = next;
    },
    get(_name: string) {
      return value === undefined ? undefined : { value };
    },
    delete() {
      value = undefined;
    },
  } as unknown as AstroCookies;
}

beforeEach(() => {
  vi.clearAllMocks();
  nonces.clear();
  testEnv.AUTH_SECRET = "test-customer-auth-secret";
  testEnv.DB = fakeDb();
  vi.mocked(getSetting).mockResolvedValue("Test Store" as never);
  vi.mocked(getEmailProvider).mockResolvedValue({ send: sendEmail } as never);
  vi.mocked(loginLinkEmail).mockImplementation(((to: string, link: string) => ({
    to,
    subject: "Sign in",
    text: link,
    html: link,
  })) as never);
});

describe("customer magic-link auth", () => {
  it("consumes a link once and rejects it as a session cookie", async () => {
    await requestLogin(" Customer@Example.com ", "https://shop.test");
    expect(sendEmail).toHaveBeenCalledTimes(1);

    const message = sendEmail.mock.calls[0][0] as { text: string };
    const token = new URL(message.text).searchParams.get("token");
    expect(token).toBeTruthy();

    expect(await verifyLoginToken(token)).toBe("customer@example.com");
    expect(await verifyLoginToken(token)).toBeNull();

    const cookies = fakeCookies();
    cookies.set("customer_session", token!);
    expect(await getCustomerEmail(cookies)).toBeNull();
  });

  it("validates a session issued under the session key", async () => {
    const cookies = fakeCookies();
    await setCustomerSession(cookies, "customer@example.com", false);
    expect(await getCustomerEmail(cookies)).toBe("customer@example.com");
  });
});

describe("accountsEnabled", () => {
  it("needs the settings override, AUTH_SECRET, and an email provider", async () => {
    vi.mocked(getSetting).mockResolvedValue("1" as never);
    expect(await accountsEnabled()).toBe(true);

    vi.mocked(getSetting).mockResolvedValue("0" as never);
    expect(await accountsEnabled()).toBe(false);

    vi.mocked(getSetting).mockResolvedValue(null as never);
    expect(await accountsEnabled()).toBe(false); // build-time default is off

    vi.mocked(getSetting).mockResolvedValue("1" as never);
    testEnv.AUTH_SECRET = undefined;
    expect(await accountsEnabled()).toBe(false);

    testEnv.AUTH_SECRET = "test-customer-auth-secret";
    vi.mocked(getEmailProvider).mockResolvedValue(null as never);
    expect(await accountsEnabled()).toBe(false);
  });
});

describe("isValidEmail", () => {
  it("accepts a basic address with surrounding whitespace", () => {
    expect(isValidEmail(" buyer@example.com ")).toBe(true);
  });

  it("rejects addresses missing a local part, domain, or TLD", () => {
    expect(isValidEmail("")).toBe(false);
    expect(isValidEmail("not-an-email")).toBe(false);
    expect(isValidEmail("a@b")).toBe(false);
    expect(isValidEmail("@example.com")).toBe(false);
  });
});

describe("missing secret and bad tokens", () => {
  it("requestLogin is a no-op and verifyLoginToken rejects without AUTH_SECRET", async () => {
    testEnv.AUTH_SECRET = undefined;
    await requestLogin("buyer@example.com", "https://shop.test");
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await verifyLoginToken("anything")).toBeNull();
  });

  it("verifyLoginToken rejects malformed, expired, and wrong-purpose tokens", async () => {
    const secret = "test-customer-auth-secret";
    expect(await verifyLoginToken("garbage")).toBeNull();
    expect(await verifyLoginToken(null)).toBeNull();

    const expired = await signToken(
      "nonce",
      `customer-magic:${secret}`,
      -60,
      nowSeconds(),
    );
    expect(await verifyLoginToken(expired)).toBeNull();

    const sessionKeyToken = await signToken(
      "nonce",
      `customer-session:${secret}`,
      600,
      nowSeconds(),
    );
    expect(await verifyLoginToken(sessionKeyToken)).toBeNull();
  });

  it("requestLogin swallows email-send failures and logs them", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    sendEmail.mockRejectedValueOnce(new Error("smtp down"));
    await expect(
      requestLogin("buyer@example.com", "https://shop.test"),
    ).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("requestLogin ignores blank emails and missing email providers", async () => {
    await requestLogin("   ", "https://shop.test");
    expect(sendEmail).not.toHaveBeenCalled();
    expect(nonces.size).toBe(0);

    vi.mocked(getEmailProvider).mockResolvedValue(null as never);
    await requestLogin("buyer@example.com", "https://shop.test");
    expect(sendEmail).not.toHaveBeenCalled();
    expect(nonces.size).toBe(1);
  });

  it("requestLogin falls back to the configured store name when the setting is empty", async () => {
    vi.mocked(getSetting).mockResolvedValue(null as never);
    await requestLogin("buyer@example.com", "https://shop.test");
    expect(loginLinkEmail).toHaveBeenCalledWith(
      "buyer@example.com",
      expect.stringContaining("/account/verify?token="),
      expect.stringMatching(/.+/),
    );
  });

  it("does not issue or read sessions without AUTH_SECRET", async () => {
    testEnv.AUTH_SECRET = undefined;
    const cookies = fakeCookies();
    await setCustomerSession(cookies, "buyer@example.com", false);
    expect(cookies.get("customer_session")).toBeUndefined();
    expect(await getCustomerEmail(cookies)).toBeNull();
  });
});

describe("clearCustomerSession / getCustomerEmail", () => {
  it("clearCustomerSession deletes the cookie at the root path", () => {
    const calls: Array<{ name: string; opts: unknown }> = [];
    const cookies = {
      delete(name: string, opts: unknown) {
        calls.push({ name, opts });
      },
    } as unknown as AstroCookies;
    clearCustomerSession(cookies);
    expect(calls).toEqual([{ name: "customer_session", opts: { path: "/" } }]);
  });

  it("getCustomerEmail returns null without a cookie and for a tampered cookie", async () => {
    expect(await getCustomerEmail(fakeCookies())).toBeNull();

    const cookies = fakeCookies();
    await setCustomerSession(cookies, "buyer@example.com", true);
    const valid = (
      cookies as unknown as { get: (n: string) => { value: string } }
    ).get("customer_session").value;
    cookies.set("customer_session", `${valid}x`);
    expect(await getCustomerEmail(cookies)).toBeNull();
  });
});
