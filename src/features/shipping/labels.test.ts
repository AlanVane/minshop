import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";

const secrets = vi.hoisted(() => ({
  getSecret: vi.fn(),
}));
const settings = vi.hoisted(() => ({
  getSetting: vi.fn(),
}));
const factories = vi.hoisted(() => ({
  shippo: vi.fn((apiKey: string) => ({ provider: "shippo", apiKey })),
  tge: vi.fn(
    (creds: { apiKey: string; password: string; environment: string }) => ({
      provider: "tge",
      ...creds,
    }),
  ),
}));

vi.mock("../secrets/store.ts", () => ({
  getSecret: secrets.getSecret,
}));
vi.mock("../settings/db.ts", () => ({
  getSetting: settings.getSetting,
}));
vi.mock("./shippo.ts", () => ({
  createShippoLabelProvider: factories.shippo,
}));
vi.mock("./tge.ts", () => ({
  createTgeLabelProvider: factories.tge,
}));

import { getLabelProvider } from "./labels";

const db = {} as D1Database;

/** Build a secret lookup over a name → value map. */
function configured(
  secretsMap: Record<string, string | null>,
  preference: string | null = null,
  env: string | null = "live",
) {
  secrets.getSecret.mockImplementation(
    async (_db: unknown, name: string) => secretsMap[name] ?? null,
  );
  settings.getSetting.mockImplementation(async (_db: unknown, key: string) => {
    if (key === "label_provider") return preference;
    if (key === "tge_environment") return env;
    return null;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  secrets.getSecret.mockResolvedValue(null);
  settings.getSetting.mockResolvedValue(null);
});

describe("getLabelProvider", () => {
  it("returns null when neither adapter has credentials", async () => {
    expect(await getLabelProvider(db)).toBeNull();
    expect(factories.shippo).not.toHaveBeenCalled();
    expect(factories.tge).not.toHaveBeenCalled();
  });

  it("returns Shippo when only its API key is configured", async () => {
    configured({ shippo_api_key: "shippo-token" });
    expect(await getLabelProvider(db)).toEqual({
      provider: "shippo",
      apiKey: "shippo-token",
    });
    expect(settings.getSetting).toHaveBeenCalledWith(db, "label_provider");
    // tge_environment is not read when TGE credentials are missing.
    expect(settings.getSetting).not.toHaveBeenCalledWith(db, "tge_environment");
  });

  it("returns TGE when both of its secrets are configured, with live default", async () => {
    configured({ tge_api_key: "k", tge_api_password: "p" });
    expect(await getLabelProvider(db)).toEqual({
      provider: "tge",
      apiKey: "k",
      password: "p",
      environment: "live",
    });
    expect(factories.tge).toHaveBeenCalledWith({
      apiKey: "k",
      password: "p",
      environment: "live",
    });
  });

  it("reads the TGE environment setting and only accepts staging", async () => {
    configured({ tge_api_key: "k", tge_api_password: "p" }, null, "staging");
    expect(((await getLabelProvider(db)) as unknown as { provider?: string })?.provider).toBe("tge");
    expect(factories.tge).toHaveBeenLastCalledWith({
      apiKey: "k",
      password: "p",
      environment: "staging",
    });

    configured({ tge_api_key: "k", tge_api_password: "p" }, null, "bogus");
    await getLabelProvider(db);
    expect(factories.tge).toHaveBeenLastCalledWith({
      apiKey: "k",
      password: "p",
      environment: "live",
    });
  });

  it("requires both TGE secrets", async () => {
    configured({ tge_api_key: "k", tge_api_password: null });
    expect(await getLabelProvider(db)).toBeNull();
    expect(factories.tge).not.toHaveBeenCalled();
  });

  it("honors the preferred adapter when both are configured", async () => {
    const both = {
      shippo_api_key: "s",
      tge_api_key: "k",
      tge_api_password: "p",
    };

    configured(both, "tge");
    expect(((await getLabelProvider(db)) as unknown as { provider?: string })?.provider).toBe("tge");

    configured(both, "shippo");
    expect(((await getLabelProvider(db)) as unknown as { provider?: string })?.provider).toBe("shippo");

    configured(both, null);
    expect(((await getLabelProvider(db)) as unknown as { provider?: string })?.provider).toBe("shippo");
  });

  it("falls back to the only configured adapter when the preference is unavailable", async () => {
    configured({ shippo_api_key: "s" }, "tge");
    expect(((await getLabelProvider(db)) as unknown as { provider?: string })?.provider).toBe("shippo");

    configured({ tge_api_key: "k", tge_api_password: "p" }, "shippo");
    expect(((await getLabelProvider(db)) as unknown as { provider?: string })?.provider).toBe("tge");
  });
});
