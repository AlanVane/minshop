import { describe, expect, it, vi } from "vitest";
import { uploadDigitalFile, validateDigitalFile } from "./digitalFile";
import type { StorageProvider } from "../storage/provider";

describe("digital deliverables", () => {
  it("requires an allowed MIME and matching extension", () => {
    expect(
      validateDigitalFile(
        new File(["pdf"], "guide.pdf", { type: "application/pdf" }),
      ),
    ).toBeNull();
    expect(
      validateDigitalFile(
        new File(["zip"], "guide.zip", {
          type: "application/x-zip-compressed",
        }),
      ),
    ).toBeNull();
    expect(
      validateDigitalFile(
        new File(["pdf"], "guide.zip", { type: "application/pdf" }),
      ),
    ).toMatch(/PDF/);
    expect(
      validateDigitalFile(
        new File([], "empty.pdf", { type: "application/pdf" }),
      ),
    ).toMatch(/non-empty/);
  });

  it("rejects files larger than the 25 MB limit", () => {
    const file = {
      size: 25 * 1024 * 1024 + 1,
      name: "big.pdf",
      type: "application/pdf",
    };
    expect(validateDigitalFile(file as File)).toMatch(/25 MB/);
  });

  it("rejects an extensionless or wrong-extension name", () => {
    expect(
      validateDigitalFile(
        new File(["x"], "guide", { type: "application/pdf" }),
      ),
    ).toMatch(/PDF/);
    expect(
      validateDigitalFile(
        new File(["x"], "guide.exe", { type: "application/pdf" }),
      ),
    ).toMatch(/PDF/);
  });

  it("uploads under an immutable unique key with private metadata", async () => {
    const put = vi.fn<StorageProvider["put"]>();
    const storage: StorageProvider = { put, get: vi.fn(), delete: vi.fn() };
    const file = new File(["hello"], "My guide.pdf", {
      type: "application/pdf",
    });
    const saved = await uploadDigitalFile(storage, file);

    expect(saved).toMatchObject({
      name: "My guide.pdf",
      mime: "application/pdf",
      size: 5,
    });
    expect(saved.key).toMatch(/^deliverables\/[0-9a-f-]+\/My-guide\.pdf$/);
    expect(put).toHaveBeenCalledWith(
      saved.key,
      expect.any(ArrayBuffer),
      "application/pdf",
      { cacheControl: "private, no-store" },
    );
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("falls back to download/octet-stream when the name or MIME type is blank", async () => {
    const put = vi.fn<StorageProvider["put"]>();
    const storage: StorageProvider = { put, get: vi.fn(), delete: vi.fn() };
    const file = new File(["hello"], "!!!", { type: "" });
    const saved = await uploadDigitalFile(storage, file);

    expect(saved).toMatchObject({
      name: "!!!",
      mime: "application/octet-stream",
      size: 5,
    });
    expect(saved.key).toMatch(/^deliverables\/[0-9a-f-]+\/download$/);
    expect(put).toHaveBeenCalledWith(
      saved.key,
      expect.any(ArrayBuffer),
      "application/octet-stream",
      { cacheControl: "private, no-store" },
    );
  });
});
