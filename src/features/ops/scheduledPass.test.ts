import { describe, expect, it } from "vitest";
import { runScheduledPass } from "./scheduledPass";

describe("runScheduledPass", () => {
  it("runs steps in order and waits for async steps", async () => {
    const order: string[] = [];
    await runScheduledPass(
      [
        {
          label: "first",
          run: async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            order.push("first");
          },
        },
        {
          label: "second",
          run: () => {
            order.push("second");
          },
        },
      ],
      { timeoutMs: 1_000 },
    );
    expect(order).toEqual(["first", "second"]);
  });

  it("logs a throwing step and continues with the rest", async () => {
    const ran: string[] = [];
    const logged: Array<[string, string]> = [];
    await runScheduledPass(
      [
        {
          label: "Lightning",
          run: () => {
            throw new Error("node unreachable");
          },
        },
        {
          label: "guest access",
          run: () => {
            ran.push("guest access");
          },
        },
      ],
      {
        timeoutMs: 1_000,
        onError: (label, error) =>
          logged.push([
            label,
            error instanceof Error ? error.message : String(error),
          ]),
      },
    );
    expect(ran).toEqual(["guest access"]);
    expect(logged).toEqual([["Lightning", "node unreachable"]]);
  });

  it("times out a hung step without blocking later sweeps", async () => {
    const ran: string[] = [];
    const logged: string[] = [];
    const started = Date.now();
    await runScheduledPass(
      [
        {
          label: "Stripe",
          run: () => new Promise(() => {}),
        },
        {
          label: "OpenNode",
          run: () => {
            ran.push("OpenNode");
          },
        },
      ],
      {
        timeoutMs: 20,
        onError: (_label, error) => {
          logged.push(error instanceof Error ? error.message : String(error));
        },
      },
    );
    expect(ran).toEqual(["OpenNode"]);
    expect(logged.join("\n")).toContain("Stripe timed out after 20ms");
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
