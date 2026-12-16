import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import type { StoreSettings } from "../../settings/db";

const state = vi.hoisted(() => ({
  settings: { getStoreSettings: vi.fn() },
  secrets: { getSecret: vi.fn() },
  phoenixd: vi.fn((url: string, password: string) => ({
    backend: "phoenixd",
    url,
    password,
  })),
  lnbits: vi.fn((url: string, key: string) => ({
    backend: "lnbits",
    url,
    key,
  })),
}));

vi.mock("../../settings/db", () => state.settings);
vi.mock("../../secrets/store", () => state.secrets);
vi.mock("./phoenixd", () => ({ createPhoenixdBackend: state.phoenixd }));
vi.mock("./lnbits", () => ({ createLnbitsBackend: state.lnbits }));

import { getLightningBackend } from "./index";

const testEnv = env as unknown as { DB: unknown };
testEnv.DB = {};

const settings = (overrides: Partial<StoreSettings> = {}): StoreSettings =>
  ({
    lightningBackend: "phoenixd",
    phoenixdUrl: "https://phoenixd.test",
    lnbitsUrl: null,
    ...overrides,
  }) as StoreSettings;

beforeEach(() => {
  vi.clearAllMocks();
  state.settings.getStoreSettings.mockResolvedValue(settings());
  state.secrets.getSecret.mockResolvedValue("secret-value");
});

describe("getLightningBackend", () => {
  it("builds the phoenixd backend by default", async () => {
    const backend = await getLightningBackend();
    expect(backend).toEqual({
      backend: "phoenixd",
      url: "https://phoenixd.test",
      password: "secret-value",
    });
    expect(state.secrets.getSecret).toHaveBeenCalledWith(
      testEnv.DB,
      "phoenixd_password",
    );
    expect(state.lnbits).not.toHaveBeenCalled();
  });

  it("throws a clear setup error when phoenixd URL or password is missing", async () => {
    state.settings.getStoreSettings.mockResolvedValue(
      settings({ phoenixdUrl: null }),
    );
    await expect(getLightningBackend()).rejects.toThrow(
      /phoenixd not configured/,
    );

    state.settings.getStoreSettings.mockResolvedValue(settings());
    state.secrets.getSecret.mockResolvedValue(null);
    await expect(getLightningBackend()).rejects.toThrow(
      /phoenixd not configured/,
    );
    expect(state.phoenixd).not.toHaveBeenCalled();
  });

  it("builds the LNbits backend when selected", async () => {
    state.settings.getStoreSettings.mockResolvedValue(
      settings({
        lightningBackend: "lnbits",
        lnbitsUrl: "https://lnbits.test",
      }),
    );
    const backend = await getLightningBackend();
    expect(backend).toEqual({
      backend: "lnbits",
      url: "https://lnbits.test",
      key: "secret-value",
    });
    expect(state.secrets.getSecret).toHaveBeenCalledWith(
      testEnv.DB,
      "lnbits_api_key",
    );
    expect(state.phoenixd).not.toHaveBeenCalled();
  });

  it("throws a clear setup error when LNbits URL or key is missing", async () => {
    state.settings.getStoreSettings.mockResolvedValue(
      settings({ lightningBackend: "lnbits", lnbitsUrl: null }),
    );
    await expect(getLightningBackend()).rejects.toThrow(
      /LNbits not configured/,
    );

    state.settings.getStoreSettings.mockResolvedValue(
      settings({
        lightningBackend: "lnbits",
        lnbitsUrl: "https://lnbits.test",
      }),
    );
    state.secrets.getSecret.mockResolvedValue(null);
    await expect(getLightningBackend()).rejects.toThrow(
      /LNbits not configured/,
    );
    expect(state.lnbits).not.toHaveBeenCalled();
  });
});
