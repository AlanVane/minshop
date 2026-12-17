import { describe, expect, it, vi } from "vitest";
import { createR2Storage } from "./r2";

describe("R2 storage metadata", () => {
  it("honors private cache metadata for deliverables", async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const storage = createR2Storage({ put } as never);
    await storage.put(
      "deliverables/key/file.pdf",
      new ArrayBuffer(1),
      "application/pdf",
      { cacheControl: "private, no-store" },
    );
    expect(put).toHaveBeenCalledWith(
      "deliverables/key/file.pdf",
      expect.any(ArrayBuffer),
      {
        httpMetadata: {
          contentType: "application/pdf",
          cacheControl: "private, no-store",
        },
      },
    );
  });

  it("keeps the existing immutable public default for images", async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const storage = createR2Storage({ put } as never);
    await storage.put("products/key.webp", new ArrayBuffer(1), "image/webp");
    expect(put.mock.calls[0]![2].httpMetadata.cacheControl).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(put.mock.calls[0]![2].httpMetadata.contentType).toBe("image/webp");
  });

  it("get returns null for a missing object", async () => {
    const get = vi.fn().mockResolvedValue(null);
    const storage = createR2Storage({ get } as never);
    await expect(storage.get("missing")).resolves.toBeNull();
    expect(get).toHaveBeenCalledWith("missing");
  });

  it("get returns the body and stored contentType, defaulting when absent", async () => {
    const body = new ReadableStream();
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        body,
        httpMetadata: { contentType: "image/png" },
      })
      .mockResolvedValueOnce({ body, httpMetadata: undefined });
    const storage = createR2Storage({ get } as never);

    await expect(storage.get("a")).resolves.toEqual({
      body,
      contentType: "image/png",
    });
    await expect(storage.get("b")).resolves.toEqual({
      body,
      contentType: "application/octet-stream",
    });
  });

  it("delete forwards the key to the bucket", async () => {
    const del = vi.fn().mockResolvedValue(undefined);
    const storage = createR2Storage({ delete: del } as never);
    await storage.delete("media/x.png");
    expect(del).toHaveBeenCalledWith("media/x.png");
  });
});
