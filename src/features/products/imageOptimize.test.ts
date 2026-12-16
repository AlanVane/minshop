import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("cloudflare:workers", () => ({
  env: {
    DB: {},
    IMAGES: undefined,
  },
}));

vi.mock("../../config", () => ({
  getConfig: () => ({
    images: { optimizeOnUpload: false, maxWidth: 1200 },
  }),
}));

vi.mock("../settings/db", () => ({
  getSetting: vi.fn(),
}));

import { optimizeUpload } from "./imageOptimize";
import { getSetting } from "../settings/db";

describe("optimizeUpload", () => {
  const file = new File(["dummy"], "test.jpg", { type: "image/jpeg" });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the original file when optimize is off", async () => {
    vi.mocked(getSetting).mockResolvedValue(null);
    expect(await optimizeUpload(file)).toBe(file);
  });

  it("returns the original file when optimize is off and no IMAGES binding", async () => {
    vi.mocked(getSetting).mockResolvedValue("0");
    expect(await optimizeUpload(file)).toBe(file);
  });

  it("transforms the file when optimize is on and binding exists", async () => {
    vi.mocked(getSetting).mockResolvedValue("1");

    const mockImages = {
      input: vi.fn().mockReturnThis(),
      transform: vi.fn().mockReturnThis(),
      output: vi.fn().mockResolvedValue({
        response: () => new Response("webp-data"),
      }),
    };

    const { env } = await import("cloudflare:workers");
    env.IMAGES = mockImages;

    const result = await optimizeUpload(file);
    expect(result).toBeInstanceOf(File);
    expect(result.name).toBe("optimized.webp");
    expect(result.type).toBe("image/webp");
  });

  it("returns the original file when transform returns empty buffer", async () => {
    vi.mocked(getSetting).mockResolvedValue("1");

    const mockImages = {
      input: vi.fn().mockReturnThis(),
      transform: vi.fn().mockReturnThis(),
      output: vi.fn().mockResolvedValue({
        response: async () => new Blob([]),
      }),
    };

    const { env } = await import("cloudflare:workers");
    env.IMAGES = mockImages;

    expect(await optimizeUpload(file)).toBe(file);
  });

  it("returns the original file when transform throws", async () => {
    vi.mocked(getSetting).mockResolvedValue("1");

    const mockImages = {
      input: vi.fn().mockImplementation(() => {
        throw new Error("transform failed");
      }),
      transform: vi.fn().mockReturnThis(),
      output: vi.fn().mockReturnThis(),
    };

    const { env } = await import("cloudflare:workers");
    env.IMAGES = mockImages;

    expect(await optimizeUpload(file)).toBe(file);
  });

  it("respects D1 override even when build-time config says optimize", async () => {
    vi.mocked(getSetting).mockResolvedValue("0");

    const mockImages = {
      input: vi.fn().mockReturnThis(),
      transform: vi.fn().mockReturnThis(),
      output: vi.fn().mockResolvedValue({
        response: async () => new Blob(["webp-data"]),
      }),
    };

    const { env } = await import("cloudflare:workers");
    env.IMAGES = mockImages;

    expect(await optimizeUpload(file)).toBe(file);
  });
});
