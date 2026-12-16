import { describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import { rememberStoreUrl } from "./outbox";

describe("rememberStoreUrl", () => {
  it("ignores origins that are not http(s) URLs", async () => {
    const fake = createFakeD1();
    await rememberStoreUrl(fake.db, "not-a-url");
    await rememberStoreUrl(fake.db, "ftp://shop.test");
    expect(
      await fake.db
        .prepare("SELECT value FROM settings WHERE key = 'store_url'")
        .first<{ value: string }>(),
    ).toBeNull();
    fake.close();
  });

  it("records the origin once and skips rewriting the same value", async () => {
    const fake = createFakeD1();
    await rememberStoreUrl(fake.db, "https://shop.test");
    expect(
      await fake.db
        .prepare("SELECT value FROM settings WHERE key = 'store_url'")
        .first<{ value: string }>(),
    ).toEqual({ value: "https://shop.test" });

    // Force an old updated_at to prove an unchanged URL does not write.
    await fake.db
      .prepare(
        "UPDATE settings SET updated_at = '2026-01-01 00:00:00' WHERE key = 'store_url'",
      )
      .run();
    await rememberStoreUrl(fake.db, "https://shop.test");
    expect(
      await fake.db
        .prepare("SELECT updated_at FROM settings WHERE key = 'store_url'")
        .first<{ updated_at: string }>(),
    ).toEqual({ updated_at: "2026-01-01 00:00:00" });

    await rememberStoreUrl(fake.db, "https://new.shop.test");
    expect(
      await fake.db
        .prepare("SELECT value FROM settings WHERE key = 'store_url'")
        .first<{ value: string }>(),
    ).toEqual({ value: "https://new.shop.test" });
    fake.close();
  });

  it("swallows and logs database errors so bookkeeping never breaks delivery", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const failingDb = {
      prepare: () => {
        throw new Error("D1 down");
      },
    } as never;
    await expect(
      rememberStoreUrl(failingDb, "https://shop.test"),
    ).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
