import { expect, test, type Page } from "@playwright/test";

// Runs after store.spec.ts (z- prefix) so the store is already set up when the
// full E2E suite runs. Each helper still bootstraps on its own, so the file is
// runnable on a fresh state directory too.
const ADMIN_PASSWORD = "e2e-admin-password";

async function ensureStoreReady(page: Page) {
  await page.goto("/");
  if (/\/admin\/setup$/.test(page.url())) {
    await page.locator('input[name="store_name"]').fill("E2E Store");
    await page.locator('input[name="time_zone"]').fill("UTC");
    await page.locator('input[name="admin_password"]').fill(ADMIN_PASSWORD);
    await page.locator('input[name="seed_demo"]').check();
    await page.getByRole("button", { name: "Finish setup" }).click();
    await expect(page).toHaveURL(/\/admin\?msg=setup-complete$/);
  }
}

async function signInAsAdmin(page: Page) {
  await page.goto("/admin");
  if (/\/admin\/login$/.test(page.url())) {
    await page.locator('input[name="password"]').fill(ADMIN_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
  }
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
}

async function auditA11y(page: Page, label: string) {
  const violations = await page.evaluate(() => {
    const issues: string[] = [];
    const visible = (el: Element) => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        rect.width > 0 &&
        rect.height > 0
      );
    };
    const describe = (el: Element) => {
      const name = el.getAttribute("name") ?? el.getAttribute("id") ?? "";
      return `<${el.tagName.toLowerCase()}${name ? ` ${name}` : ""}>`;
    };

    if (!document.documentElement.lang.trim())
      issues.push("html lang is empty");
    const viewport = document
      .querySelector('meta[name="viewport"]')
      ?.getAttribute("content");
    if (!viewport?.includes("width=device-width")) {
      issues.push("viewport meta is missing width=device-width");
    }
    if (!document.title.trim()) issues.push("document title is empty");

    const mains = document.querySelectorAll("main");
    if (mains.length !== 1)
      issues.push(`expected 1 main landmark, found ${mains.length}`);

    const h1s = [...document.querySelectorAll("h1")]
      .filter(visible)
      .map((heading) => heading.textContent?.trim() ?? "");
    if (h1s.length !== 1 || !h1s[0]) {
      issues.push(`expected 1 visible non-empty h1, found ${h1s.length}`);
    }

    const headingLevels = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")]
      .filter(visible)
      .map((heading) => Number(heading.tagName.slice(1)));
    for (let index = 1; index < headingLevels.length; index++) {
      if (headingLevels[index] - headingLevels[index - 1] > 1) {
        issues.push(
          `heading level jumps from h${headingLevels[index - 1]} to h${headingLevels[index]}`,
        );
      }
    }

    for (const image of [...document.querySelectorAll("img")].filter(visible)) {
      if (!image.hasAttribute("alt"))
        issues.push(`image without alt: ${describe(image)}`);
    }

    type FormControl = Element & {
      type?: string;
      labels?: Iterable<{ textContent?: string | null }> | null;
    };
    const controls = [...document.querySelectorAll("input,select,textarea")]
      .filter(visible)
      .filter(
        (element) => (element as FormControl).type !== "hidden",
      ) as FormControl[];
    for (const control of controls) {
      const labels = control.labels
        ? [...control.labels].some((label) => label.textContent?.trim())
        : false;
      const aria =
        control.getAttribute("aria-label")?.trim() ||
        control.getAttribute("aria-labelledby")?.trim();
      if (!labels && !aria) {
        issues.push(
          `form control without accessible name: ${describe(control)}`,
        );
      }
    }

    for (const interactive of [
      ...document.querySelectorAll("button,a[href]"),
    ].filter(visible)) {
      const text = interactive.textContent?.trim() ?? "";
      const aria =
        interactive.getAttribute("aria-label")?.trim() ||
        interactive.getAttribute("aria-labelledby")?.trim();
      const imageAlt = [...interactive.querySelectorAll("img[alt]")].some(
        (image) => image.getAttribute("alt")?.trim(),
      );
      if (!text && !aria && !imageAlt) {
        issues.push(
          `interactive control without accessible name: ${describe(interactive)}`,
        );
      }
    }

    const ids = [...document.querySelectorAll("[id]")]
      .map((element) => element.id)
      .filter(Boolean);
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) issues.push(`duplicate id: ${id}`);
      seen.add(id);
    }

    return issues;
  });
  expect(violations, `accessibility violations on ${label}`).toEqual([]);
}

async function assertNoHorizontalOverflow(page: Page, path: string) {
  const response = await page.goto(path, { waitUntil: "load" });
  expect(response?.status(), `${path} status`).toBeLessThan(500);
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${path} overflows a ${metrics.innerWidth}px viewport (scrollWidth ${metrics.scrollWidth})`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

test.describe.configure({ mode: "serial" });

test("storefront pages meet baseline accessibility semantics", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await ensureStoreReady(page);

  await page.goto("/products/merino-wool-beanie");
  await expect(
    page.getByRole("heading", { name: "Merino Wool Beanie" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByRole("dialog", { name: "Cart" })).toBeVisible();

  const pages: Array<[string, number]> = [
    ["/", 200],
    ["/products/merino-wool-beanie", 200],
    ["/cart", 200],
    ["/search?q=beanie", 200],
    ["/not-a-route", 404],
  ];
  for (const [path, status] of pages) {
    const response = await page.goto(path, { waitUntil: "load" });
    expect(response?.status(), `${path} status`).toBe(status);
    await auditA11y(page, path);
  }
});

test("admin pages meet baseline accessibility semantics", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await ensureStoreReady(page);
  await signInAsAdmin(page);

  const paths = [
    "/admin",
    "/admin/products",
    "/admin/orders",
    "/admin/settings",
    "/admin/media",
    "/admin/pages",
    "/admin/navigation",
  ];
  for (const path of paths) {
    const response = await page.goto(path, { waitUntil: "load" });
    expect(response?.status(), `${path} status`).toBe(200);
    await auditA11y(page, path);
  }
});

test("storefront and admin pages fit narrow mobile viewports", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await ensureStoreReady(page);

  await page.goto("/products/merino-wool-beanie");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByRole("dialog", { name: "Cart" })).toBeVisible();

  for (const path of [
    "/",
    "/products/merino-wool-beanie",
    "/cart",
    "/search?q=beanie",
    "/not-a-route",
  ]) {
    await assertNoHorizontalOverflow(page, path);
  }

  await signInAsAdmin(page);
  for (const path of [
    "/admin",
    "/admin/products",
    "/admin/orders",
    "/admin/settings",
    "/admin/media",
    "/admin/pages",
    "/admin/navigation",
  ]) {
    await assertNoHorizontalOverflow(page, path);
  }
});
