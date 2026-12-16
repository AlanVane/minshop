import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import type { StoreSettings } from "../settings/db";

const secrets = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("../secrets/store", () => ({
  getSecret: vi.fn(async () => secrets.value),
}));

const resend = vi.hoisted(() => ({ called: [] as unknown[][] }));
vi.mock("./resend", () => ({
  createResendEmail: (...args: unknown[]) => {
    resend.called.push(args);
    return { send: async () => {} };
  },
}));

const cloudflare = vi.hoisted(() => ({ called: [] as unknown[][] }));
vi.mock("./cloudflare", () => ({
  createCloudflareEmail: (...args: unknown[]) => {
    cloudflare.called.push(args);
    return { send: async () => {} };
  },
}));

const settingsDb = vi.hoisted(() => ({ getStoreSettings: vi.fn() }));
vi.mock("../settings/db", () => ({
  getStoreSettings: settingsDb.getStoreSettings,
}));

const { getEmailProvider } = await import("./index");

const testEnv = env as unknown as { DB: unknown; EMAIL?: unknown };

function settings(overrides: Partial<StoreSettings> = {}): StoreSettings {
  return {
    emailEnabled: true,
    emailProvider: "resend",
    emailFrom: null,
    emailFromName: null,
    storeName: null,
    ...overrides,
  } as StoreSettings;
}

beforeEach(() => {
  resend.called.length = 0;
  cloudflare.called.length = 0;
  secrets.value = null;
  settingsDb.getStoreSettings.mockReset();
  testEnv.EMAIL = { send: vi.fn() };
});

describe("getEmailProvider", () => {
  it("returns null when email is disabled", async () => {
    expect(
      await getEmailProvider(settings({ emailEnabled: false })),
    ).toBeNull();
    expect(resend.called).toEqual([]);
    expect(cloudflare.called).toEqual([]);
  });

  it("selects Resend and passes the stored key plus computed from", async () => {
    secrets.value = "re_secret";
    await getEmailProvider(
      settings({
        emailProvider: "resend",
        emailFrom: "hi@shop.test",
        emailFromName: "Shop",
      }),
    );
    expect(resend.called).toEqual([
      ["re_secret", { email: "hi@shop.test", name: "Shop" }],
    ]);
  });

  it("falls back from-name to store name, then the build-time default", async () => {
    secrets.value = "re_secret";
    await getEmailProvider(settings({ storeName: "Runtime Store" }));
    expect((resend.called[0]![1] as { name: string }).name).toBe(
      "Runtime Store",
    );

    resend.called.length = 0;
    await getEmailProvider(settings());
    expect((resend.called[0]![1] as { name: string }).name).toBeTruthy();
  });

  it("returns null for Resend when no API key is stored", async () => {
    secrets.value = null;
    expect(
      await getEmailProvider(settings({ emailProvider: "resend" })),
    ).toBeNull();
  });

  it("selects Cloudflare when the binding exists, else null", async () => {
    testEnv.EMAIL = { send: vi.fn() };
    await getEmailProvider(
      settings({
        emailProvider: "cloudflare",
        emailFrom: "cf@shop.test",
        emailFromName: "CF",
      }),
    );
    expect(cloudflare.called).toEqual([
      [testEnv.EMAIL, { email: "cf@shop.test", name: "CF" }],
    ]);

    cloudflare.called.length = 0;
    testEnv.EMAIL = undefined;
    expect(
      await getEmailProvider(settings({ emailProvider: "cloudflare" })),
    ).toBeNull();
  });

  it("reads settings only when the caller did not pass them", async () => {
    secrets.value = "re_secret";
    settingsDb.getStoreSettings.mockResolvedValue(settings());
    testEnv.DB = {} as never;

    await getEmailProvider();
    expect(settingsDb.getStoreSettings).toHaveBeenCalledTimes(1);

    settingsDb.getStoreSettings.mockClear();
    await getEmailProvider(settings());
    expect(settingsDb.getStoreSettings).not.toHaveBeenCalled();
  });
});
