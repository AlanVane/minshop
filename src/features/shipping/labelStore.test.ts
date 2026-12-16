import { describe, expect, it } from "vitest";
import {
  isPurchaseStale,
  PURCHASE_LEASE_SECONDS,
  type LabelRecord,
} from "./labelStore";

const record = (
  overrides: Partial<Pick<LabelRecord, "status" | "updated_at">> = {},
): Pick<LabelRecord, "status" | "updated_at"> => ({
  status: "purchasing",
  // SQLite datetime('now') format: "YYYY-MM-DD HH:MM:SS" (UTC).
  updated_at: sqliteNow(),
  ...overrides,
});

function sqliteNow(offsetSeconds = 0): string {
  const d = new Date(Date.now() + offsetSeconds * 1000);
  return d.toISOString().slice(0, 19).replace("T", " ");
}

describe("isPurchaseStale", () => {
  it("is false for any non-purchasing status", () => {
    for (const status of ["quoted", "purchased", "failed", "uncertain"] as const) {
      expect(isPurchaseStale(record({ status }))).toBe(false);
    }
    // Even a row with an unparseable timestamp is not stale unless purchasing.
    expect(isPurchaseStale({ status: "purchased", updated_at: "garbage" })).toBe(
      false,
    );
  });

  it("is false for a fresh purchasing lease", () => {
    expect(isPurchaseStale(record({ updated_at: sqliteNow(-10) }))).toBe(false);
  });

  it("is true once the lease reaches the exact threshold", () => {
    const fmt = (ms: number) =>
      new Date(ms).toISOString().slice(0, 19).replace("T", " ");
    const boundary = fmt(Date.now() - PURCHASE_LEASE_SECONDS * 1000);
    expect(isPurchaseStale(record({ updated_at: boundary }))).toBe(true);
    const justBefore = fmt(Date.now() - PURCHASE_LEASE_SECONDS * 1000 + 2000);
    expect(isPurchaseStale(record({ updated_at: justBefore }))).toBe(false);
  });

  it("treats an unparseable updated_at on a purchasing row as stale", () => {
    expect(
      isPurchaseStale({ status: "purchasing", updated_at: "not a date" }),
    ).toBe(true);
  });
});
