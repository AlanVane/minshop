import { expect, it } from "vitest";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { getConfig } from "../../../config";
import { createI18n } from "../../../i18n/core";
import DemoCheckout from "./DemoCheckout.astro";

// AstroContainer renders this isolated component without the Cloudflare adapter;
// middleware provides `locals.i18n` in production.
const i18n = createI18n("zh-TW");
const pending = {
  amount_total_cents: 1200,
  currency: "usd",
  shipping_cents: 0,
  items: "[]",
  email: null,
};

it("shows the runtime store name and falls back to the configured name", async () => {
  const container = await AstroContainer.create();
  const renamed = await container.renderToString(DemoCheckout, {
    props: { pending, storeName: "Renamed Leather Shop" },
    locals: { i18n } as App.Locals,
  });
  expect(renamed).toContain("Renamed Leather Shop");
  expect(
    await container.renderToString(DemoCheckout, {
      props: { pending },
      locals: { i18n } as App.Locals,
    }),
  ).toContain(getConfig().storeName);
});

it("shows shipping when charged and tolerates a malformed item snapshot", async () => {
  const container = await AstroContainer.create();
  const html = await container.renderToString(DemoCheckout, {
    props: { pending: { ...pending, shipping_cents: 500, items: "not-json" } },
    locals: { i18n } as App.Locals,
  });
  expect(html).toContain(i18n.t("checkout.demo.shipping"));
});

it("keeps the submitted email visible after a declined demo payment", async () => {
  const container = await AstroContainer.create();
  const html = await container.renderToString(DemoCheckout, {
    props: {
      pending: { ...pending, email: "previous@example.invalid" },
      declined: "付款失敗",
      email: "edited@example.invalid",
    },
    locals: { i18n } as App.Locals,
  });
  expect(html).toContain('value="edited@example.invalid"');
  expect(html).not.toContain('value="previous@example.invalid"');
});
