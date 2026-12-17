import { expect, test } from "@playwright/test";
import { auditA11y, ensureStoreReady, installCspProbe } from "./audit";

// Runs the storefront structural + contrast accessibility baseline against the
// theme this Worker was built with. The main E2E job covers the configured
// storefront; CI also runs this file in each theme-matrix job.
const theme = process.env.THEME?.trim() || "configured";

test("storefront pages meet the theme accessibility baseline", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installCspProbe(page);
  await ensureStoreReady(page);

  const pages: Array<[string, number]> = [
    ["/", 200],
    ["/products/merino-wool-beanie", 200],
    ["/cart", 200],
    ["/search?q=beanie", 200],
    ["/not-a-route", 404],
  ];
  for (const [path, status] of pages) {
    const response = await page.goto(path, { waitUntil: "load" });
    expect(response?.status(), `[${theme}] ${path} status`).toBe(status);
    await auditA11y(page, `[${theme}] ${path}`);
  }
});
