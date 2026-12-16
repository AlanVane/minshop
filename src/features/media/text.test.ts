import { describe, it, expect } from "vitest";
import { attachError } from "./text";

describe("attachError", () => {
  it("explains a duplicate attach in words", () => {
    expect(attachError("already_attached")).toBe(
      "That image is already in this product’s gallery.",
    );
  });
  it("explains a missing-library attach in words", () => {
    expect(attachError("media_missing")).toBe(
      "That image is no longer in the media library.",
    );
  });
});
