import { describe, it, expect } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import {
  getStoreSettings,
  parseStoreSettings,
  setFeatureEnabled,
  setPaymentMethodDisabled,
} from "./db";
import { SHIPPING_SCHEMA_VERSION } from "../shipping/settings";

/** Minimal stand-in for the single `SELECT key, value FROM settings` read. */
function fakeDb(rows: Array<{ key: string; value: string }>): D1Database {
  return {
    prepare: () => ({
      all: async () => ({ results: rows }),
    }),
  } as unknown as D1Database;
}

/** In-memory `settings` key/value table covering the SQL these helpers issue. */
function mutableDb(initial: Record<string, string> = {}) {
  const rows = new Map(Object.entries(initial));
  const db = {
    prepare(sql: string) {
      let binds: string[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          binds = args as string[];
          return stmt;
        },
        async first() {
          if (sql.startsWith("SELECT value FROM settings WHERE key = ?")) {
            const value = rows.get(binds[0]!);
            return value === undefined ? null : { value };
          }
          return null;
        },
        async run() {
          if (sql.startsWith("DELETE FROM settings WHERE key = ?")) {
            rows.delete(binds[0]!);
          } else if (sql.includes("INSERT INTO settings")) {
            rows.set(binds[0]!, binds[1]!);
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;
  return { db, rows };
}

describe("getStoreSettings — logo", () => {
  it("is null when unset, so the header falls back to the text store name", async () => {
    const settings = await getStoreSettings(fakeDb([]));
    expect(settings.logoImageKey).toBeNull();
  });

  it("returns the stored object key", async () => {
    const settings = await getStoreSettings(
      fakeDb([{ key: "logo_image_key", value: "media/logo.webp" }]),
    );
    expect(settings.logoImageKey).toBe("media/logo.webp");
  });

  it("reads legacy product-prefixed keys too, since any media item can be the logo", async () => {
    const settings = await getStoreSettings(
      fakeDb([{ key: "logo_image_key", value: "products/old-mark.png" }]),
    );
    expect(settings.logoImageKey).toBe("products/old-mark.png");
  });

  it("does not disturb the other overlay settings", async () => {
    const settings = await getStoreSettings(
      fakeDb([
        { key: "logo_image_key", value: "media/logo.webp" },
        { key: "store_name", value: "Test Shop" },
        { key: "cart_enabled", value: "0" },
      ]),
    );
    expect(settings.storeName).toBe("Test Shop");
    expect(settings.cartEnabled).toBe(false);
    expect(settings.logoImageKey).toBe("media/logo.webp");
  });
});

describe("parseStoreSettings", () => {
  it("maps an empty table to safe defaults", () => {
    expect(parseStoreSettings([])).toMatchObject({
      setupComplete: false,
      storeName: null,
      timeZone: null,
      disabledPaymentMethods: [],
      cartEnabled: true,
      buyNowEnabled: true,
      searchProvider: null,
      configuredSecrets: [],
      emailEnabled: true,
      emailProvider: "resend",
      discountsEnabled: null,
      taxEnabled: null,
      accountsEnabled: null,
      imageOptimize: null,
      imageDelivery: "original",
      shippingEnabled: null,
      shippingConfig: { status: "absent" },
      weightUnit: "g",
      paymentProvider: "stripe",
      lightningBackend: "phoenixd",
      memberAccessMode: "off",
    });
  });

  it("overlays explicit rows, trimming lists and splitting disabled methods", () => {
    const settings = parseStoreSettings([
      { key: "setup_complete", value: "1" },
      { key: "store_name", value: "Shop" },
      { key: "time_zone", value: "Europe/London" },
      { key: "payment_methods_disabled", value: " sumup, paypal ,, " },
      { key: "cart_enabled", value: "0" },
      { key: "buy_now_enabled", value: "0" },
      { key: "search_provider", value: "vector" },
      { key: "email_enabled", value: "0" },
      { key: "email_provider", value: "cloudflare" },
      { key: "discounts_enabled", value: "0" },
      { key: "tax_enabled", value: "1" },
      { key: "accounts_enabled", value: "1" },
      { key: "image_optimize", value: "0" },
      { key: "image_delivery", value: "cloudflare" },
      { key: "shipping_enabled", value: "1" },
      { key: "weight_unit", value: "kg" },
      { key: "turnstile_enabled", value: "1" },
      { key: "turnstile_site_key", value: "site-key" },
      { key: "payment_provider", value: "chip" },
      { key: "lightning_backend", value: "lnbits" },
      { key: "lnbits_url", value: "https://lnbits.test" },
      { key: "phoenixd_url", value: "https://phoenixd.test" },
      { key: "opennode_api_url", value: "https://opennode.test" },
      { key: "paypal_api_url", value: "https://paypal.test" },
      { key: "sumup_merchant_code", value: "M1" },
      { key: "chip_brand_id", value: "brand" },
      { key: "chip_api_url", value: "https://chip.test" },
      { key: "member_access_mode", value: "selective" },
    ]);

    expect(settings).toMatchObject({
      setupComplete: true,
      storeName: "Shop",
      timeZone: "Europe/London",
      disabledPaymentMethods: ["sumup", "paypal"],
      cartEnabled: false,
      buyNowEnabled: false,
      searchProvider: "vector",
      emailEnabled: false,
      emailProvider: "cloudflare",
      discountsEnabled: false,
      taxEnabled: true,
      accountsEnabled: true,
      imageOptimize: false,
      imageDelivery: "cloudflare",
      shippingEnabled: true,
      weightUnit: "kg",
      turnstileEnabled: true,
      turnstileSiteKey: "site-key",
      paymentProvider: "chip",
      lightningBackend: "lnbits",
      lnbitsUrl: "https://lnbits.test",
      phoenixdUrl: "https://phoenixd.test",
      opennodeApiUrl: "https://opennode.test",
      paypalApiUrl: "https://paypal.test",
      sumupMerchantCode: "M1",
      chipBrandId: "brand",
      chipApiUrl: "https://chip.test",
      memberAccessMode: "selective",
    });
  });

  it("collects encrypted secret names and ignores blank or unrelated rows", () => {
    const settings = parseStoreSettings([
      { key: "enc:stripe_secret_key", value: "enc:v1:abc" },
      { key: "enc:stripe_webhook_secret", value: "enc:v1:def" },
      { key: "enc:empty_secret", value: "" },
      { key: "store_name", value: "Shop" },
    ]);
    expect(settings.configuredSecrets).toEqual([
      "stripe_secret_key",
      "stripe_webhook_secret",
    ]);
  });

  it("whitelists search, payment, lightning, and member-access enum values", () => {
    const base = (key: string, value: string) =>
      parseStoreSettings([{ key, value }]);

    expect(base("search_provider", "fts").searchProvider).toBe("fts");
    expect(base("search_provider", "bogus").searchProvider).toBeNull();
    expect(base("email_provider", "other").emailProvider).toBe("resend");
    expect(base("payment_provider", "lightning").paymentProvider).toBe(
      "lightning",
    );
    expect(base("payment_provider", "demo").paymentProvider).toBe("demo");
    expect(base("payment_provider", "bogus").paymentProvider).toBe("stripe");
    expect(base("lightning_backend", "lnbits").lightningBackend).toBe("lnbits");
    expect(base("lightning_backend", "bogus").lightningBackend).toBe(
      "phoenixd",
    );
    expect(base("member_access_mode", "store").memberAccessMode).toBe("store");
    expect(base("member_access_mode", "bogus").memberAccessMode).toBe("off");
    expect(base("image_delivery", "bogus").imageDelivery).toBe("original");
  });

  it("keeps null tri-state toggles distinct from explicit false", () => {
    const off = parseStoreSettings([{ key: "tax_enabled", value: "0" }]);
    expect(off.taxEnabled).toBe(false);
    const unset = parseStoreSettings([]);
    expect(unset.taxEnabled).toBeNull();
  });

  it("derives the default weight unit from the store time zone", () => {
    expect(
      parseStoreSettings([{ key: "time_zone", value: "America/New_York" }])
        .weightUnit,
    ).toBe("lb");
    expect(
      parseStoreSettings([
        { key: "time_zone", value: "America/New_York" },
        { key: "weight_unit", value: "g" },
      ]).weightUnit,
    ).toBe("g");
    expect(
      parseStoreSettings([{ key: "weight_unit", value: "stone" }]).weightUnit,
    ).toBe("g");
  });

  it("parses the runtime shipping document and surfaces invalid JSON", () => {
    const doc = {
      schema: SHIPPING_SCHEMA_VERSION,
      revision: 2,
      enabled: true,
      packageWeightGrams: 0,
      zones: [
        {
          name: "UK",
          countries: ["GB"],
          rates: [
            { label: "Standard", pricing: { type: "flat", amountCents: 400 } },
          ],
          freeOverCents: null,
        },
      ],
    };
    const valid = parseStoreSettings([
      { key: "shipping_config", value: JSON.stringify(doc) },
    ]);
    expect(valid.shippingConfig).toMatchObject({ status: "valid" });

    const invalid = parseStoreSettings([
      { key: "shipping_config", value: "{ broken" },
    ]);
    expect(invalid.shippingConfig).toMatchObject({
      status: "invalid",
      raw: "{ broken",
    });
  });

  it("normalizes an invalid time zone to null", () => {
    expect(
      parseStoreSettings([{ key: "time_zone", value: "Mars/Olympus" }])
        .timeZone,
    ).toBeNull();
  });

  it("maps optional text fields and defaults missing ones to null", () => {
    const settings = parseStoreSettings([
      { key: "home_page", value: "page:3" },
      { key: "announcement", value: "Sale" },
      { key: "announcement_href", value: "/products" },
      { key: "email_from", value: "hi@shop.test" },
      { key: "email_from_name", value: "Shop" },
      { key: "email_notify_to", value: "owner@shop.test" },
    ]);
    expect(settings).toMatchObject({
      homePage: "page:3",
      announcement: "Sale",
      announcementHref: "/products",
      emailFrom: "hi@shop.test",
      emailFromName: "Shop",
      emailNotifyTo: "owner@shop.test",
    });
  });
});

describe("setFeatureEnabled / setPaymentMethodDisabled", () => {
  it('stores an off toggle as "0" and deletes it when re-enabled', async () => {
    const { db, rows } = mutableDb();
    await setFeatureEnabled(db, "cart_enabled", false);
    expect(rows.get("cart_enabled")).toBe("0");

    await setFeatureEnabled(db, "cart_enabled", true);
    expect(rows.has("cart_enabled")).toBe(false);
  });

  it("adds and removes a disabled payment method from the CSV setting", async () => {
    const { db, rows } = mutableDb();

    await setPaymentMethodDisabled(db, "stripe", true);
    expect(rows.get("payment_methods_disabled")).toBe("stripe");

    await setPaymentMethodDisabled(db, "paypal", true);
    expect(rows.get("payment_methods_disabled")).toBe("stripe,paypal");

    await setPaymentMethodDisabled(db, "stripe", false);
    expect(rows.get("payment_methods_disabled")).toBe("paypal");

    await setPaymentMethodDisabled(db, "paypal", false);
    expect(rows.has("payment_methods_disabled")).toBe(false);
  });

  it("trims an existing list before toggling so entries do not duplicate", async () => {
    const { db, rows } = mutableDb({
      payment_methods_disabled: " stripe , paypal ",
    });
    await setPaymentMethodDisabled(db, "stripe", true);
    expect(rows.get("payment_methods_disabled")).toBe("stripe,paypal");
  });
});
