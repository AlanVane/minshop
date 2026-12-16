import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import type { StorageProvider } from "../storage";

const dimensions = vi.hoisted(() => ({ readImageDimensions: vi.fn() }));
vi.mock("./dimensions.ts", () => dimensions);

import {
  MAX_UPLOAD_BYTES,
  UPLOAD_EXTENSIONS,
  mediaKeyFor,
  uploadMedia,
} from "./upload";

function fakeFile(type = "image/png", content = "hello") {
  return new File([content], "original-name.bin", { type });
}

function fakeStorage(overrides: Partial<StorageProvider> = {}) {
  const put = vi.fn(async (_key: string, _buf: ArrayBuffer, _type: string) => {});
  const del = vi.fn(async (_key: string) => {});
  const storage = {
    put,
    get: vi.fn(async () => null),
    delete: del,
    ...overrides,
  } as unknown as StorageProvider;
  return { storage, put, del };
}

describe("media upload helpers", () => {
  it("maps accepted MIME types to extensions and rejects SVG", () => {
    expect([...UPLOAD_EXTENSIONS.entries()]).toEqual([
      ["image/jpeg", "jpg"],
      ["image/png", "png"],
      ["image/webp", "webp"],
      ["image/gif", "gif"],
    ]);
    expect(MAX_UPLOAD_BYTES).toBe(5 * 1024 * 1024);
  });

  it("mediaKeyFor builds a 20-hex-char unique media key with a known extension", () => {
    const key = mediaKeyFor(fakeFile("image/png"));
    expect(key).toMatch(/^media\/[0-9a-f]{20}\.png$/);
    expect(mediaKeyFor(fakeFile("image/jpeg"))).toMatch(
      /^media\/[0-9a-f]{20}\.jpg$/,
    );
    expect(mediaKeyFor(fakeFile("image/webp"))).toMatch(
      /^media\/[0-9a-f]{20}\.webp$/,
    );
    expect(mediaKeyFor(fakeFile("image/gif"))).toMatch(
      /^media\/[0-9a-f]{20}\.gif$/,
    );
    // Unknown types fall back to the .bin extension.
    expect(mediaKeyFor(fakeFile("image/svg+xml"))).toMatch(
      /^media\/[0-9a-f]{20}\.bin$/,
    );

    const keys = new Set(
      Array.from({ length: 20 }, () => mediaKeyFor(fakeFile())),
    );
    expect(keys.size).toBe(20);
  });
});

describe("uploadMedia", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dimensions.readImageDimensions.mockReturnValue({ width: 120, height: 80 });
  });

  it("uploads bytes, records dimensions, and inserts the media row", async () => {
    const fake = createFakeD1();
    const { storage, put, del } = fakeStorage();
    const file = fakeFile("image/png", "png-bytes");

    const media = await uploadMedia(
      fake.db,
      storage,
      file,
      "Original Name.png",
    );

    expect(media.image_key).toMatch(/^media\/[0-9a-f]{20}\.png$/);
    expect(media).toMatchObject({
      original_name: "Original Name.png",
      mime_type: "image/png",
      size_bytes: file.size,
      width: 120,
      height: 80,
      trashed_at: null,
    });
    expect(media.public_id).toMatch(/^med_/);
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]![0]).toBe(media.image_key);
    expect(put.mock.calls[0]![1]).toBeInstanceOf(ArrayBuffer);
    expect(put.mock.calls[0]![2]).toBe("image/png");
    expect(dimensions.readImageDimensions).toHaveBeenCalledWith(
      expect.any(Uint8Array),
    );
    expect(del).not.toHaveBeenCalled();
    fake.close();
  });

  it("stores null dimensions when the image header cannot be parsed", async () => {
    const fake = createFakeD1();
    const { storage } = fakeStorage();
    dimensions.readImageDimensions.mockReturnValue(null);

    const media = await uploadMedia(fake.db, storage, fakeFile(), "x.png");

    expect(media.width).toBeNull();
    expect(media.height).toBeNull();
    fake.close();
  });

  it("propagates a storage put failure without writing a row", async () => {
    const fake = createFakeD1();
    const { storage, del } = fakeStorage({
      put: vi.fn(async () => {
        throw new Error("r2 down");
      }),
    });
    await expect(
      uploadMedia(fake.db, storage, fakeFile(), "x.png"),
    ).rejects.toThrow("r2 down");
    expect(
      (
        await fake.db
          .prepare("SELECT COUNT(*) AS n FROM media")
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
    expect(del).not.toHaveBeenCalled();
    fake.close();
  });

  it("deletes the uploaded object when the D1 insert fails", async () => {
    const db = {
      prepare: () => ({
        bind: () => ({
          async first() {
            throw new Error("insert failed");
          },
          async run() {
            throw new Error("insert failed");
          },
        }),
      }),
    } as unknown as D1Database;
    const { storage, put, del } = fakeStorage();

    await expect(uploadMedia(db, storage, fakeFile(), "x.png")).rejects.toThrow(
      "insert failed",
    );
    expect(put).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith(put.mock.calls[0]![0]);
  });

  it("logs an orphan key if cleaning up a failed insert also fails", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = {
      prepare: () => ({
        bind: () => ({
          async first() {
            throw new Error("insert failed");
          },
          async run() {
            throw new Error("insert failed");
          },
        }),
      }),
    } as unknown as D1Database;
    const { storage } = fakeStorage({
      delete: vi.fn(async () => {
        throw new Error("cleanup down");
      }),
    });

    await expect(uploadMedia(db, storage, fakeFile(), "x.png")).rejects.toThrow(
      "insert failed",
    );
    expect(err).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(err.mock.calls[0]![0] as string);
    expect(logged).toMatchObject({
      event: "media_orphan_after_failed_insert",
      message: "cleanup down",
    });
    expect(logged.key).toMatch(/^media\/[0-9a-f]{20}\.png$/);
    err.mockRestore();
  });
});
