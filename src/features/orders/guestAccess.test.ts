import { describe, it, expect, vi } from "vitest";
import { guestOrderUrl, resolveAccessToken } from "./guestAccess";

describe("guestOrderUrl", () => {
  it("returns null when orderPublicId is null", async () => {
    const db = {} as any;
    const result = await guestOrderUrl(db, null, "https://example.com");
    expect(result).toBeNull();
  });

  it("returns the legacy URL for a non-ord_ public id", async () => {
    const db = {} as any;
    const result = await guestOrderUrl(
      db,
      "legacy_id_123",
      "https://example.com",
    );
    expect(result).toBe("https://example.com/order/legacy_id_123");
  });

  it("returns the access-token URL when a registry row exists", async () => {
    const db = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue({
            order_public_id: "ord_abc123",
            access_token: "otk_xK3mQ9vRt2LwZa8pYc4dNQ",
            generation: 1,
            created_at: "2026-12-16 12:00:00",
            rotated_at: null,
            hidden_at: null,
          }),
        }),
      }),
    } as any;
    const result = await guestOrderUrl(db, "ord_abc123", "https://example.com");
    expect(result).toBe("https://example.com/order/otk_xK3mQ9vRt2LwZa8pYc4dNQ");
  });

  it("returns null when a registry row does not exist", async () => {
    const db = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue(null),
        }),
      }),
    } as any;
    const result = await guestOrderUrl(db, "ord_abc123", "https://example.com");
    expect(result).toBeNull();
  });
});

describe("resolveAccessToken", () => {
  it("returns null for an invalid token shape", async () => {
    const db = {} as any;
    const result = await resolveAccessToken(db, "invalid");
    expect(result).toBeNull();
  });

  it("returns null for a non-string value", async () => {
    const db = {} as any;
    const result = await resolveAccessToken(db, 12345);
    expect(result).toBeNull();
  });

  it("returns the registry row for a valid token", async () => {
    const token = "otk_xK3mQ9vRt2LwZa8pYc4dNQ";
    const db = {
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue({
            order_public_id: "ord_abc123",
            access_token: token,
            generation: 1,
            created_at: "2026-12-16 12:00:00",
            rotated_at: null,
            hidden_at: null,
          }),
        }),
      }),
    } as any;
    const result = await resolveAccessToken(db, token);
    expect(result).toMatchObject({
      order_public_id: "ord_abc123",
      access_token: token,
    });
  });
});
