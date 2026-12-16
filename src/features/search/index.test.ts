import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import type { D1Database } from "@cloudflare/workers-types";
import type { Product } from "../products/db";

const state = vi.hoisted(() => ({
  configProvider: "fts" as "fts" | "vector",
  topK: 5,
  settings: { getSetting: vi.fn() },
  productsDb: {
    getProductsByIds: vi.fn(),
    setRelatedIds: vi.fn(),
    parseRelatedIds: vi.fn((raw: string | null): number[] | null =>
      raw == null ? null : (JSON.parse(raw) as number[]),
    ),
  },
  categoriesDb: { categoriesForProduct: vi.fn() },
  vector: {
    createVectorSearch: vi.fn(),
    embedText: vi.fn(),
    productEmbedText: vi.fn(() => "text"),
    relatedByVector: vi.fn(),
  },
  fts: { createFtsSearch: vi.fn() },
}));

vi.mock("../../config", () => ({
  getConfig: () => ({
    search: {
      provider: state.configProvider,
      embeddingModel: "model-1",
      topK: state.topK,
    },
  }),
}));
vi.mock("../settings/db", () => ({ getSetting: state.settings.getSetting }));
vi.mock("../products/db", () => state.productsDb);
vi.mock("../categories/db", () => state.categoriesDb);
vi.mock("./vector", () => state.vector);
vi.mock("./fts", () => state.fts);

import {
  getRelatedByVector,
  getRelatedStored,
  getSearchProvider,
  indexProduct,
  indexProducts,
  storeRelatedIds,
  unindexProduct,
} from "./index";

const testEnv = env as unknown as {
  DB: unknown;
  AI?: unknown;
  VECTORIZE?: unknown;
};

const originalDev = import.meta.env.DEV;

function setDev(value: boolean) {
  (import.meta.env as { DEV: boolean }).DEV = value;
}

const product = (id: number, related_ids: string | null = null): Product =>
  ({ id, related_ids }) as Product;

const vectorProvider = { search: vi.fn() };
const ftsProvider = { search: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  state.configProvider = "fts";
  state.topK = 5;
  state.settings.getSetting.mockResolvedValue(null);
  state.productsDb.getProductsByIds.mockResolvedValue([]);
  state.productsDb.setRelatedIds.mockResolvedValue(undefined);
  state.categoriesDb.categoriesForProduct.mockResolvedValue([]);
  state.vector.createVectorSearch.mockReturnValue(vectorProvider);
  state.vector.embedText.mockResolvedValue([0.1, 0.2]);
  state.vector.relatedByVector.mockResolvedValue([]);
  state.fts.createFtsSearch.mockReturnValue(ftsProvider);
  vectorProvider.search.mockReset();
  ftsProvider.search.mockReset();
  testEnv.DB = {} as D1Database;
  testEnv.AI = { run: vi.fn() };
  testEnv.VECTORIZE = { upsert: vi.fn(), deleteByIds: vi.fn() };
  setDev(originalDev);
});

afterEach(() => {
  setDev(originalDev);
});

describe("getRelatedStored", () => {
  it("returns null when neighbours were never computed", async () => {
    expect(await getRelatedStored(product(1, null))).toBeNull();
    expect(state.productsDb.getProductsByIds).not.toHaveBeenCalled();
  });

  it("returns empty without querying when the stored list is empty", async () => {
    expect(await getRelatedStored(product(1, "[]"))).toEqual([]);
    expect(state.productsDb.getProductsByIds).not.toHaveBeenCalled();
  });

  it("preserves stored order, drops missing rows, and limits the lookup", async () => {
    const p1 = product(1);
    const p2 = product(2);
    state.productsDb.getProductsByIds.mockResolvedValue([p1, p2]);

    const result = await getRelatedStored(product(9, "[2,3,1]"), 2, true);

    expect(state.productsDb.getProductsByIds).toHaveBeenCalledWith(
      testEnv.DB,
      [2, 3],
      { publicOnly: true },
    );
    expect(result).toEqual([p2, p1]);
  });
});

describe("getSearchProvider", () => {
  it("returns FTS when the runtime setting selects fts", async () => {
    state.settings.getSetting.mockResolvedValue("fts");
    const provider = await getSearchProvider();
    expect(provider).toBe(ftsProvider);
    expect(state.fts.createFtsSearch).toHaveBeenCalledWith(testEnv.DB);
    expect(state.vector.createVectorSearch).not.toHaveBeenCalled();
  });

  it("falls back to the build-time provider when the setting is unset or unreadable", async () => {
    state.settings.getSetting.mockRejectedValue(new Error("no table"));
    state.configProvider = "fts";
    expect(await getSearchProvider()).toBe(ftsProvider);
  });

  it("falls back to FTS when vector is selected but the bindings are absent", async () => {
    state.settings.getSetting.mockResolvedValue("vector");
    testEnv.AI = undefined;
    expect(await getSearchProvider()).toBe(ftsProvider);
    testEnv.AI = { run: vi.fn() };
    testEnv.VECTORIZE = undefined;
    expect(await getSearchProvider()).toBe(ftsProvider);
  });

  it("falls back to FTS in dev even with vector selected and bound", async () => {
    state.settings.getSetting.mockResolvedValue("vector");
    setDev(true);
    expect(await getSearchProvider()).toBe(ftsProvider);
  });

  it("returns a hybrid provider when vector is ready", async () => {
    state.settings.getSetting.mockResolvedValue("vector");
    setDev(false);
    state.topK = 5;
    const provider = await getSearchProvider();
    expect(provider).not.toBe(ftsProvider);
    expect(state.vector.createVectorSearch).toHaveBeenCalledWith(
      expect.objectContaining({
        db: testEnv.DB,
        ai: testEnv.AI,
        index: testEnv.VECTORIZE,
        model: "model-1",
        topK: 5,
      }),
    );
  });
});

describe("hybrid search", () => {
  async function hybrid() {
    state.settings.getSetting.mockResolvedValue("vector");
    setDev(false);
    return getSearchProvider();
  }

  it("merges semantic results first then keyword results with adjusted pagination", async () => {
    const s1 = product(1);
    const s2 = product(2);
    const f1 = product(3);
    vectorProvider.search.mockResolvedValue({
      products: [s1, s2],
      total: 2,
      correctedTo: null,
    });
    ftsProvider.search.mockResolvedValue({
      products: [f1],
      total: 4,
      correctedTo: "ignored-because-semantic-hit",
    });
    const provider = await hybrid();

    const result = await provider.search("tee", {
      limit: 3,
      offset: 1,
      excludeIds: [9],
    });

    expect(vectorProvider.search).toHaveBeenCalledWith("tee", {
      limit: 5,
      excludeIds: [9],
    });
    // semantic page is rows [1..2] sliced at offset 1 → [s2], remaining limit 2;
    // FTS starts at offset 0 (offset - semantic.length = -1 → clamped 0).
    expect(ftsProvider.search).toHaveBeenCalledWith("tee", {
      limit: 2,
      offset: 0,
      excludeIds: [9, 1, 2],
    });
    expect(result).toEqual({
      products: [s2, f1],
      total: 6,
      correctedTo: null,
    });
  });

  it("passes a corrected query through when semantic returned nothing", async () => {
    vectorProvider.search.mockResolvedValue({
      products: [],
      total: 0,
      correctedTo: null,
    });
    ftsProvider.search.mockResolvedValue({
      products: [product(4)],
      total: 1,
      correctedTo: "leather",
    });
    const provider = await hybrid();

    const result = await provider.search("leathe");

    expect(ftsProvider.search).toHaveBeenCalledWith("leathe", {
      limit: 50,
      offset: 0,
      excludeIds: [],
    });
    expect(result).toEqual({
      products: [product(4)],
      total: 1,
      correctedTo: "leather",
    });
  });

  it("advances the FTS offset when the page starts past the semantic set", async () => {
    vectorProvider.search.mockResolvedValue({
      products: [product(1), product(2)],
      total: 2,
      correctedTo: null,
    });
    ftsProvider.search.mockResolvedValue({
      products: [product(5)],
      total: 10,
      correctedTo: null,
    });
    const provider = await hybrid();

    await provider.search("tee", { limit: 4, offset: 3 });

    expect(ftsProvider.search).toHaveBeenCalledWith("tee", {
      limit: 4,
      offset: 1,
      excludeIds: [1, 2],
    });
  });

  it("degrades to FTS-only when the vector search throws", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    vectorProvider.search.mockRejectedValue(new Error("vectorize down"));
    ftsProvider.search.mockResolvedValue({
      products: [product(6)],
      total: 1,
      correctedTo: null,
    });
    const provider = await hybrid();

    const result = await provider.search("tee");

    expect(result).toEqual({
      products: [product(6)],
      total: 1,
      correctedTo: null,
    });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("vector-backed helpers", () => {
  it("getRelatedByVector returns empty when vector is not ready", async () => {
    state.settings.getSetting.mockResolvedValue("fts");
    expect(await getRelatedByVector(1)).toEqual([]);
    expect(state.vector.relatedByVector).not.toHaveBeenCalled();
  });

  it("getRelatedByVector returns neighbours and swallows Vectorize errors", async () => {
    state.settings.getSetting.mockResolvedValue("vector");
    setDev(false);
    const related = [product(2)];
    state.vector.relatedByVector.mockResolvedValueOnce(related);
    expect(await getRelatedByVector(1, 3)).toEqual(related);
    expect(state.vector.relatedByVector).toHaveBeenCalledWith(
      testEnv.VECTORIZE,
      testEnv.DB,
      1,
      3,
    );

    state.vector.relatedByVector.mockRejectedValueOnce(new Error("hiccup"));
    expect(await getRelatedByVector(1)).toEqual([]);
  });

  it("storeRelatedIds is a no-op when not ready and persists ids when ready", async () => {
    state.settings.getSetting.mockResolvedValue("fts");
    await storeRelatedIds(1);
    expect(state.productsDb.setRelatedIds).not.toHaveBeenCalled();

    state.settings.getSetting.mockResolvedValue("vector");
    setDev(false);
    state.vector.relatedByVector.mockResolvedValue([product(7), product(8)]);
    await storeRelatedIds(1, 2);
    expect(state.productsDb.setRelatedIds).toHaveBeenCalledWith(
      testEnv.DB,
      1,
      [7, 8],
    );
  });

  it("indexProduct embeds, upserts, and refreshes neighbours when ready", async () => {
    state.settings.getSetting.mockResolvedValue("vector");
    setDev(false);
    state.categoriesDb.categoriesForProduct.mockResolvedValue([
      { name: "Hats" },
    ]);
    state.vector.relatedByVector.mockResolvedValue([product(2)]);

    await indexProduct(product(1));

    expect(state.vector.productEmbedText).toHaveBeenCalledWith(product(1), [
      "Hats",
    ]);
    expect(state.vector.embedText).toHaveBeenCalledWith(
      testEnv.AI,
      "model-1",
      "text",
    );
    expect(
      (testEnv.VECTORIZE as { upsert: ReturnType<typeof vi.fn> }).upsert,
    ).toHaveBeenCalledWith([{ id: "1", values: [0.1, 0.2] }]);
    expect(state.productsDb.setRelatedIds).toHaveBeenCalledWith(
      testEnv.DB,
      1,
      [2],
    );
  });

  it("indexProduct and unindexProduct are no-ops when vector is not ready", async () => {
    state.settings.getSetting.mockResolvedValue("fts");
    await indexProduct(product(1));
    await unindexProduct(1);
    expect(state.vector.embedText).not.toHaveBeenCalled();
    expect(
      (testEnv.VECTORIZE as { upsert: ReturnType<typeof vi.fn> }).upsert,
    ).not.toHaveBeenCalled();
    expect(
      (testEnv.VECTORIZE as { deleteByIds: ReturnType<typeof vi.fn> })
        .deleteByIds,
    ).not.toHaveBeenCalled();
  });

  it("indexProducts returns 0 when empty or not ready, else upserts every vector", async () => {
    state.settings.getSetting.mockResolvedValue("vector");
    setDev(false);
    expect(await indexProducts([])).toBe(0);

    expect(await indexProducts([product(1), product(2)])).toBe(2);
    expect(
      (testEnv.VECTORIZE as { upsert: ReturnType<typeof vi.fn> }).upsert,
    ).toHaveBeenCalledWith([
      { id: "1", values: [0.1, 0.2] },
      { id: "2", values: [0.1, 0.2] },
    ]);
  });
});
