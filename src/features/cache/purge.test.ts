import { describe, expect, it, vi } from "vitest";
import {
  purgeCacheTags,
  purgeEntireCache,
  purgeProductCache,
  purgeStockProductCache,
  type CachePurger,
} from "./purge";

const result = (success: boolean): CachePurgeResult => ({
  success,
  errors: success ? [] : [{ code: 429, message: "rate limited" }],
});

describe("Workers cache purge", () => {
  it("purges normalized tags once on success", async () => {
    const purge = vi.fn(async () => result(true));
    await purgeCacheTags(["shell", "catalog", "shell"], { purge });
    expect(purge).toHaveBeenCalledOnce();
    expect(purge).toHaveBeenCalledWith({ tags: ["catalog", "shell"] });
  });

  it("falls back to purge-everything after a rejected tag purge", async () => {
    const purge = vi
      .fn<CachePurger["purge"]>()
      .mockResolvedValueOnce(result(false))
      .mockResolvedValueOnce(result(true));
    await purgeCacheTags(["catalog"], { purge });
    expect(purge.mock.calls).toEqual([
      [{ tags: ["catalog"] }],
      [{ purgeEverything: true }],
    ]);
  });

  it("logs and resolves when both purge attempts fail so admin redirects still run", async () => {
    const purge = vi.fn(async () => result(false));
    await expect(
      purgeCacheTags(["catalog"], { purge }),
    ).resolves.toBeUndefined();
    expect(purge).toHaveBeenCalledTimes(2);
  });

  it("purges only the affected product tags", async () => {
    const purge = vi.fn(async () => result(true));
    await purgeProductCache(["prod_z", "prod_a", "prod_z"], { purge });
    expect(purge).toHaveBeenCalledWith({
      tags: ["product:prod_a", "product:prod_z"],
    });
  });

  it("purges the complete entrypoint cache for a deployment", async () => {
    const purge = vi.fn(async () => result(true));
    await purgeEntireCache({ purge });
    expect(purge).toHaveBeenCalledOnce();
    expect(purge).toHaveBeenCalledWith({ purgeEverything: true });
  });

  it("fails a deployment purge when Cloudflare rejects it", async () => {
    const purge = vi.fn(async () => result(false));
    await expect(purgeEntireCache({ purge })).rejects.toThrow(
      "could not be purged",
    );
    expect(purge).toHaveBeenCalledOnce();
  });

  it("does not turn a rate-limited stock transition into purge-everything", async () => {
    const purge = vi.fn(async () => result(false));
    await expect(
      purgeStockProductCache(["prod_a"], { purge }),
    ).resolves.toBeUndefined();
    expect(purge).toHaveBeenCalledOnce();
    expect(purge).toHaveBeenCalledWith({ tags: ["product:prod_a"] });
  });

  it("skips empty tag sets without calling the purger", async () => {
    const purge = vi.fn(async () => result(true));
    await purgeCacheTags([], { purge });
    await purgeStockProductCache([], { purge });
    expect(purge).not.toHaveBeenCalled();
  });

  it("returns when the stock tag purge succeeds", async () => {
    const purge = vi.fn(async () => result(true));
    await purgeStockProductCache(["prod_a"], { purge });
    expect(purge).toHaveBeenCalledOnce();
  });

  it("logs both Error and non-Error rejections for tag, fallback, stock, and deployment purges", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const tagError = vi
        .fn<CachePurger["purge"]>()
        .mockRejectedValueOnce(new Error("tag down"))
        .mockResolvedValueOnce(result(true));
      await purgeCacheTags(["catalog"], { purge: tagError });
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('"mode":"tags"'),
      );

      const tagString = vi
        .fn<CachePurger["purge"]>()
        .mockRejectedValueOnce("tag down")
        .mockRejectedValueOnce("fallback down");
      await purgeCacheTags(["catalog"], { purge: tagString });
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('"mode":"everything"'),
      );

      const fallbackError = vi
        .fn<CachePurger["purge"]>()
        .mockResolvedValueOnce(result(false))
        .mockRejectedValueOnce(new Error("fallback down"));
      await purgeCacheTags(["catalog"], { purge: fallbackError });

      const stockError = vi
        .fn<CachePurger["purge"]>()
        .mockRejectedValueOnce(new Error("stock down"));
      await purgeStockProductCache(["prod_b"], { purge: stockError });
      const stockString = vi
        .fn<CachePurger["purge"]>()
        .mockRejectedValueOnce("stock down");
      await purgeStockProductCache(["prod_c"], { purge: stockString });
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('"mode":"stock-tags"'),
      );

      await expect(
        purgeEntireCache({
          purge: vi
            .fn<CachePurger["purge"]>()
            .mockRejectedValueOnce(new Error("deploy down")),
        }),
      ).rejects.toThrow("could not be purged");
      await expect(
        purgeEntireCache({
          purge: vi
            .fn<CachePurger["purge"]>()
            .mockRejectedValueOnce("deploy down"),
        }),
      ).rejects.toThrow("could not be purged");
    } finally {
      log.mockRestore();
    }
  });
});
