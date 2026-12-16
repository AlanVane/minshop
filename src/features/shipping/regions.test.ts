import { describe, it, expect } from "vitest";
import { normalizeRegion } from "./regions";

describe("normalizeRegion", () => {
  it("folds NFKC-equivalent characters together", () => {
    // U+FB01 (ﬁ ligature) and U+00BD (½) are composition variants under NFKC.
    expect(normalizeRegion("ﬁne")).toBe(normalizeRegion("fine"));
    expect(normalizeRegion("½")).toBe("1⁄2"); // NFKC expands the vulgar fraction
  });
  it("trims surrounding whitespace", () => {
    expect(normalizeRegion("  New York  ")).toBe("new york");
    expect(normalizeRegion("\tNew York\n")).toBe("new york");
  });
  it("collapses internal whitespace runs to a single space", () => {
    expect(normalizeRegion("New   York")).toBe("new york");
    expect(normalizeRegion("New\t\tYork")).toBe("new york");
    expect(normalizeRegion("  A   B  ")).toBe("a b");
  });
  it("lowercases regardless of input casing", () => {
    expect(normalizeRegion("NEW YORK")).toBe("new york");
    expect(normalizeRegion("nEbRAsKa")).toBe("nebraska");
  });
  it("normalizes a region end to end", () => {
    expect(normalizeRegion("\u00A0\u00A0CA\u00A0  ")).toBe("ca");
  });
});
