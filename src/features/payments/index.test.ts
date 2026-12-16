import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  defaultMethod,
  enabledMethods,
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
}));
vi.mock("../secrets/store", () => ({
  vaultReady: () => secrets.ready,
  getSecret: () => null,
}));
const config = vi.hoisted(() => ({ currency: "GBP", tax: { enabled: false } }));
vi.mock("../../config", () => ({ getConfig: () => config }));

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
  secrets.ready = false;
  secrets.configured = [];
  config.currency = "GBP";
  config.tax = { enabled: false };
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
