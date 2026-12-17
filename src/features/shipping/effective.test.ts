import { describe, it, expect, vi, beforeEach } from "vitest";
import { shippingFor } from "./effective";
import type { ShippingConfig } from "./calculator";

vi.mock("../../config", () => ({
  getConfig: vi.fn(),
}));

import { getConfig } from "../../config";

describe("shippingFor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns build-time config when runtime document is absent and build-time is valid", () => {
    const validConfig: ShippingConfig = {
      enabled: true,
      zones: [
        {
          countries: ["GB"],
          rates: [{ label: "Standard", amountCents: 500 }],
          freeOverCents: null,
        },
      ],
    };
    vi.mocked(getConfig).mockReturnValue({ shipping: validConfig } as any);

    const result = shippingFor(undefined);
    expect(result.source).toBe("build-time");
    expect(result.config.enabled).toBe(true);
    expect(result.config.zones).toHaveLength(1);
    expect(result.issue).toBeNull();
  });

  it("fails closed when build-time config is invalid", () => {
    const invalidConfig: ShippingConfig = {
      enabled: true,
      zones: [
        {
          countries: ["GB", "GB"], // duplicate country
          rates: [{ label: "Standard", amountCents: 500 }],
          freeOverCents: null,
        },
      ],
    };
    vi.mocked(getConfig).mockReturnValue({ shipping: invalidConfig } as any);

    const result = shippingFor(undefined);
    expect(result.source).toBe("build-time");
    expect(result.config.enabled).toBe(true);
    expect(result.config.zones).toEqual([]);
    expect(result.issue).toMatchObject({ source: "build-time" });
    expect(result.issue?.reason).toBeTruthy();
  });

  it("returns runtime config when document is valid", () => {
    const buildTimeConfig: ShippingConfig = {
      enabled: true,
      zones: [
        {
          countries: ["GB"],
          rates: [{ label: "Std", amountCents: 500 }],
          freeOverCents: null,
        },
      ],
    };
    vi.mocked(getConfig).mockReturnValue({ shipping: buildTimeConfig } as any);

    const settings = {
      shippingConfig: {
        status: "valid" as const,
        config: {
          schema: 5,
          revision: 1,
          enabled: false,
          packageWeightGrams: 0,
          zones: [
            {
              name: "UK",
              countries: ["GB"],
              rates: [
                {
                  label: "Next Day",
                  pricing: { type: "flat" as const, amountCents: 1000 },
                },
              ],
              freeOverCents: null,
            },
          ],
        },
      },
    } as any;

    const result = shippingFor(settings);
    expect(result.source).toBe("admin");
    expect(result.config.enabled).toBe(false);
    expect(result.config.zones).toHaveLength(1);
    expect(result.issue).toBeNull();
  });

  it("fails closed when runtime document is invalid", () => {
    const buildTimeConfig: ShippingConfig = {
      enabled: true,
      zones: [
        {
          countries: ["GB"],
          rates: [{ label: "Std", amountCents: 500 }],
          freeOverCents: null,
        },
      ],
    };
    vi.mocked(getConfig).mockReturnValue({ shipping: buildTimeConfig } as any);

    const settings = {
      shippingConfig: {
        status: "invalid" as const,
        raw: '{"schema":999}',
        error: "Unsupported schema version",
      },
    } as any;

    const result = shippingFor(settings);
    expect(result.source).toBe("admin");
    expect(result.config.enabled).toBe(true);
    expect(result.config.zones).toEqual([]);
    expect(result.issue).toMatchObject({ source: "admin" });
    expect(result.issue?.reason).toBe("Unsupported schema version");
  });

  it("applies legacy shipping_enabled override when build-time config is valid and document is absent", () => {
    const buildTimeConfig: ShippingConfig = {
      enabled: true,
      zones: [
        {
          countries: ["GB"],
          rates: [{ label: "Std", amountCents: 500 }],
          freeOverCents: null,
        },
      ],
    };
    vi.mocked(getConfig).mockReturnValue({ shipping: buildTimeConfig } as any);

    const result = shippingFor({ shippingEnabled: false } as any);
    expect(result.source).toBe("build-time");
    expect(result.config.enabled).toBe(false);
    expect(result.issue).toBeNull();
  });

  it("memoizes build-time validation and logs each invalid reason once", () => {
    const invalidConfig: ShippingConfig = {
      enabled: true,
      zones: [
        {
          countries: ["GB"],
          rates: [{ label: "Bad", amountCents: -1 }],
          freeOverCents: null,
        },
      ],
    };
    vi.mocked(getConfig).mockReturnValue({ shipping: invalidConfig } as any);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(shippingFor(undefined).issue).not.toBeNull();
      expect(shippingFor(undefined).issue).not.toBeNull();
      expect(
        log.mock.calls.filter((c) =>
          String(c[0]).includes("shipping_config_invalid"),
        ),
      ).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  });
});
