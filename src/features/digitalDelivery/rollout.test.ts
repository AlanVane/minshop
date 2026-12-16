import { describe, expect, it } from "vitest";
import {
  DIGITAL_DELIVERY_RELEASE,
  attachmentActive,
  entitlementWriterActive,
  lifecycleActive,
  type DigitalDeliveryRelease,
} from "./rollout.ts";

const releases: DigitalDeliveryRelease[] = [1, 2, 3, 4];

describe("digital delivery rollout", () => {
  it("current release is 4 (attachment is live)", () => {
    expect(DIGITAL_DELIVERY_RELEASE).toBe(4);
    expect(lifecycleActive()).toBe(true);
    expect(entitlementWriterActive()).toBe(true);
    expect(attachmentActive()).toBe(true);
  });

  it.each(releases)("release %i gates lifecycle from 2", (release) => {
    expect(lifecycleActive(release)).toBe(release >= 2);
  });

  it.each(releases)(
    "release %i gates entitlement writing from 3",
    (release) => {
      expect(entitlementWriterActive(release)).toBe(release >= 3);
    },
  );

  it.each(releases)("release %i gates attachment from 4", (release) => {
    expect(attachmentActive(release)).toBe(release >= 4);
  });
});
