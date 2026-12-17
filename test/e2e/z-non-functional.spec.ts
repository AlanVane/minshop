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

async function installCspProbe(page: Page) {
  await page.addInitScript(() => {
    const bag = window as typeof window & { __cspViolations?: string[] };
    bag.__cspViolations = [];
    document.addEventListener(
      "securitypolicyviolation",
      (event) => {
        bag.__cspViolations?.push(
          `${event.violatedDirective} blocked ${event.blockedURI || "inline"} at ${event.sourceFile || "?"}:${event.lineNumber}`,
        );
      },
      true,
    );
  });
}

async function assertNoCspViolations(page: Page, label: string) {
  const violations = await page.evaluate(
    () =>
      (window as typeof window & { __cspViolations?: string[] })
        .__cspViolations ?? [],
  );
  expect(violations, `CSP violations on ${label}`).toEqual([]);
}

async function auditContrast(page: Page, label: string) {
  const violations = await page.evaluate(() => {
    const issues: string[] = [];
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return issues;

    type Rgba = [number, number, number, number];
    const cache = new Map<string, Rgba>();
    const rgba = (value: string): Rgba => {
      const cached = cache.get(value);
      if (cached) return cached;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0, 0, 0, 0)";
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      const out: Rgba = [data[0], data[1], data[2], data[3] / 255];
      cache.set(value, out);
      return out;
    };
    const blend = (top: Rgba, bottom: Rgba): Rgba => {
      const alpha = top[3];
      return [
        top[0] * alpha + bottom[0] * (1 - alpha),
        top[1] * alpha + bottom[1] * (1 - alpha),
        top[2] * alpha + bottom[2] * (1 - alpha),
        1,
      ];
    };
    const luminance = ([r, g, b]: Rgba) => {
      const channel = (value: number) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const describe = (el: Element) => {
      const name = el.getAttribute("name") ?? el.getAttribute("id") ?? "";
      const cls =
        el.getAttribute("class")?.trim().split(/\s+/).slice(0, 2).join(".") ??
        "";
      return `<${el.tagName.toLowerCase()}${name ? ` ${name}` : ""}${cls ? ` .${cls}` : ""}>`;
    };

    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    let node = walker.nextNode();
    while (node) {
      const current = node;
      node = walker.nextNode();
      const text = current.nodeValue?.replace(/\s+/g, " ").trim() ?? "";
      const parent = current.parentElement;
      if (!text || !parent) continue;
      if (
        parent.closest(
          "script,style,noscript,template,option,optgroup,select,textarea",
        )
      )
        continue;
      if (
        parent.closest(
          'button[disabled], input[disabled], select[disabled], textarea[disabled], [aria-disabled="true"]',
        )
      )
        continue;

      let hidden = false;
      let bgImage = false;
      const chain: Element[] = [];
      for (let el: Element | null = parent; el; el = el.parentElement) {
        chain.push(el);
        if (el.hasAttribute("hidden")) hidden = true;
      }
      if (hidden) continue;
      const range = document.createRange();
      range.selectNodeContents(current);
      const rects = [...range.getClientRects()].filter(
        (rect) => rect.width > 0 && rect.height > 0,
      );
      if (rects.length === 0) continue;

      let background: Rgba = [255, 255, 255, 1];
      for (const el of chain.reverse()) {
        const style = getComputedStyle(el);
        if (
          style.visibility === "hidden" ||
          style.visibility === "collapse" ||
          Number.parseFloat(style.opacity) === 0
        ) {
          hidden = true;
          break;
        }
        const color = rgba(style.backgroundColor);
        if (color[3] > 0) background = blend(color, background);
        if (style.backgroundImage && style.backgroundImage !== "none")
          bgImage = true;
      }
      if (hidden || bgImage) continue;

      const style = getComputedStyle(parent);
      const rawFg = rgba(style.color);
      const foreground: Rgba = rawFg[3] < 1 ? blend(rawFg, background) : rawFg;
      const fontSize = Number.parseFloat(style.fontSize);
      const weight = Number.parseInt(style.fontWeight, 10);
      const large = fontSize >= 24 || (fontSize >= 18.66 && weight >= 700);
      const threshold = large ? 3 : 4.5;
      const l1 = luminance(foreground);
      const l2 = luminance(background);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      if (ratio + 0.01 < threshold) {
        issues.push(
          `${describe(parent)} "${text.slice(0, 32)}" contrast ${ratio.toFixed(2)}:1 < ${threshold}:1 (${style.color} on rgb(${background[0].toFixed(0)}, ${background[1].toFixed(0)}, ${background[2].toFixed(0)}))`,
        );
      }
    }
    if (issues.length > 40) {
      return [
        ...issues.slice(0, 40),
        `... and ${issues.length - 40} more low-contrast text node(s)`,
      ];
    }
    return issues;
  });
  expect(violations, `contrast violations on ${label}`).toEqual([]);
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
  await auditContrast(page, label);
  await assertNoCspViolations(page, label);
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
  await installCspProbe(page);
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
  await installCspProbe(page);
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

  // Native confirm() cancellation leaves the row in place; the delegated
  // data-confirm listener replaces inline onsubmit handlers blocked by CSP.
  await page.goto("/admin/products");
  const row = page
    .locator("tbody tr")
    .filter({ hasText: "E2E Members Product" });
  await expect(row).toBeVisible();
  page.once("dialog", (dialog) => dialog.dismiss());
  await row.getByRole("button", { name: "Delete" }).click();
  await expect(row).toBeVisible();
  await assertNoCspViolations(page, "admin destructive cancel");
});

test("storefront and admin pages fit narrow mobile viewports", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await installCspProbe(page);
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
    await assertNoCspViolations(page, path);
  }

  await signInAsAdmin(page);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  const navList = page.locator("[data-admin-nav-list]");
  await expect(navList).toBeHidden();
  await page.locator("[data-admin-nav-summary]").click();
  await expect(navList).toBeVisible();
  const productsLink = navList.getByRole("link", { name: "Products" });
  await expect(productsLink).toBeVisible();
  await productsLink.click();
  await expect(page).toHaveURL(/\/admin\/products$/);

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
    await assertNoCspViolations(page, path);
  }
});

test("cart drawer manages keyboard focus and restores it on close", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installCspProbe(page);
  await ensureStoreReady(page);

  await page.goto("/products/merino-wool-beanie");
  const addButton = page.getByRole("button", { name: "Add to cart" });
  await addButton.click();
  const drawer = page.getByRole("dialog", { name: "Cart" });
  await expect(drawer).toBeVisible();
  await expect(page.locator("[data-cart-close]")).toBeFocused();

  // Shift+Tab from the first control wraps to the last focusable inside the
  // dialog instead of escaping into the page behind the modal.
  await page.keyboard.press("Shift+Tab");
  const focusInsideDrawer = await page.evaluate(
    () => !!document.activeElement?.closest("[data-cart-drawer]"),
  );
  expect(focusInsideDrawer).toBe(true);

  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(addButton).toBeFocused();
  await assertNoCspViolations(page, "cart drawer keyboard flow");
});

test("checkout errors are announced", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installCspProbe(page);
  await ensureStoreReady(page);

  await page.goto("/products/merino-wool-beanie");
  await page.getByRole("button", { name: "Add to cart" }).click();
  await expect(page.getByRole("dialog", { name: "Cart" })).toBeVisible();
  await page.goto("/cart");
  await page.getByRole("button", { name: /Demo checkout/ }).click();
  await expect(page).toHaveURL(/\/pay\/otk_/);

  await page.locator("#email").fill("buyer@example.com");
  await page.locator("#outcome").selectOption("decline");
  await page.getByRole("button", { name: /^Pay / }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(/declin/i);
  await assertNoCspViolations(page, "demo decline error");
});

test("mobile cart and checkout flow is usable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installCspProbe(page);
  await ensureStoreReady(page);

  await page.goto("/products/merino-wool-beanie");
  await page.getByRole("button", { name: "Add to cart" }).click();
  const drawer = page.getByRole("dialog", { name: "Cart" });
  await expect(drawer).toBeVisible();
  const viewCart = drawer.getByRole("link", { name: "View full cart" });
  await expect(viewCart).toBeVisible();
  await viewCart.click();
  await expect(page).toHaveURL(/\/cart$/);
  await expect(page.getByRole("heading", { name: "Your cart" })).toBeVisible();

  await page.getByRole("button", { name: /Demo checkout/ }).click();
  await expect(page).toHaveURL(/\/pay\/otk_/);
  const emailField = page.getByLabel("Email for the order confirmation");
  await expect(emailField).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pay / })).toBeVisible();

  await emailField.fill("mobile@example.com");
  await page.locator("#outcome").selectOption("decline");
  await page.getByRole("button", { name: /^Pay / }).click();
  await expect(page.getByRole("alert")).toBeVisible();

  await page.locator("#email").fill("mobile@example.com");
  await page.locator("#outcome").selectOption("approve");
  await page.getByRole("button", { name: /^Pay / }).click();
  await expect(page).toHaveURL(/\/order\/otk_/);
  await expect(
    page.getByRole("heading", { name: "Thank you! Your order is confirmed." }),
  ).toBeVisible();
  await assertNoCspViolations(page, "mobile checkout");
});
