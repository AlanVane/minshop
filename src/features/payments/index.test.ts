import { describe, expect, it, vi, beforeEach } from "vitest";
import { env } from "cloudflare:workers";
import {
  defaultMethod,
  enabledMethods,
  getPaymentProvider,
  hasRealMethod,
  isMethodAvailable,
  isPaymentMethod,
  methodBlockedByTax,
  offeredMethods,
  paymentsInDemoMode,
  type PaymentMethod,
} from "./index";
import type { StoreSettings } from "../settings/db";

const secrets = vi.hoisted(() => ({
  ready: false,
  configured: [] as string[],
  values: {} as Record<string, string | null>,
}));
vi.mock("../secrets/store", () => ({
  vaultReady: () => secrets.ready,
  getSecret: async (_db: unknown, name: string) => secrets.values[name] ?? null,
}));
const config = vi.hoisted(() => ({ currency: "GBP", tax: { enabled: false } }));
vi.mock("../../config", () => ({ getConfig: () => config }));

const settingsState = vi.hoisted(() => ({
  settings: null as StoreSettings | null,
  rawSettings: {} as Record<string, string | null>,
  getStoreSettings: vi.fn(async () => settingsState.settings),
  getSetting: vi.fn(async (_db: unknown, key: string) => settingsState.rawSettings[key] ?? null),
}));
vi.mock("../settings/db", () => ({
  getStoreSettings: settingsState.getStoreSettings,
  getSetting: settingsState.getSetting,
}));

const factories = vi.hoisted(() => ({
  createStripeProvider: vi.fn((...args: unknown[]) => ({
    provider: "stripe",
    args,
  })),
  createLightningProvider: vi.fn((...args: unknown[]) => ({
    provider: "lightning",
    args,
  })),
  getLightningBackend: vi.fn(async () => ({ name: "phoenixd" })),
  createOpenNodeProvider: vi.fn((...args: unknown[]) => ({
    provider: "opennode",
    args,
  })),
  createPayPalProvider: vi.fn((...args: unknown[]) => ({
    provider: "paypal",
    args,
  })),
  createSumUpProvider: vi.fn((...args: unknown[]) => ({
    provider: "sumup",
    args,
  })),
  createChipProvider: vi.fn((...args: unknown[]) => ({
    provider: "chip",
    args,
  })),
  createPaystackProvider: vi.fn((...args: unknown[]) => ({
    provider: "paystack",
    args,
  })),
  createDemoProvider: vi.fn((...args: unknown[]) => ({
    provider: "demo",
    args,
  })),
}));
vi.mock("./stripe", () => ({
  createStripeProvider: factories.createStripeProvider,
}));
vi.mock("./lightning-provider", () => ({
  createLightningProvider: factories.createLightningProvider,
}));
vi.mock("./lightning", () => ({
  getLightningBackend: factories.getLightningBackend,
}));
vi.mock("./opennode", () => ({
  createOpenNodeProvider: factories.createOpenNodeProvider,
}));
vi.mock("./paypal", () => ({
  createPayPalProvider: factories.createPayPalProvider,
}));
vi.mock("./sumup", () => ({
  createSumUpProvider: factories.createSumUpProvider,
}));
vi.mock("./chip", () => ({
  createChipProvider: factories.createChipProvider,
}));
vi.mock("./demo", () => ({
  createDemoProvider: factories.createDemoProvider,
}));
vi.mock("./paystack", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./paystack")>();
  return {
    ...actual,
    createPaystackProvider: factories.createPaystackProvider,
  };
});

const testEnv = env as unknown as { DB: unknown };

function baseSettings(overrides: Partial<StoreSettings> = {}): StoreSettings {
  return {
    configuredSecrets: secrets.configured,
    disabledPaymentMethods: [],
    taxEnabled: null,
    paymentProvider: "stripe",
    lightningBackend: "phoenixd",
    lnbitsUrl: null,
    phoenixdUrl: null,
    sumupMerchantCode: null,
    chipBrandId: null,
    ...overrides,
  } as StoreSettings;
}

beforeEach(() => {
  vi.clearAllMocks();
  secrets.ready = false;
  secrets.configured = [];
  secrets.values = {};
  config.currency = "GBP";
  config.tax = { enabled: false };
  testEnv.DB = { db: true };
  settingsState.settings = baseSettings();
  settingsState.rawSettings = {};
});

describe("isPaymentMethod", () => {
  it("accepts real rails and demo", () => {
    for (const m of [
      "stripe",
      "lightning",
      "opennode",
      "paypal",
      "sumup",
      "chip",
      "paystack",
      "demo",
    ]) {
      expect(isPaymentMethod(m)).toBe(true);
    }
  });

  it("rejects unknown names", () => {
    expect(isPaymentMethod("bitcoin")).toBe(false);
    expect(isPaymentMethod("")).toBe(false);
  });
});

describe("defaultMethod", () => {
  it("returns the configured provider", () => {
    expect(defaultMethod(baseSettings({ paymentProvider: "lightning" }))).toBe(
      "lightning",
    );
  });
});

describe("isMethodAvailable", () => {
  it("stripe needs both secret keys and a ready vault", () => {
    expect(isMethodAvailable("stripe", baseSettings(), false)).toBe(false);
    secrets.ready = true;
    secrets.configured = ["stripe_secret_key"];
    expect(isMethodAvailable("stripe", baseSettings(), true)).toBe(false);
    secrets.configured.push("stripe_webhook_secret");
    expect(isMethodAvailable("stripe", baseSettings(), true)).toBe(true);
  });

  it("opennode needs its api key", () => {
    expect(isMethodAvailable("opennode", baseSettings(), true)).toBe(false);
    secrets.configured = ["opennode_api_key"];
    expect(isMethodAvailable("opennode", baseSettings(), true)).toBe(true);
  });

  it("paypal needs all three keys", () => {
    secrets.configured = ["paypal_client_id", "paypal_client_secret"];
    expect(isMethodAvailable("paypal", baseSettings(), true)).toBe(false);
    secrets.configured.push("paypal_webhook_id");
    expect(isMethodAvailable("paypal", baseSettings(), true)).toBe(true);
  });

  it("sumup needs merchant code and api key", () => {
    expect(isMethodAvailable("sumup", baseSettings(), true)).toBe(false);
    secrets.configured = ["sumup_api_key"];
    expect(
      isMethodAvailable(
        "sumup",
        baseSettings({ sumupMerchantCode: "M1" }),
        true,
      ),
    ).toBe(true);
  });

  it("chip is MYR-only and needs the webhook public key", () => {
    secrets.configured = ["chip_api_key", "chip_webhook_public_key"];
    const settings = baseSettings({ chipBrandId: "brand1" });
    expect(isMethodAvailable("chip", settings, true)).toBe(false); // GBP
    config.currency = "MYR";
    expect(isMethodAvailable("chip", settings, true)).toBe(true);
    expect(
      isMethodAvailable("chip", baseSettings({ chipBrandId: null }), true),
    ).toBe(false);
  });

  it("paystack is currency-gated", () => {
    expect(isMethodAvailable("paystack", baseSettings(), true)).toBe(false); // GBP
    config.currency = "NGN";
    secrets.configured = ["paystack_secret_key"];
    expect(isMethodAvailable("paystack", baseSettings(), true)).toBe(true);
  });

  it("lightning follows the chosen backend", () => {
    expect(isMethodAvailable("lightning", baseSettings(), true)).toBe(false);
    expect(
      isMethodAvailable(
        "lightning",
        baseSettings({ lightningBackend: "lnbits" }),
        true,
      ),
    ).toBe(false);
    secrets.configured = ["lnbits_api_key"];
    expect(
      isMethodAvailable(
        "lightning",
        baseSettings({ lightningBackend: "lnbits", lnbitsUrl: "http://x" }),
        true,
      ),
    ).toBe(true);
    secrets.configured = ["phoenixd_password"];
    expect(
      isMethodAvailable(
        "lightning",
        baseSettings({ phoenixdUrl: "http://y" }),
        true,
      ),
    ).toBe(true);
  });

  it("demo is always available", () => {
    expect(isMethodAvailable("demo", baseSettings(), false)).toBe(true);
  });
});

describe("hasRealMethod / paymentsInDemoMode", () => {
  it("demo alone means demo mode", () => {
    expect(paymentsInDemoMode(baseSettings(), true)).toBe(true);
    expect(hasRealMethod(baseSettings(), true)).toBe(false);
    secrets.configured = ["stripe_secret_key", "stripe_webhook_secret"];
    expect(hasRealMethod(baseSettings(), true)).toBe(true);
    expect(paymentsInDemoMode(baseSettings(), true)).toBe(false);
  });
});

describe("enabledMethods", () => {
  it("puts the default method first, demo last", () => {
    secrets.configured = [
      "stripe_secret_key",
      "stripe_webhook_secret",
      "opennode_api_key",
    ];
    expect(enabledMethods(baseSettings(), true)).toEqual([
      "stripe",
      "opennode",
      "demo",
    ]);
    expect(
      enabledMethods(baseSettings({ paymentProvider: "opennode" }), true),
    ).toEqual(["opennode", "stripe", "demo"]);
  });

  it("drops admin-disabled methods and returns empty when everything is off", () => {
    secrets.configured = ["stripe_secret_key", "stripe_webhook_secret"];
    expect(
      enabledMethods(baseSettings({ disabledPaymentMethods: ["demo"] }), true),
    ).toEqual(["stripe"]);
    expect(
      enabledMethods(
        baseSettings({ disabledPaymentMethods: ["stripe", "demo"] }),
        true,
      ),
    ).toEqual([]);
  });

  it("hides tax-blocked rails while automatic tax is on", () => {
    config.tax.enabled = true;
    secrets.configured = [
      "stripe_secret_key",
      "stripe_webhook_secret",
      "sumup_api_key",
    ];
    const methods = enabledMethods(
      baseSettings({ sumupMerchantCode: "M1" }),
      true,
    );
    expect(methods).not.toContain("sumup");
    expect(methods).toContain("stripe");
  });
});

describe("offeredMethods", () => {
  it("keeps unconfigured-but-offered rails", () => {
    expect(offeredMethods(baseSettings(), true)).toEqual([
      "stripe",
      "lightning",
      "paypal",
      "demo",
    ]);
  });

  it("inserts configured extra rails before demo", () => {
    secrets.configured = ["opennode_api_key"];
    expect(offeredMethods(baseSettings(), true)).toEqual([
      "stripe",
      "lightning",
      "paypal",
      "opennode",
      "demo",
    ]);
  });

  it("is empty when everything is disabled", () => {
    expect(
      offeredMethods(
        baseSettings({
          disabledPaymentMethods: ["stripe", "lightning", "paypal", "demo"],
        }),
        true,
      ),
    ).toEqual([]);
  });
});

describe("methodBlockedByTax", () => {
  it.each(["sumup", "paypal", "chip", "paystack"] as PaymentMethod[])(
    "%s is blocked when tax is on",
    (m) => {
      config.tax.enabled = true;
      expect(methodBlockedByTax(m, baseSettings())).toBe(true);
      expect(methodBlockedByTax("stripe", baseSettings())).toBe(false);
    },
  );

  it("never blocks when tax is off", () => {
    config.tax.enabled = false;
    expect(methodBlockedByTax("sumup", baseSettings())).toBe(false);
  });
});

describe("getPaymentProvider", () => {
  const db = () => testEnv.DB;

  beforeEach(() => {
    factories.createStripeProvider.mockClear();
    factories.createLightningProvider.mockClear();
    factories.getLightningBackend.mockClear();
    factories.createOpenNodeProvider.mockClear();
    factories.createPayPalProvider.mockClear();
    factories.createSumUpProvider.mockClear();
    factories.createChipProvider.mockClear();
    factories.createPaystackProvider.mockClear();
    factories.createDemoProvider.mockClear();
  });

  it("reads the default method from settings when omitted", async () => {
    settingsState.settings = baseSettings({ paymentProvider: "lightning" });
    const result = await getPaymentProvider();
    expect(result).toMatchObject({ provider: "lightning" });
    expect(settingsState.getStoreSettings).toHaveBeenCalledWith(db());
    expect(factories.getLightningBackend).toHaveBeenCalled();
    expect(factories.createLightningProvider).toHaveBeenCalledWith(db(), {
      name: "phoenixd",
    });
  });

  it("builds the demo provider without any secrets", async () => {
    expect(await getPaymentProvider("demo")).toEqual({
      provider: "demo",
      args: [db()],
    });
  });

  it("wires each real rail with its stored secrets and settings overrides", async () => {
    secrets.values = {
      opennode_api_key: "od_key",
      paypal_client_id: "pp_id",
      paypal_client_secret: "pp_secret",
      paypal_webhook_id: "pp_wh",
      sumup_api_key: "su_key",
      chip_api_key: "chip_key",
      chip_webhook_public_key: "chip_pub",
      paystack_secret_key: "ps_secret",
      paystack_webhook_secret: "ps_wh",
      stripe_secret_key: "sk_live_x",
      stripe_webhook_secret: "whsec_x",
    };
    settingsState.settings = baseSettings({
      paymentProvider: "stripe",
      opennodeApiUrl: "https://od.test",
      paypalApiUrl: "https://pp.test",
      sumupMerchantCode: "M1",
      chipBrandId: "brand",
      chipApiUrl: "https://chip.test",
    });
    settingsState.rawSettings = {
      sumup_api_url: "https://su.test",
      paystack_api_url: "https://ps.test",
    };

    expect(await getPaymentProvider("opennode")).toEqual({
      provider: "opennode",
      args: [db(), "od_key", "https://od.test"],
    });
    expect(await getPaymentProvider("paypal")).toEqual({
      provider: "paypal",
      args: [
        db(),
        {
          clientId: "pp_id",
          clientSecret: "pp_secret",
          webhookId: "pp_wh",
          apiBase: "https://pp.test",
        },
      ],
    });
    expect(await getPaymentProvider("sumup")).toEqual({
      provider: "sumup",
      args: [
        db(),
        { apiKey: "su_key", merchantCode: "M1", apiBase: "https://su.test" },
      ],
    });
    expect(await getPaymentProvider("chip")).toEqual({
      provider: "chip",
      args: [
        db(),
        {
          apiKey: "chip_key",
          brandId: "brand",
          webhookPublicKey: "chip_pub",
          apiBase: "https://chip.test",
        },
      ],
    });
    expect(await getPaymentProvider("paystack")).toEqual({
      provider: "paystack",
      args: [
        db(),
        { secretKey: "ps_secret", webhookSecret: "ps_wh", apiBase: "https://ps.test" },
      ],
    });
    expect(await getPaymentProvider("stripe")).toEqual({
      provider: "stripe",
      args: [db(), "sk_live_x", "whsec_x"],
    });
  });

  it("omits optional API base / webhook secret overrides when unset", async () => {
    secrets.values = {
      opennode_api_key: "od_key",
      paystack_secret_key: "ps_secret",
      stripe_secret_key: "sk",
      stripe_webhook_secret: "wh",
    };
    settingsState.settings = baseSettings();

    expect(await getPaymentProvider("opennode")).toEqual({
      provider: "opennode",
      args: [db(), "od_key", undefined],
    });
    expect(await getPaymentProvider("paystack")).toEqual({
      provider: "paystack",
      args: [db(), { secretKey: "ps_secret", webhookSecret: undefined }],
    });
    expect(await getPaymentProvider("stripe")).toMatchObject({
      provider: "stripe",
    });
    expect(factories.createStripeProvider).toHaveBeenCalledWith(
      db(),
      "sk",
      "wh",
    );
  });

  it("fails closed with a clear error when a rail is not fully configured", async () => {
    settingsState.settings = baseSettings();
    await expect(getPaymentProvider("opennode")).rejects.toThrow(
      "OpenNode is not configured.",
    );
    await expect(getPaymentProvider("paypal")).rejects.toThrow(
      "PayPal is not fully configured.",
    );
    await expect(getPaymentProvider("sumup")).rejects.toThrow(
      "SumUp is not fully configured.",
    );
    await expect(getPaymentProvider("chip")).rejects.toThrow(
      "CHIP is not fully configured.",
    );
    await expect(getPaymentProvider("paystack")).rejects.toThrow(
      "Paystack is not configured.",
    );
    await expect(getPaymentProvider("stripe")).rejects.toThrow(
      "Stripe is not fully configured.",
    );
  });

  it("requires merchant code, brand id, and both PayPal keys where applicable", async () => {
    settingsState.settings = baseSettings();
    secrets.values = { sumup_api_key: "su_key" };
    await expect(getPaymentProvider("sumup")).rejects.toThrow(/SumUp/);

    secrets.values = {
      paypal_client_id: "id",
      paypal_client_secret: "secret",
    };
    await expect(getPaymentProvider("paypal")).rejects.toThrow(/PayPal/);

    secrets.values = {
      chip_api_key: "k",
      chip_webhook_public_key: "p",
    };
    await expect(getPaymentProvider("chip")).rejects.toThrow(/CHIP/);

    secrets.values = { stripe_secret_key: "sk" };
    await expect(getPaymentProvider("stripe")).rejects.toThrow(/Stripe/);
  });
});
