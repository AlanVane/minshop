import { expect, test, type Page } from "@playwright/test";

const ADMIN_PASSWORD = "e2e-admin-password";
const BUYER_EMAIL = "e2e-buyer@example.com";

// One isolated Worker carries the whole journey in order: first-run setup seeds
// the catalog, the shopper checks out, then the merchant signs in to inspect the
// order and exercise product CRUD. Serial mode turns a failure into an early stop
// instead of a cascade of unrelated assertions.
test.describe.configure({ mode: "serial" });

async function addProductToCart(page: Page, productName: string) {
  await page.getByRole("button", { name: "Add to cart" }).click();
  const drawer = page.getByRole("dialog", { name: "Cart" });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText(productName);
}

test("first-run setup wizard bootstraps the admin and seeds the demo catalog", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/admin\/setup$/);
  await expect(
    page.getByRole("heading", { name: "Set up your store" }),
  ).toBeVisible();

  await page.locator('input[name="store_name"]').fill("E2E Store");
  await page.locator('input[name="time_zone"]').fill("UTC");
  await page.locator('input[name="admin_password"]').fill(ADMIN_PASSWORD);
  await page.locator('input[name="seed_demo"]').check();
  await page.getByRole("button", { name: "Finish setup" }).click();

  await expect(page).toHaveURL(/\/admin\?msg=setup-complete$/);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(page.getByRole("link", { name: "E2E Store" })).toBeVisible();

  await page.getByRole("link", { name: "Products" }).click();
  await expect(page.getByRole("heading", { name: "Products" })).toBeVisible();
  await expect(
    page.locator("tbody tr").filter({ hasText: "Merino Wool Beanie" }),
  ).toBeVisible();
});

test("storefront search, add to cart drawer, cart update and remove", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "All products" }),
  ).toBeVisible();
  await expect(page.locator("main li").first()).toBeVisible();

  const search = page.locator("header").getByRole("search");
  await search.locator('input[name="q"]').fill("beanie");
  await search.locator('input[name="q"]').press("Enter");
  await expect(page).toHaveURL(/\/search\?q=beanie/);
  await expect(
    page.getByRole("heading", { name: "beanie", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/1 result for/)).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Merino Wool Beanie/ }),
  ).toBeVisible();

  await page.getByRole("link", { name: /Merino Wool Beanie/ }).click();
  await expect(
    page.getByRole("heading", { name: "Merino Wool Beanie" }),
  ).toBeVisible();
  await addProductToCart(page, "Merino Wool Beanie");

  const drawer = page.getByRole("dialog", { name: "Cart" });
  await drawer.getByRole("link", { name: "View full cart" }).click();
  await expect(page).toHaveURL(/\/cart$/);
  await expect(page.getByRole("heading", { name: "Your cart" })).toBeVisible();

  const merinoRow = page
    .locator("main li")
    .filter({ hasText: "Merino Wool Beanie" });
  await expect(merinoRow).toBeVisible();
  await merinoRow.getByLabel("Quantity").fill("2");
  await merinoRow.getByRole("button", { name: "Update" }).click();
  await expect(page.locator("[data-cart-count-label]")).toContainText("(2)");
  await expect(
    page
      .locator("main li")
      .filter({ hasText: "Merino Wool Beanie" })
      .getByLabel("Quantity"),
  ).toHaveValue("2");

  await page.goto("/products/canvas-tote-bag");
  await expect(
    page.getByRole("heading", { name: "Canvas Tote Bag" }),
  ).toBeVisible();
  await addProductToCart(page, "Canvas Tote Bag");
  await page
    .getByRole("dialog", { name: "Cart" })
    .getByRole("link", { name: "View full cart" })
    .click();
  await expect(page).toHaveURL(/\/cart$/);
  await expect(
    page.locator("main li").filter({ hasText: "Canvas Tote Bag" }),
  ).toBeVisible();

  const toteRow = page
    .locator("main li")
    .filter({ hasText: "Canvas Tote Bag" });
  await toteRow.getByRole("button", { name: "Remove" }).click();
  await expect(
    page.locator("main li").filter({ hasText: "Canvas Tote Bag" }),
  ).toHaveCount(0);
  await expect(
    page.locator("main li").filter({ hasText: "Merino Wool Beanie" }),
  ).toBeVisible();
  await expect(page.locator("[data-cart-count-label]")).toContainText("(2)");
});

test("demo checkout settles an order and clears the cart", async ({ page }) => {
  await page.goto("/products/merino-wool-beanie");
  await expect(
    page.getByRole("heading", { name: "Merino Wool Beanie" }),
  ).toBeVisible();
  await addProductToCart(page, "Merino Wool Beanie");
  await page.goto("/cart");
  await expect(page.getByRole("heading", { name: "Your cart" })).toBeVisible();

  await page.getByRole("button", { name: /Demo checkout/ }).click();
  await expect(page).toHaveURL(/\/pay\/otk_/);
  await expect(
    page.getByText("Demo checkout — not a real payment"),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Checkout" })).toBeVisible();

  await page.getByLabel("Email for the order confirmation").fill(BUYER_EMAIL);
  await page.getByRole("button", { name: /^Pay / }).click();

  await expect(page).toHaveURL(/\/order\/otk_/);
  await expect(
    page.getByRole("heading", { name: "Thank you! Your order is confirmed." }),
  ).toBeVisible();
  await expect(page.getByText(`Order email: ${BUYER_EMAIL}`)).toBeVisible();
  await expect(page.getByText("Merino Wool Beanie")).toBeVisible();
  await expect(page.getByText("Paid with Demo (no charge)")).toBeVisible();
  await expect(page.locator("[data-cart-count-label]")).toHaveText("");
});

test("admin login, order inspection, and product CRUD", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login$/);
  await expect(
    page.getByRole("heading", { name: "Admin sign in" }),
  ).toBeVisible();

  await page.locator('input[name="password"]').fill("wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Incorrect password.")).toBeVisible();

  await page.locator('input[name="password"]').fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  await page.getByRole("link", { name: "Orders" }).click();
  await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
  const orderRow = page.locator("tbody tr").filter({ hasText: BUYER_EMAIL });
  await expect(orderRow).toBeVisible();
  await orderRow.getByRole("link", { name: /^#\d+$/ }).click();
  await expect(page).toHaveURL(/\/admin\/orders\/ord_/);
  await expect(page.getByText(BUYER_EMAIL).first()).toBeVisible();
  await expect(page.getByText("Demo (no charge)")).toBeVisible();
  await expect(page.getByText("Merino Wool Beanie").first()).toBeVisible();

  await page.getByRole("link", { name: "Products" }).click();
  await page.getByRole("link", { name: "New product" }).click();
  await expect(
    page.getByRole("heading", { name: "New product" }),
  ).toBeVisible();

  await page.locator("#name").fill("E2E Test Product");
  await page.locator("#slug").fill("e2e-test-product");
  await page.locator("#description").fill("Created by the browser E2E suite.");
  await page.locator("#price").fill("12.50");
  await page.locator("#stock").fill("5");
  await page.getByRole("button", { name: "Create product" }).click();

  await expect(page).toHaveURL(/\/admin\/products$/);
  const createdRow = page
    .locator("tbody tr")
    .filter({ hasText: "E2E Test Product" });
  await expect(createdRow).toBeVisible();
  await expect(createdRow).toContainText("12.50");
  await expect(createdRow).toContainText("5");

  await page.goto("/products/e2e-test-product");
  await expect(
    page.getByRole("heading", { name: "E2E Test Product" }),
  ).toBeVisible();

  await page.goto("/admin/products");
  const editRow = page
    .locator("tbody tr")
    .filter({ hasText: "E2E Test Product" });
  await editRow.getByRole("link", { name: "Edit" }).click();
  await expect(
    page.getByRole("heading", { name: "Edit product" }),
  ).toBeVisible();
  await page.locator("#name").fill("E2E Test Product Renamed");
  await page
    .locator("#product-form")
    .getByRole("button", { name: "Save changes" })
    .click();

  await expect(page).toHaveURL(/\/admin\/products$/);
  await expect(
    page.locator("tbody tr").filter({ hasText: "E2E Test Product Renamed" }),
  ).toBeVisible();

  const deleteRow = page
    .locator("tbody tr")
    .filter({ hasText: "E2E Test Product Renamed" });
  page.once("dialog", (dialog) => dialog.accept());
  await deleteRow.getByRole("button", { name: "Delete" }).click();
  await expect(deleteRow).toHaveCount(0);

  const gone = await page.goto("/products/e2e-test-product");
  expect(gone?.status()).toBe(404);
});
