import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { listOrders } from '../../../features/orders/db';
import { parseOrderFilters, orderFilterClause } from '../../../features/orders/filter';
import { getConfig, toMajorUnits, currencyDecimals } from '../../../config';
import { orderReference } from '../../../features/orders/number';
import { csvField } from '../../../features/orders/csv';

export const prerender = false;

// Minor units → major-unit string, scaled by the order's own currency.
const money = (cents: number, currency: string): string =>
  toMajorUnits(cents, currency).toFixed(currencyDecimals(currency));

// GET /admin/orders/export.csv — download all orders as CSV.
//
// The header row is a human label row, so it follows the admin language. The
// cells stay machine values (ISO-ish timestamps, status codes, plain decimals),
// so a spreadsheet or bookkeeping import reads them the same in every language.
export const GET: APIRoute = async ({ url, locals }) => {
  const { t } = locals.i18n;
  // Parsed with the same helpers the list page uses, so "Export these" returns
  // exactly the rows the merchant was looking at.
  const filter = orderFilterClause(parseOrderFilters(url.searchParams));
  const orders = await listOrders(env.DB, 100_000, 'created_at DESC', 0, filter);
  const onCfg = getConfig().orderNumber;

  const header = [
    t('adminOrders.export.order'),
    t('adminOrders.export.date'),
    t('adminOrders.export.email'),
    t('adminOrders.export.status'),
    t('adminOrders.export.fulfillment'),
    t('adminOrders.export.subtotal'),
    t('adminOrders.export.shipping'),
    t('adminOrders.export.discount'),
    t('adminOrders.export.tax'),
    t('adminOrders.export.total'),
    t('adminOrders.export.currency'),
    // Both refund components, so a bookkeeper can tell money the provider sent
    // back from money the merchant returned by hand. Net is what actually
    // stayed, and is the figure the dashboard's revenue agrees with.
    t('adminOrders.export.providerRefunded'),
    t('adminOrders.export.externallyRefunded'),
    t('adminOrders.export.totalRefunded'),
    t('adminOrders.export.net'),
    t('adminOrders.export.refundState'),
    t('adminOrders.export.refundReview'),
    t('adminOrders.export.carrier'),
    t('adminOrders.export.tracking'),
    t('adminOrders.export.shipments'),
    t('adminOrders.export.shippedUnits'),
    t('adminOrders.export.totalUnits'),
    t('adminOrders.export.trackingNumbers'),
  ];
  const rows = orders.map((o) => [
    orderReference(o.public_id, o.id, onCfg),
    o.created_at,
    o.email ?? '',
    o.status,
    o.fulfillment_status,
    // subtotal = total − shipping − tax + discount
    money(o.amount_total_cents - o.shipping_cents - o.tax_cents + o.discount_cents, o.currency),
    money(o.shipping_cents, o.currency),
    money(o.discount_cents, o.currency),
    money(o.tax_cents, o.currency),
    money(o.amount_total_cents, o.currency),
    o.currency.toUpperCase(),
    money(o.provider_refunded_cents, o.currency),
    money(o.external_refunded_cents, o.currency),
    money(o.refunded_cents, o.currency),
    money(o.amount_total_cents - o.refunded_cents, o.currency),
    o.refunded_cents === 0
      ? 'none'
      : o.refunded_cents >= o.amount_total_cents
        ? 'full'
        : 'partial',
    o.refund_review_reason && !o.refund_reviewed_at ? o.refund_review_reason : '',
    o.tracking_carrier ?? '',
    o.tracking_number ?? '',
    String(o.shipment_count ?? 0),
    String(o.shipped_units ?? 0),
    String(o.shippable_units ?? 0),
    o.tracking_numbers ?? '',
  ]);

  const csv = [header, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="orders.csv"',
    },
  });
};
