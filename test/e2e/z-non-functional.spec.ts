import { expect, test, type Page } from "@playwright/test";
import {
  ADMIN_PASSWORD,
  assertNoCspViolations,
  assertNoHorizontalOverflow,
  auditA11y,
  ensureStoreReady,
  installCspProbe,
} from "./audit";

// Runs after store.spec.ts (z- prefix) so the store is already set up when the
// full E2E suite runs. Each helper still bootstraps on its own, so the file is
// runnable on a fresh state directory too.

async function signInAsAdmin(page: Page) {
  await page.goto("/admin");
  if (/\/admin\/login$/.test(page.url())) {
    await page.locator('input[name="password"]').fill(ADMIN_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
  }
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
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
