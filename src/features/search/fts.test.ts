import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { Product } from "../products/db";

const productsSearch = vi.hoisted(() => ({
  countSearchProducts: vi.fn(),
  searchProducts: vi.fn(),
  suggestQuery: vi.fn(),
}));
vi.mock("../products/search", () => productsSearch);

import { createFtsSearch } from "./fts";

const db = {} as D1Database;
const product = (id: number) => ({ id, name: `P${id}` }) as Product;

beforeEach(() => {
  vi.clearAllMocks();
  productsSearch.countSearchProducts.mockResolvedValue(0);
  productsSearch.searchProducts.mockResolvedValue([]);
  productsSearch.suggestQuery.mockResolvedValue(null);
});

describe("createFtsSearch", () => {
  it("returns an empty result without querying for a blank query", async () => {
    const result = await createFtsSearch(db).search("   ");
    expect(result).toEqual({ products: [], total: 0, correctedTo: null });
    expect(productsSearch.countSearchProducts).not.toHaveBeenCalled();
    expect(productsSearch.searchProducts).not.toHaveBeenCalled();
    expect(productsSearch.suggestQuery).not.toHaveBeenCalled();
  });

  it("queries the normalized term with defaults and returns direct matches", async () => {
    const rows = [product(1), product(2)];
    productsSearch.countSearchProducts.mockResolvedValue(2);
    productsSearch.searchProducts.mockResolvedValue(rows);

    const result = await createFtsSearch(db).search("  blue   tee  ", {
      publicOnly: true,
    });

    expect(result).toEqual({ products: rows, total: 2, correctedTo: null });
    expect(productsSearch.countSearchProducts).toHaveBeenCalledTimes(1);
    expect(productsSearch.countSearchProducts).toHaveBeenCalledWith(
      db,
      "blue tee",
      [],
      true,
    );
    expect(productsSearch.searchProducts).toHaveBeenCalledWith(
      db,
      "blue tee",
      50,
      0,
      [],
      true,
    );
    expect(productsSearch.suggestQuery).not.toHaveBeenCalled();
  });

  it("recounts excluding ids and forwards clamped pagination", async () => {
    productsSearch.countSearchProducts
      .mockResolvedValueOnce(5)
      .mockResolvedValueOnce(3);
    productsSearch.searchProducts.mockResolvedValue([product(7)]);

    const result = await createFtsSearch(db).search("tee", {
      limit: 10.9,
      offset: -4,
      excludeIds: [1, 2],
    });

    expect(result).toEqual({
      products: [product(7)],
      total: 3,
      correctedTo: null,
    });
    expect(productsSearch.countSearchProducts).toHaveBeenNthCalledWith(
      1,
      db,
      "tee",
      [],
      undefined,
    );
    expect(productsSearch.countSearchProducts).toHaveBeenNthCalledWith(
      2,
      db,
      "tee",
      [1, 2],
      undefined,
    );
    expect(productsSearch.searchProducts).toHaveBeenCalledWith(
      db,
      "tee",
      10,
      0,
      [1, 2],
      undefined,
    );
  });

  it("falls back to a typo-corrected suggestion and reports it", async () => {
    productsSearch.countSearchProducts
      .mockResolvedValueOnce(0) // direct
      .mockResolvedValueOnce(4); // corrected
    productsSearch.suggestQuery.mockResolvedValue("leather");
    productsSearch.searchProducts.mockResolvedValue([product(3)]);

    const result = await createFtsSearch(db).search("leathe");

    expect(result).toEqual({
      products: [product(3)],
      total: 4,
      correctedTo: "leather",
    });
    expect(productsSearch.suggestQuery).toHaveBeenCalledWith(db, "leathe");
    expect(productsSearch.searchProducts).toHaveBeenCalledWith(
      db,
      "leather",
      50,
      0,
      [],
      undefined,
    );
  });

  it("recounts excluded ids for a corrected suggestion too", async () => {
    productsSearch.countSearchProducts
      .mockResolvedValueOnce(0) // direct
      .mockResolvedValueOnce(4) // corrected
      .mockResolvedValueOnce(2); // corrected, excluding
    productsSearch.suggestQuery.mockResolvedValue("leather");
    productsSearch.searchProducts.mockResolvedValue([product(4)]);

    const result = await createFtsSearch(db).search("leathe", {
      excludeIds: [3],
      offset: 2,
      limit: 5,
    });

    expect(result.total).toBe(2);
    expect(result.correctedTo).toBe("leather");
    expect(productsSearch.searchProducts).toHaveBeenCalledWith(
      db,
      "leather",
      5,
      2,
      [3],
      undefined,
    );
  });

  it("returns empty when no suggestion exists or the suggestion has no matches", async () => {
    productsSearch.countSearchProducts.mockResolvedValue(0);
    productsSearch.suggestQuery.mockResolvedValue(null);
    expect(await createFtsSearch(db).search("zzzz")).toEqual({
      products: [],
      total: 0,
      correctedTo: null,
    });

    productsSearch.suggestQuery.mockResolvedValue("leather");
    productsSearch.countSearchProducts.mockResolvedValue(0);
    expect(await createFtsSearch(db).search("leathe")).toEqual({
      products: [],
      total: 0,
      correctedTo: null,
    });
    expect(productsSearch.searchProducts).not.toHaveBeenCalled();
  });
});
