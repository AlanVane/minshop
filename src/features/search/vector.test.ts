import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Ai, D1Database, VectorizeIndex } from "@cloudflare/workers-types";
import {
  embedText,
  productEmbedText,
  selectRelatedIds,
  mergeSearchResults,
  createVectorSearch,
  relatedByVector,
} from "./vector";
import type { Product } from "../products/db";

const productsDb = vi.hoisted(() => ({ getProductsByIds: vi.fn() }));
vi.mock("../products/db", () => ({
  getProductsByIds: productsDb.getProductsByIds,
}));

const fakeAi = (data: unknown): Ai =>
  ({ run: async () => ({ data }) }) as unknown as Ai;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("embedText", () => {
  it("returns the first vector from the AI response", async () => {
    expect(
      await embedText(fakeAi([[0.1, 0.2, 0.3]]), "model", "hello"),
    ).toEqual([0.1, 0.2, 0.3]);
  });

  it("throws on an empty/missing response", async () => {
    await expect(embedText(fakeAi([]), "m", "x")).rejects.toThrow();
    await expect(embedText(fakeAi([[]]), "m", "x")).rejects.toThrow();
    await expect(embedText(fakeAi(undefined), "m", "x")).rejects.toThrow();
  });
});

describe("productEmbedText", () => {
  it("combines name + description", () => {
    expect(
      productEmbedText({ name: "Mug", description: "Ceramic, 12oz" }),
    ).toBe("Mug\nCeramic, 12oz");
  });
  it("uses name only when there is no description", () => {
    expect(productEmbedText({ name: "Mug", description: null })).toBe("Mug");
  });
  it("appends a category line when category names are given", () => {
    expect(
      productEmbedText({ name: "Mug", description: "Ceramic" }, [
        "Kitchen",
        "Drinkware",
      ]),
    ).toBe("Mug\nCeramic\nCategories: Kitchen, Drinkware");
  });
  it("skips the category line when none are given", () => {
    expect(productEmbedText({ name: "Mug", description: "Ceramic" }, [])).toBe(
      "Mug\nCeramic",
    );
  });
});

describe('selectRelatedIds (vector "you may also like")', () => {
  it("excludes the source product and caps at the limit", () => {
    const matches = [{ id: "5" }, { id: "3" }, { id: "9" }, { id: "2" }];
    expect(selectRelatedIds(matches, 5, 2)).toEqual([3, 9]);
  });
  it("drops non-integer ids", () => {
    expect(selectRelatedIds([{ id: "x" }, { id: "7" }], 1, 5)).toEqual([7]);
  });
  it("returns [] when only the source matches", () => {
    expect(selectRelatedIds([{ id: "4" }], 4, 4)).toEqual([]);
  });
});

describe("mergeSearchResults (hybrid semantic + FTS)", () => {
  const prod = (id: number) => ({ id }) as unknown as Product;

  it("puts semantic matches first, then appends FTS extras (deduped)", () => {
    const r = mergeSearchResults(
      { products: [prod(1), prod(2)], total: 2, correctedTo: null },
      { products: [prod(2), prod(3)], total: 2, correctedTo: null },
    );
    expect(r.products.map((p) => p.id)).toEqual([1, 2, 3]);
    expect(r.total).toBe(3);
    expect(r.correctedTo).toBeNull();
  });

  it('surfaces the FTS typo correction only when semantic found nothing ("leathe" rescue)', () => {
    const r = mergeSearchResults(
      { products: [], total: 0, correctedTo: null },
      { products: [prod(5)], total: 1, correctedTo: "leather" },
    );
    expect(r.products.map((p) => p.id)).toEqual([5]);
    expect(r.correctedTo).toBe("leather");
  });

  it("hides the correction when semantic already matched", () => {
    const r = mergeSearchResults(
      { products: [prod(1)], total: 1, correctedTo: null },
      { products: [prod(2)], total: 1, correctedTo: "leather" },
    );
    expect(r.products.map((p) => p.id)).toEqual([1, 2]);
    expect(r.correctedTo).toBeNull();
  });
});

describe("createVectorSearch", () => {
  const prod = (id: number) => ({ id }) as unknown as Product;
  const deps = (query = vi.fn()) => {
    const run = vi.fn(async () => ({ data: [[0.1, 0.2]] }));
    const ai = { run } as unknown as Ai;
    const index = { query } as unknown as VectorizeIndex;
    return {
      db: {} as D1Database,
      ai,
      index,
      model: "bge-model",
      topK: 5,
      run,
      query,
    };
  };

  it("returns empty for a blank query without embedding or querying", async () => {
    const d = deps();
    const provider = createVectorSearch(d);
    expect(await provider.search("   ")).toEqual({
      products: [],
      total: 0,
      correctedTo: null,
    });
    expect(d.run).not.toHaveBeenCalled();
    expect(d.query).not.toHaveBeenCalled();
    expect(productsDb.getProductsByIds).not.toHaveBeenCalled();
  });

  it("embeds with the query instruction, filters low-score/non-integer/excluded matches, and preserves order", async () => {
    const d = deps(
      vi.fn(async () => ({
        matches: [
          { id: "10", score: 0.9 },
          { id: "11", score: 0.49 },
          { id: "8" },
          { id: "x", score: 0.9 },
          { id: "7", score: 0.5 },
          { id: "6", score: 0.7 },
        ],
      })),
    );
    productsDb.getProductsByIds.mockResolvedValue([prod(7), prod(6)]);
    const provider = createVectorSearch(d);

    const result = await provider.search("  blue   mug ", {
      excludeIds: [10],
      publicOnly: true,
    });

    expect(d.run).toHaveBeenCalledWith("bge-model", {
      text: [
        "Represent this sentence for searching relevant passages: blue mug",
      ],
    });
    expect(d.query).toHaveBeenCalledWith([0.1, 0.2], { topK: 5 });
    expect(productsDb.getProductsByIds).toHaveBeenCalledWith(d.db, [7, 6], {
      publicOnly: true,
    });
    expect(result).toEqual({
      products: [prod(7), prod(6)],
      total: 2,
      correctedTo: null,
    });
  });

  it("returns empty without reading products when no match survives thresholds", async () => {
    const d = deps(vi.fn(async () => ({ matches: [{ id: "1", score: 0.1 }] })));
    const result = await createVectorSearch(d).search("horses");
    expect(result).toEqual({ products: [], total: 0, correctedTo: null });
    expect(productsDb.getProductsByIds).not.toHaveBeenCalled();
  });

  it("applies offset/limit pagination and clamps negative values", async () => {
    const d = deps(
      vi.fn(async () => ({
        matches: [
          { id: "1", score: 0.9 },
          { id: "2", score: 0.8 },
          { id: "3", score: 0.7 },
        ],
      })),
    );
    productsDb.getProductsByIds.mockResolvedValue([prod(1), prod(2), prod(3)]);
    const provider = createVectorSearch(d);
    expect(
      (await provider.search("tee", { offset: 1, limit: 1 })).products.map(
        (p) => p.id,
      ),
    ).toEqual([2]);
    expect(
      (await provider.search("tee", { offset: -5, limit: -2 })).products,
    ).toEqual([]);
    expect(
      (await provider.search("tee", { offset: 1.9, limit: 1.9 })).products.map(
        (p) => p.id,
      ),
    ).toEqual([2]);
  });

  it("propagates embedding failures", async () => {
    const d = deps();
    d.run.mockResolvedValue({ data: [] });
    await expect(createVectorSearch(d).search("tee")).rejects.toThrow(
      /embedding failed/,
    );
  });
});

describe("relatedByVector", () => {
  const prod = (id: number) => ({ id }) as unknown as Product;

  it("returns [] when the product has no stored vector", async () => {
    const index = {
      getByIds: vi.fn(async () => []),
      query: vi.fn(),
    } as unknown as VectorizeIndex;
    expect(await relatedByVector(index, {} as D1Database, 5, 4)).toEqual([]);
    expect(index.query).not.toHaveBeenCalled();
    expect(productsDb.getProductsByIds).not.toHaveBeenCalled();

    const missingValues = {
      getByIds: vi.fn(async () => [{ id: "5" }]),
      query: vi.fn(),
    } as unknown as VectorizeIndex;
    expect(
      await relatedByVector(missingValues, {} as D1Database, 5, 4),
    ).toEqual([]);
  });

  it("queries with topK = limit + 1, excludes itself, and loads products", async () => {
    const index = {
      getByIds: vi.fn(async () => [{ id: "5", values: [0.1, 0.2] }]),
      query: vi.fn(async () => ({
        matches: [{ id: "5" }, { id: "7" }, { id: "9" }, { id: "x" }],
      })),
    } as unknown as VectorizeIndex;
    productsDb.getProductsByIds.mockResolvedValue([prod(7), prod(9)]);
    const db = {} as D1Database;

    expect(await relatedByVector(index, db, 5, 2)).toEqual([prod(7), prod(9)]);
    expect(index.getByIds).toHaveBeenCalledWith(["5"]);
    expect(index.query).toHaveBeenCalledWith([0.1, 0.2], { topK: 3 });
    expect(productsDb.getProductsByIds).toHaveBeenCalledWith(db, [7, 9]);
  });

  it("returns [] without reading products when only the source matches", async () => {
    const index = {
      getByIds: vi.fn(async () => [{ id: "5", values: [0.1] }]),
      query: vi.fn(async () => ({ matches: [{ id: "5" }] })),
    } as unknown as VectorizeIndex;
    expect(await relatedByVector(index, {} as D1Database, 5, 4)).toEqual([]);
    expect(productsDb.getProductsByIds).not.toHaveBeenCalled();
  });
});
