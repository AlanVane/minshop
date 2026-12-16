import { describe, expect, it } from "vitest";
import type { I18n } from "../../i18n/core";
import { CARRIERS, carrierName, trackingUrl } from "./tracking";

const i18n = {
  t: (key: string) => `<${key}>`,
  th: (key: string) => `<${key}>`,
  intl: undefined,
} as unknown as I18n;

describe("carrierName", () => {
  it("returns brand names for known carriers", () => {
    expect(carrierName("royal_mail")).toBe("Royal Mail");
    expect(carrierName("usps")).toBe("USPS");
    expect(carrierName("evri")).toBe("Evri");
  });

  it('translates the "other" catch-all', () => {
    expect(carrierName("other", i18n)).toBe("<order.carrier.other>");
    expect(carrierName("other")).toBe("Other");
  });

  it("returns an unknown code as-is and null as an em dash", () => {
    expect(carrierName("pigeon")).toBe("pigeon");
    expect(carrierName(null)).toBe("—");
  });
});

describe("trackingUrl", () => {
  it.each([
    ["usps", "https://tools.usps.com/go/TrackConfirmAction?tLabels="],
    ["ups", "https://www.ups.com/track?tracknum="],
    ["fedex", "https://www.fedex.com/fedextrack/?trknbr="],
    ["dhl", "https://www.dhl.com/en/express/tracking.html?AWB="],
    [
      "royal_mail",
      "https://www.royalmail.com/track-your-item#/tracking-results/",
    ],
    ["dpd", "https://www.dpd.co.uk/apps/tracking/?parcel="],
    ["evri", "https://www.evri.com/track/parcel/"],
    [
      "tnt",
      "https://www.tnt.com/express/en_gb/site/tracking.html?searchType=con&cons=",
    ],
  ])("builds the %s URL", (carrier, prefix) => {
    expect(trackingUrl(carrier, "AB123")).toBe(`${prefix}AB123`);
  });

  it("URL-encodes the tracking number", () => {
    expect(trackingUrl("ups", "1Z 999/abc")).toBe(
      "https://www.ups.com/track?tracknum=1Z%20999%2Fabc",
    );
  });

  it("returns null for other, unknown, or missing inputs", () => {
    expect(trackingUrl("other", "AB123")).toBeNull();
    expect(trackingUrl("pigeon", "AB123")).toBeNull();
    expect(trackingUrl("usps", null)).toBeNull();
    expect(trackingUrl(null, "AB123")).toBeNull();
  });

  it('every supported carrier except "other" has a URL', () => {
    for (const c of CARRIERS) {
      const url = trackingUrl(c.code, "AB123");
      if (c.code === "other") expect(url).toBeNull();
      else expect(url).toBeTruthy();
    }
  });
});
