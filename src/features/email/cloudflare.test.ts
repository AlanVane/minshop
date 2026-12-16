import { describe, expect, it, vi } from "vitest";
import { createCloudflareEmail } from "./cloudflare";

describe("createCloudflareEmail", () => {
  it("passes the message and from object to the binding", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const provider = createCloudflareEmail(
      { send },
      { email: "shop@example.com", name: "Minishop" },
    );
    await provider.send({
      to: "buyer@example.com",
      subject: "Your order",
      html: "<p>Hi</p>",
      text: "Hi",
    });

    expect(send).toHaveBeenCalledWith({
      to: "buyer@example.com",
      from: { email: "shop@example.com", name: "Minishop" },
      subject: "Your order",
      html: "<p>Hi</p>",
      text: "Hi",
    });
  });

  it("propagates binding errors to the caller", async () => {
    const send = vi.fn().mockRejectedValue(new Error("binding down"));
    const provider = createCloudflareEmail(
      { send },
      { email: "shop@example.com", name: "Minishop" },
    );
    await expect(
      provider.send({ to: "a@b.co", subject: "s", html: "", text: "" }),
    ).rejects.toThrow("binding down");
  });
});
