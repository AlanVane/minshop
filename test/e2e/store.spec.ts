import { Buffer } from "node:buffer";
import { expect, test, type Page } from "@playwright/test";

const ADMIN_PASSWORD = "e2e-admin-password";
const BUYER_EMAIL = "e2e-buyer@example.com";
const MEMBER_CODE = "e2e-member-code-1234";
// 1x1 transparent PNG: enough for the media library upload path.
const PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

// One isolated Worker carries the whole journey in order: first-run setup seeds
// the catalog, the shopper checks out, then the merchant signs in to inspect the
// order and exercise catalog, content, settings, media, fulfillment, and member
// access flows. Serial mode turns a failure into an early stop instead of a
// cascade of unrelated assertions.
test.describe.configure({ mode: "serial" });

async function signInAsAdmin(page: Page) {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login$/);
  await page.locator('input[name="password"]').fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
}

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

test("admin category CRUD is reflected in the storefront category page", async ({
  page,
}) => {
  await page.goto("/categories/apparel");
  await expect(page.getByRole("heading", { name: "Apparel" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Merino Wool Beanie/ }),
  ).toBeVisible();

  await signInAsAdmin(page);
  await page.getByRole("link", { name: "Categories" }).click();
  await expect(page.getByRole("heading", { name: "Categories" })).toBeVisible();
  await page.getByRole("link", { name: "New category" }).click();
  await expect(
    page.getByRole("heading", { name: "New category" }),
  ).toBeVisible();
  await page.locator("#name").fill("E2E Outdoors");
  await page.locator("#slug").fill("e2e-outdoors");
  await page.getByRole("button", { name: "Create category" }).click();

  await expect(page).toHaveURL(/\/admin\/categories$/);
  const createdRow = page
    .locator("tbody tr")
    .filter({ hasText: "E2E Outdoors" });
  await expect(createdRow).toBeVisible();
  await expect(createdRow).toContainText("e2e-outdoors");

  await page.goto("/categories/e2e-outdoors");
  await expect(
    page.getByRole("heading", { name: "E2E Outdoors" }),
  ).toBeVisible();
  await expect(
    page.getByText("No products in this category yet."),
  ).toBeVisible();

  await page.goto("/admin/categories");
  await page
    .locator("tbody tr")
    .filter({ hasText: "E2E Outdoors" })
    .getByRole("link", { name: "Edit" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Edit category" }),
  ).toBeVisible();
  await page.locator("#name").fill("E2E Outdoors Renamed");
  await page.getByRole("button", { name: "Save changes" }).click();

  await expect(page).toHaveURL(/\/admin\/categories$/);
  const renamedRow = page
    .locator("tbody tr")
    .filter({ hasText: "E2E Outdoors Renamed" });
  await expect(renamedRow).toBeVisible();
  await page.goto("/categories/e2e-outdoors");
  await expect(
    page.getByRole("heading", { name: "E2E Outdoors Renamed" }),
  ).toBeVisible();

  await page.goto("/admin/categories");
  const deleteRow = page
    .locator("tbody tr")
    .filter({ hasText: "E2E Outdoors Renamed" });
  page.once("dialog", (dialog) => dialog.accept());
  await deleteRow.getByRole("button", { name: "Delete" }).click();
  await expect(deleteRow).toHaveCount(0);
  const gone = await page.goto("/categories/e2e-outdoors");
  expect(gone?.status()).toBe(404);
});

test("admin pages preview and publish Markdown, and navigation links it on the storefront", async ({
  page,
}) => {
  await signInAsAdmin(page);
  await page.getByRole("link", { name: "Pages" }).click();
  await expect(page.getByRole("heading", { name: "Pages" })).toBeVisible();
  await page.getByRole("link", { name: "New page" }).click();
  await expect(page.getByRole("heading", { name: "New page" })).toBeVisible();
  await page.locator('input[name="title"]').fill("E2E About");
  await page.locator('input[name="slug"]').fill("e2e-about");
  await page.getByRole("button", { name: "Create draft" }).click();

  await expect(page).toHaveURL(/\/admin\/pages\/page_[^/]+\/edit$/);
  await expect(page.getByRole("heading", { name: "Edit page" })).toBeVisible();
  await page
    .locator('textarea[name="body_markdown"]')
    .fill("## Made with care\n\nThis is **E2E** content.");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const preview = page.locator("[data-preview]");
  await expect(
    preview.getByRole("heading", { name: "Made with care" }),
  ).toBeVisible();
  await expect(preview.locator("strong")).toHaveText("E2E");

  await page.locator('input[name="published"]').check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/pages\/page_[^/]+\/edit\?saved=1$/);
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();

  await page.goto("/pages/e2e-about");
  await expect(page.getByRole("heading", { name: "E2E About" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Made with care" }),
  ).toBeVisible();
  await expect(page.locator("strong", { hasText: "E2E" })).toBeVisible();

  await page.goto("/admin/navigation");
  await expect(page.getByRole("heading", { name: "Navigation" })).toBeVisible();
  await page.locator('select[name="target_type"]').selectOption("page");
  await page
    .locator('select[name="target_id_page"]')
    .selectOption({ label: "E2E About" });
  await page.locator('[data-add-item] input[name="label"]').fill("About Us");
  await page.locator('select[name="location"]').selectOption("footer");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("Navigation updated.")).toBeVisible();
  const footerList = page.locator('ul[data-menu-list="footer"]');
  await expect(footerList.getByText("About Us", { exact: true })).toBeVisible();

  await page.goto("/pages/e2e-about");
  const footerLink = page
    .locator("footer")
    .getByRole("link", { name: "About Us" });
  await expect(footerLink).toHaveAttribute("href", "/pages/e2e-about");
  await footerLink.click();
  await expect(page).toHaveURL(/\/pages\/e2e-about$/);

  await page.goto("/admin/navigation");
  const navRow = page
    .locator('ul[data-menu-list="footer"] li')
    .filter({ hasText: "About Us" });
  await navRow.locator("details summary").click();
  await navRow.locator('input[name="label"]').fill("Our Story");
  await navRow.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Navigation updated.")).toBeVisible();
  await expect(
    page
      .locator('ul[data-menu-list="footer"] li')
      .filter({ hasText: "Our Story" }),
  ).toBeVisible();

  await page.goto("/pages/e2e-about");
  await expect(
    page.locator("footer").getByRole("link", { name: "Our Story" }),
  ).toBeVisible();

  await page.goto("/admin/navigation");
  const removeRow = page
    .locator('ul[data-menu-list="footer"] li')
    .filter({ hasText: "Our Story" });
  page.once("dialog", (dialog) => dialog.accept());
  await removeRow.getByRole("button", { name: "Remove Our Story" }).click();
  await expect(page.getByText("Navigation updated.")).toBeVisible();
  await expect(
    page.locator('ul[data-menu-list="footer"]').getByText("Our Story"),
  ).toHaveCount(0);

  await page.goto("/pages/e2e-about");
  await expect(
    page.locator("footer").getByRole("link", { name: "Our Story" }),
  ).toHaveCount(0);

  await page.goto("/admin/pages");
  const pageRow = page.locator("tbody tr").filter({ hasText: "E2E About" });
  await expect(pageRow).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await pageRow.getByRole("button", { name: "Delete" }).click();
  await expect(pageRow).toHaveCount(0);
  const gone = await page.goto("/pages/e2e-about");
  expect(gone?.status()).toBe(404);
});

test("admin settings inline save updates store identity and announcement on the storefront", async ({
  page,
}) => {
  await signInAsAdmin(page);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();

  const general = page.locator("#general");
  const storeForm = general
    .locator("form")
    .filter({ has: page.locator('input[name="store_name"]') });
  await storeForm.locator('input[name="store_name"]').fill("E2E Store Renamed");
  await storeForm.getByRole("button", { name: "Save", exact: true }).click();
  await expect(general.getByText("Saved ✓", { exact: true })).toBeVisible();
  await expect(general.locator('input[name="store_name"]')).toHaveValue(
    "E2E Store Renamed",
  );

  const announcementForm = general
    .locator("form")
    .filter({ has: page.locator('input[name="announcement"]') });
  await announcementForm
    .locator('input[name="announcement"]')
    .fill("E2E Free Shipping");
  await announcementForm
    .locator('input[name="announcement_href"]')
    .fill("/products/merino-wool-beanie");
  await announcementForm
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect(general.getByText("Saved ✓", { exact: true })).toBeVisible();

  await page.goto("/");
  await expect(
    page.getByRole("link", { name: "E2E Store Renamed" }),
  ).toBeVisible();
  const announcement = page.getByRole("link", { name: "E2E Free Shipping" });
  await expect(announcement).toBeVisible();
  await expect(announcement).toHaveAttribute(
    "href",
    "/products/merino-wool-beanie",
  );

  await page.goto("/admin/settings");
  const restoreForm = page
    .locator("#general form")
    .filter({ has: page.locator('input[name="store_name"]') });
  await restoreForm.locator('input[name="store_name"]').fill("E2E Store");
  await restoreForm.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.locator("#general").getByText("Saved ✓", { exact: true }),
  ).toBeVisible();
  const clearForm = page
    .locator("#general form")
    .filter({ has: page.locator('input[name="announcement"]') });
  await clearForm.locator('input[name="announcement"]').fill("");
  await clearForm.locator('input[name="announcement_href"]').fill("");
  await clearForm.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.locator("#general").getByText("Saved ✓", { exact: true }),
  ).toBeVisible();
});

test("media library uploads, trashes, and permanently deletes an image", async ({
  page,
}) => {
  await signInAsAdmin(page);
  await page.getByRole("link", { name: "Media" }).click();
  await expect(page.getByRole("heading", { name: "Media" })).toBeVisible();
  await page.locator('input[name="files"]').setInputFiles({
    name: "e2e-pixel.png",
    mimeType: "image/png",
    buffer: PIXEL_PNG,
  });
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/media$/);

  const item = page.locator("main li").filter({ hasText: "e2e-pixel.png" });
  await expect(item).toBeVisible();
  await expect(item).toContainText("1 × 1");
  await expect(item).toContainText("Unused");
  await expect(item.locator("img")).toHaveAttribute(
    "src",
    /\/images\/media\/[0-9a-f]{20}\.png$/,
  );
  await item.getByRole("button", { name: "Move to trash" }).click();
  await expect(page).toHaveURL(/\/admin\/media$/);
  await expect(
    page.locator("main li").filter({ hasText: "e2e-pixel.png" }),
  ).toHaveCount(0);

  await page.getByRole("link", { name: /^Trash/ }).click();
  await expect(page).toHaveURL(/\/admin\/media\?view=trash$/);
  const trashed = page.locator("main li").filter({ hasText: "e2e-pixel.png" });
  await expect(trashed).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await trashed.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page).toHaveURL(/\/admin\/media\?view=trash$/);
  await expect(
    page.locator("main li").filter({ hasText: "e2e-pixel.png" }),
  ).toHaveCount(0);
  await expect(page.getByText("The trash is empty.")).toBeVisible();
});

test("admin order fulfillment creates a package, ships it with tracking, and reopens it", async ({
  page,
}) => {
  await signInAsAdmin(page);
  await page.getByRole("link", { name: "Orders" }).click();
  const orderRow = page.locator("tbody tr").filter({ hasText: BUYER_EMAIL });
  await expect(orderRow).toBeVisible();
  await orderRow.getByRole("link", { name: /^#\d+$/ }).click();
  await expect(page).toHaveURL(/\/admin\/orders\/ord_/);
  await expect(
    page.getByRole("heading", { name: "Fulfillment" }),
  ).toBeVisible();
  await expect(
    page.getByText("Awaiting dispatch", { exact: true }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Create package", exact: true })
    .click();
  await expect(page).toHaveURL(
    /\/admin\/orders\/ord_[^/]+\/shipments\/shp_[^/?]+/,
  );
  await expect(
    page.getByText("Package created.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Merino Wool Beanie").first()).toBeVisible();
  await expect(page.getByText("Pending", { exact: true })).toBeVisible();

  await page.locator('select[name="carrier"]').selectOption("royal_mail");
  await page.locator('input[name="tracking_number"]').fill("E2E-TRACK-123");
  await page.getByRole("button", { name: "Mark shipped", exact: true }).click();
  await expect(page.getByText("Shipped", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "E2E-TRACK-123", exact: true }),
  ).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Mark pending", exact: true }).click();
  await expect(page.getByText("Pending", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back to order" }).click();
  await expect(page).toHaveURL(/\/admin\/orders\/ord_/);
  await expect(
    page.getByText("Awaiting dispatch", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Package 1" })).toBeVisible();
});

test("admin member access gates a selected product by code and invalidates disabled sessions", async ({
  page,
}) => {
  await signInAsAdmin(page);
  await page.getByRole("link", { name: "Products" }).click();
  await page.getByRole("link", { name: "New product" }).click();
  await page.locator("#name").fill("E2E Members Product");
  await page.locator("#slug").fill("e2e-members-product");
  await page.locator("#description").fill("Created by the browser E2E suite.");
  await page.locator("#price").fill("15.00");
  await page.locator("#stock").fill("5");
  await page.locator('input[name="requires_shipping"]').uncheck();
  await page.locator('input[name="members_only"]').check();
  await page.getByRole("button", { name: "Create product" }).click();
  await expect(
    page.locator("tbody tr").filter({ hasText: "E2E Members Product" }),
  ).toBeVisible();

  await page.getByRole("link", { name: "Member access" }).click();
  await expect(
    page.getByRole("heading", { name: "Member access" }),
  ).toBeVisible();
  await page
    .locator('input[name="member_access_mode"][value="selective"]')
    .check();
  await page.getByRole("button", { name: "Save mode" }).click();
  await expect(page).toHaveURL(/\/admin\/member-access\?saved=mode$/);
  await expect(page.getByText("Access mode saved.")).toBeVisible();

  await page.locator('input[name="label"]').fill("E2E Members");
  await page.locator('input[name="code"]').fill(MEMBER_CODE);
  await page.getByRole("button", { name: "Create code" }).click();
  await expect(page).toHaveURL(/\/admin\/member-access\?saved=code$/);
  await expect(page.getByText("Access code created.")).toBeVisible();
  await expect(
    page.locator("tbody tr").filter({ hasText: "E2E Members" }),
  ).toContainText("Enabled");

  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "All products" }),
  ).toBeVisible();
  await expect(page.locator("main")).not.toContainText("E2E Members Product");

  await page.goto("/products/e2e-members-product");
  await expect(page).toHaveURL(
    /\/login\?next=%2Fproducts%2Fe2e-members-product$/,
  );
  await expect(page.getByLabel("Members’ access code")).toBeVisible();

  await page.locator("#member-code").fill("wrong-member-code-1234");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/login\?error=1&next=/);
  await expect(page.getByText(/access code wasn/)).toBeVisible();

  await page.locator("#member-code").fill(MEMBER_CODE);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/products\/e2e-members-product$/);
  await expect(
    page.getByRole("heading", { name: "E2E Members Product" }),
  ).toBeVisible();

  await page.goto("/admin/member-access");
  const codeRow = page.locator("tbody tr").filter({ hasText: "E2E Members" });
  await codeRow.getByRole("button", { name: "Disable" }).click();
  await expect(codeRow).toContainText("Disabled");
  await page.goto("/products/e2e-members-product");
  await expect(page).toHaveURL(
    /\/login\?next=%2Fproducts%2Fe2e-members-product$/,
  );
});
