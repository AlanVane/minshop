import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const testEnv = vi.hoisted(() => ({} as Record<string, string | undefined>));
vi.mock("cloudflare:workers", () => ({ env: testEnv }));

beforeEach(() => {
  vi.resetModules();
  vi.doUnmock("./store.config");
  delete testEnv.STORE_NAME;
  delete testEnv.TIME_ZONE;
  delete testEnv.IMAGE_BASE_URL;
  delete testEnv.SEARCH_PROVIDER;
});

afterEach(() => {
  vi.doUnmock("./store.config");
  vi.restoreAllMocks();
});

describe("getConfig defaults", () => {
  it("returns the upstream defaults when no env or store overrides are present", async () => {
    const { getConfig } = await import("./config");
    const cfg = getConfig();
    expect(cfg).toMatchObject({
      storeName: "My Shop",
      currency: "usd",
      locale: "en",
      timeZone: "UTC",
      features: { accounts: false },
      images: { optimizeOnUpload: false, maxWidth: 1000, baseUrl: "" },
      orderNumber: { offset: 1000, step: 1, randomStep: 0 },
      discounts: { enabled: true },
      tax: { enabled: false },
      turnstile: { enabled: false },
      search: {
        provider: "fts",
        embeddingModel: "@cf/baai/bge-base-en-v1.5",
        topK: 20,
      },
      payments: {
        provider: "stripe",
        lightning: {
          backend: "phoenixd",
          invoiceExpiryMinutes: 15,
          rateUrl: "https://api.coinbase.com/v2/prices/BTC-{currency}/spot",
        },
      },
      email: {
        enabled: true,
        provider: "resend",
        from: "onboarding@resend.dev",
        fromName: "My Shop",
        notifyTo: "",
      },
    });
    expect(cfg.shipping).toMatchObject({
      enabled: true,
      zones: [
        {
          countries: ["US"],
          freeOverCents: 5000,
        },
      ],
    });
    expect(cfg.shipping.zones[0]?.rates.map((r) => r.label)).toEqual([
      "Standard",
      "Express",
    ]);
    // Cached per module instance.
    expect(getConfig()).toBe(cfg);
  });

  it("honors deployment env vars", async () => {
    testEnv.STORE_NAME = "Env Shop";
    testEnv.TIME_ZONE = "Europe/London";
    testEnv.IMAGE_BASE_URL = "https://img.example.com///";
    testEnv.SEARCH_PROVIDER = "vector";
    const { getConfig } = await import("./config");
    const cfg = getConfig();
    expect(cfg.storeName).toBe("Env Shop");
    expect(cfg.timeZone).toBe("Europe/London");
    expect(cfg.images.baseUrl).toBe("https://img.example.com");
    expect(cfg.search.provider).toBe("vector");
    expect(cfg.email.fromName).toBe("Env Shop");
  });
});

describe("deep merge of store.config.ts overrides", () => {
  it("recursively merges nested objects, replaces arrays, and ignores undefined", async () => {
    vi.doMock("./store.config", () => ({
      storeOverrides: {
        storeName: "Override Shop",
        locale: "pl",
        images: { maxWidth: 1200, optimizeOnUpload: undefined },
        orderNumber: { step: 3 },
        shipping: { enabled: false, zones: [] },
        search: { topK: 10 },
      },
    }));
    const { getConfig } = await import("./config");
    const cfg = getConfig();
    expect(cfg.storeName).toBe("Override Shop");
    expect(cfg.locale).toBe("pl");
    expect(cfg.images).toEqual({
      optimizeOnUpload: false,
      maxWidth: 1200,
      baseUrl: "",
    });
    expect(cfg.orderNumber).toEqual({ offset: 1000, step: 3, randomStep: 0 });
    // Arrays are replaced wholesale, not merged element-by-element.
    expect(cfg.shipping).toEqual({ enabled: false, zones: [] });
    expect(cfg.search.topK).toBe(10);
    expect(cfg.search.provider).toBe("fts");
  });

  it("store overrides win over env values", async () => {
    testEnv.STORE_NAME = "Env Shop";
    vi.doMock("./store.config", () => ({
      storeOverrides: { storeName: "Override Shop" },
    }));
    const { getConfig } = await import("./config");
    expect(getConfig().storeName).toBe("Override Shop");
  });
});

describe("formatPrice and storeIntl", () => {
  it("formats using the store currency and locale by default", async () => {
    const { formatPrice, storeIntl } = await import("./config");
    expect(storeIntl()).toBe("en-US");
    expect(formatPrice(1999)).toBe("$19.99");
    expect(formatPrice(1999, "GBP")).toBe("£19.99");
    expect(formatPrice(1500, "JPY")).toBe("¥1,500");
    expect(formatPrice(14900, "PLN", "pl-PL")).toContain("149,00");
  });

  it("uses a non-English store locale for default formatting", async () => {
    vi.doMock("./store.config", () => ({
      storeOverrides: { locale: "pl" },
    }));
    const { formatPrice, storeIntl } = await import("./config");
    expect(storeIntl()).toBe("pl-PL");
    expect(formatPrice(14900, "PLN")).toContain("149,00");
  });
});

describe("formatDate", () => {
  it("returns empty for null/undefined/empty input", async () => {
    const { formatDate } = await import("./config");
    expect(formatDate(null)).toBe("");
    expect(formatDate(undefined)).toBe("");
    expect(formatDate("")).toBe("");
  });

  it("parses SQLite UTC timestamps and ISO strings with zone markers", async () => {
    const { formatDate } = await import("./config");
    const opts: Intl.DateTimeFormatOptions = {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    };
    expect(formatDate("2026-01-02 03:04:05", opts, "UTC", "en-US")).toContain(
      "03:04",
    );
    expect(formatDate("2026-01-02T03:04:05Z", opts, "UTC", "en-US")).toBe(
      formatDate("2026-01-02 03:04:05", opts, "UTC", "en-US"),
    );
    // SQLite timestamps are UTC, so a west-coast zone shifts the previous day.
    const la = formatDate(
      "2026-01-02 03:04:05",
      opts,
      "America/Los_Angeles",
      "en-US",
    );
    expect(la).toContain("01/01/2026");
    expect(la).toContain("19:04");
  });

  it("returns unparseable values verbatim", async () => {
    const { formatDate } = await import("./config");
    expect(formatDate("not a date", {}, "UTC", "en-US")).toBe("not a date");
  });

  it("falls back to UTC when the configured time zone is invalid", async () => {
    const { formatDate } = await import("./config");
    const opts: Intl.DateTimeFormatOptions = {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    };
    const utc = formatDate("2026-01-02 03:04:05", opts, "UTC", "en-US");
    expect(formatDate("2026-01-02 03:04:05", opts, "Bogus/Zone", "en-US")).toBe(
      utc,
    );
  });

  it("uses the configured default time zone and locale", async () => {
    testEnv.TIME_ZONE = "UTC";
    const { formatDate } = await import("./config");
    expect(formatDate("2026-01-02 03:04:05")).toContain("2026");
  });
});
