/**
 * Royal Mail Click & Drop — push paid orders into C&D for dashboard labelling,
 * then poll for print/despatch so we can fulfill in minshop.
 *
 * There is **no webhook** for custom API integrations (Shopify/eBay native
 * channels are updated by Royal Mail on their side). We poll
 * `GET /orders/{orderIdentifier}` from Admin sync and the Worker cron.
 *
 * Non-OBA accounts cannot fetch postage-label PDFs via the API
 * (`GET /orders/{id}/label` is OBA-only). Tracking + fulfill is the sync path.
 *
 * API: https://api.parcel.royalmail.com/ (Bearer integration key)
 * Docs: https://api.parcel.royalmail.com/doc/v1/click-and-drop-api-v1.yaml
 */

import { enI18n, type I18n } from "../../i18n/core.ts";
import { toMajorUnits } from "../../money.ts";
import { toIso3 } from "./iso3.ts";
import type { Order, OrderItem, ShippingAddress } from "../orders/db.ts";
import { fetchWithTimeout } from '../http/timeout.ts';

const API_BASE = "https://api.parcel.royalmail.com/api/v1";
/** C&D merchant UI — order detail path uses the numeric orderIdentifier. */
const DASHBOARD_ORDER = "https://business.parcel.royalmail.com/orders";

/**
 * How long a local push claim fences the remote create. Long enough to cover a
 * slow POST, short enough that a crashed request self-heals without an admin
 * clearing anything by hand.
 */
export const CLICK_DROP_PUSH_LEASE_SECONDS = 10 * 60;

/** Royal Mail's per-item ceiling for a Click & Drop order. */
export const CLICK_DROP_MAX_WEIGHT_GRAMS = 30_000;

/** Parse D1's naive UTC `YYYY-MM-DD HH:MM:SS` (or ISO) as epoch milliseconds. */
function parseUtcTimestamp(value: string): number {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  return Date.parse(
    /Z$|[+-]\d{2}:\d{2}$/.test(normalized) ? normalized : `${normalized}Z`,
  );
}

/**
 * True while another request holds an unexpired push claim: a push is in
 * flight and the UI must not offer a second one. A recorded C&D id is not a
 * claim — that order is already pushed, which the caller checks separately.
 */
export function isClickDropPushClaimActive(
  pushedAt: string | null,
  now = Date.now(),
): boolean {
  if (!pushedAt) return false;
  const claimedAt = parseUtcTimestamp(pushedAt);
  if (Number.isNaN(claimedAt)) return false;
  return now - claimedAt < CLICK_DROP_PUSH_LEASE_SECONDS * 1000;
}

export type ClickDropResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: string;
      uncertain?: boolean;
      /** The remote order no longer exists; retrying cannot help. */
      notFound?: boolean;
    };

export interface ClickDropPushResult {
  orderIdentifier: number;
  orderReference: string | null;
  /** Best-effort deep link into the Click & Drop UI for this order. */
  dashboardUrl: string;
  trackingNumber: string | null;
}

export function clickDropDashboardUrl(orderIdentifier: number): string {
  return `${DASHBOARD_ORDER}/${orderIdentifier}`;
}

/** Orders list with a reference hint when the SPA path is unavailable. */
export function clickDropOrdersListUrl(): string {
  return `${DASHBOARD_ORDER}/`;
}

export function packageFormatForWeightGrams(grams: number): string {
  if (grams <= 100) return "letter";
  if (grams <= 750) return "largeLetter";
  if (grams <= 2000) return "smallParcel";
  if (grams <= 20000) return "mediumParcel";
  return "largeParcel";
}

export interface ClickDropPushInput {
  order: Pick<
    Order,
    | "public_id"
    | "email"
    | "amount_total_cents"
    | "shipping_cents"
    | "discount_cents"
    | "tax_cents"
    | "currency"
    | "shipping_weight_grams"
    | "created_at"
  >;
  shipTo: ShippingAddress;
  items: Array<
    Pick<OrderItem, "name" | "price_cents" | "quantity"> & {
      /** Per-unit product weight; falls back to a share of the packed weight. */
      weightGrams?: number | null;
      hsCode?: string | null;
      originCountryCode?: string | null;
      customsDescription?: string | null;
      sku?: string | null;
    }
  >;
}

/** Pure: CreateOrdersRequest body (no credentials). */
export function buildClickDropCreatePayload(
  input: ClickDropPushInput,
): Record<string, unknown> {
  const { order, shipTo, items } = input;
  const currency = (order.currency || "GBP").toUpperCase();
  const subtotalCents = Math.max(
    0,
    order.amount_total_cents -
      order.shipping_cents -
      order.tax_cents +
      order.discount_cents,
  );
  // Line-item sum is preferred for subtotal when present.
  const linesCents = items.reduce(
    (s, it) => s + it.price_cents * it.quantity,
    0,
  );
  const goodsCents = linesCents > 0 ? linesCents : subtotalCents;

  if (order.shipping_weight_grams == null) {
    throw new Error(
      "Click & Drop requires a packed weight before a label can be bought.",
    );
  }
  const weightGrams = Math.max(1, order.shipping_weight_grams);
  if (weightGrams > CLICK_DROP_MAX_WEIGHT_GRAMS) {
    throw new Error(
      `Click & Drop cannot create a label above ${CLICK_DROP_MAX_WEIGHT_GRAMS} g.`,
    );
  }
  const ref = (order.public_id ?? `order-${order.created_at}`).slice(0, 40);

  // No per-item weights: spread the packed weight across every unit, not every
  // line, so quantity 3 of one product still splits into three.
  const totalUnits = items.reduce((s, it) => s + Math.max(1, it.quantity), 0);
  const fallbackUnitWeight = Math.max(
    1,
    Math.round(weightGrams / Math.max(1, totalUnits)),
  );

  const contents =
    items.length > 0
      ? items.map((it) => {
          const originCountryCode = toIso3(it.originCountryCode);
          return {
            name: it.name.slice(0, 800),
            quantity: it.quantity,
            unitValue: toMajorUnits(it.price_cents, currency),
            unitWeightInGrams: Math.max(
              1,
              Math.round(it.weightGrams ?? fallbackUnitWeight),
            ),
            ...(it.customsDescription && {
              customsDescription: it.customsDescription,
            }),
            ...(it.hsCode && { customsCode: it.hsCode }),
            ...(originCountryCode && { originCountryCode }),
            ...(it.sku && { SKU: it.sku }),
          };
        })
      : [
          {
            name: "Order goods",
            quantity: 1,
            unitValue: toMajorUnits(goodsCents, currency),
            unitWeightInGrams: weightGrams,
          },
        ];

  return {
    items: [
      {
        orderReference: ref,
        recipient: {
          address: {
            fullName: (shipTo.name ?? "Customer").slice(0, 210),
            addressLine1: (shipTo.line1 ?? "").slice(0, 100),
            ...(shipTo.line2 && { addressLine2: shipTo.line2.slice(0, 100) }),
            city: (shipTo.city ?? "").slice(0, 100),
            ...(shipTo.state && { county: shipTo.state.slice(0, 100) }),
            ...(shipTo.postal && { postcode: shipTo.postal.slice(0, 20) }),
            countryCode: (shipTo.country ?? "GB").toUpperCase().slice(0, 3),
          },
          ...(order.email && { emailAddress: order.email.slice(0, 254) }),
        },
        packages: [
          {
            weightInGrams: weightGrams,
            packageFormatIdentifier: packageFormatForWeightGrams(weightGrams),
            contents,
          },
        ],
        orderDate: isoOrderDate(order.created_at),
        subtotal: toMajorUnits(goodsCents, currency),
        shippingCostCharged: toMajorUnits(order.shipping_cents, currency),
        total: toMajorUnits(order.amount_total_cents, currency),
        currencyCode: currency.slice(0, 3),
        ...(order.tax_cents > 0 && {
          orderTax: toMajorUnits(order.tax_cents, currency),
        }),
      },
    ],
  };
}

interface CreateOrdersResponse {
  successCount?: number;
  errorsCount?: number;
  createdOrders?: Array<{
    orderIdentifier?: number;
    orderReference?: string;
    trackingNumber?: string;
  }>;
  failedOrders?: Array<{
    errors?: Array<{ errorMessage?: string; errorCode?: number }>;
  }>;
}

export async function pushOrderToClickDrop(
  apiKey: string,
  input: ClickDropPushInput,
  i18n: I18n = enI18n,
): Promise<ClickDropResult<ClickDropPushResult>> {
  if (!shipToComplete(input.shipTo)) {
    return {
      ok: false,
      error: i18n.t("adminOrders.clickDrop.incompleteAddress"),
    };
  }
  if (
    input.order.shipping_weight_grams == null ||
    input.order.shipping_weight_grams <= 0
  ) {
    return {
      ok: false,
      error: i18n.t("adminOrders.clickDrop.noWeight"),
    };
  }
  // A definite refusal, not an uncertain one: nothing was sent, and C&D would
  // reject the package anyway if we silently clamped it to the ceiling.
  if (input.order.shipping_weight_grams > CLICK_DROP_MAX_WEIGHT_GRAMS) {
    return {
      ok: false,
      error: i18n.t("adminOrders.clickDrop.tooHeavy"),
    };
  }

  let res: Response;
  try {
    res = await fetchWithTimeout(`${API_BASE}/orders`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(buildClickDropCreatePayload(input)),
    });
  } catch {
    return {
      ok: false,
      error: i18n.t("adminOrders.clickDrop.unreachable"),
      uncertain: true,
    };
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return {
      ok: false,
      error: i18n.t("adminOrders.clickDrop.unreadable", { status: res.status }),
      uncertain: res.ok || res.status >= 500,
    };
  }

  if (res.status === 401) {
    return { ok: false, error: i18n.t("adminOrders.clickDrop.keyRejected") };
  }

  const body = json as CreateOrdersResponse & { message?: string };
  if (!res.ok) {
    const failMsg =
      body.failedOrders?.[0]?.errors
        ?.map((e) => e.errorMessage)
        .filter(Boolean)
        .join("; ") || body.message;
    return {
      ok: false,
      error:
        failMsg ||
        i18n.t("adminOrders.clickDrop.answered", { status: res.status }),
      uncertain: res.status >= 500,
    };
  }

  const created = body.createdOrders?.[0];
  if (!created?.orderIdentifier) {
    const failMsg = body.failedOrders?.[0]?.errors
      ?.map((e) => e.errorMessage)
      .filter(Boolean)
      .join("; ");
    return {
      ok: false,
      error: failMsg || i18n.t("adminOrders.clickDrop.noOrderId"),
      uncertain:
        (body.errorsCount ?? 0) > 0 && (body.successCount ?? 0) === 0
          ? false
          : true,
    };
  }

  return {
    ok: true,
    value: {
      orderIdentifier: created.orderIdentifier,
      orderReference: created.orderReference ?? null,
      dashboardUrl: clickDropDashboardUrl(created.orderIdentifier),
      trackingNumber: created.trackingNumber ?? null,
    },
  };
}

export interface ClickDropRemoteStatus {
  orderIdentifier: number;
  orderReference: string | null;
  trackingNumber: string | null;
  printedOn: string | null;
  shippedOn: string | null;
  manifestedOn: string | null;
}

/** True when C&D shows a label printed, shipped, manifested, or a tracking number. */
export function clickDropLooksDespatched(
  status: ClickDropRemoteStatus,
): boolean {
  return !!(
    status.trackingNumber ||
    status.printedOn ||
    status.shippedOn ||
    status.manifestedOn
  );
}

interface GetOrderInfoResource {
  orderIdentifier?: number;
  orderReference?: string;
  trackingNumber?: string;
  printedOn?: string;
  shippedOn?: string;
  manifestedOn?: string;
}

/** Poll one C&D order by numeric identifier. */
export async function fetchClickDropOrder(
  apiKey: string,
  orderIdentifier: number,
  i18n: I18n = enI18n,
): Promise<ClickDropResult<ClickDropRemoteStatus>> {
  let res: Response;
  try {
    res = await fetchWithTimeout(`${API_BASE}/orders/${orderIdentifier}`, {
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: "application/json",
      },
    });
  } catch {
    return {
      ok: false,
      error: i18n.t("adminOrders.clickDrop.unreachable"),
      uncertain: true,
    };
  }

  if (res.status === 401)
    return { ok: false, error: i18n.t("adminOrders.clickDrop.keyRejected") };
  // 404/410: the remote order is gone (deleted in the dashboard). This is
  // terminal — poll it forever and every later order starves behind it.
  if (res.status === 404 || res.status === 410)
    return {
      ok: false,
      error: i18n.t("adminOrders.clickDrop.notFound"),
      notFound: true,
    };

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return {
      ok: false,
      error: i18n.t("adminOrders.clickDrop.unreadable", { status: res.status }),
      uncertain: res.ok || res.status >= 500,
    };
  }

  if (!res.ok) {
    const msg = (json as { message?: string }).message;
    return {
      ok: false,
      error:
        msg || i18n.t("adminOrders.clickDrop.answered", { status: res.status }),
      uncertain: res.status >= 500,
    };
  }

  // Spec: array of GetOrderInfoResource for the path batch API.
  const row = (Array.isArray(json) ? json[0] : json) as
    GetOrderInfoResource | undefined;
  if (!row?.orderIdentifier) {
    return { ok: false, error: i18n.t("adminOrders.clickDrop.emptyPayload") };
  }

  return {
    ok: true,
    value: {
      orderIdentifier: row.orderIdentifier,
      orderReference: row.orderReference ?? null,
      trackingNumber: row.trackingNumber?.trim() || null,
      printedOn: row.printedOn ?? null,
      shippedOn: row.shippedOn ?? null,
      manifestedOn: row.manifestedOn ?? null,
    },
  };
}

function shipToComplete(ship: ShippingAddress): boolean {
  return !!(ship.name && ship.line1 && ship.city && ship.country);
}

/** D1 stores naive UTC timestamps (`YYYY-MM-DD HH:MM:SS`). */
export function isoOrderDate(createdAt: string): string {
  const normalized = createdAt.includes("T")
    ? createdAt
    : createdAt.replace(" ", "T");
  const withZone = /Z$|[+-]\d{2}:\d{2}$/.test(normalized)
    ? normalized
    : `${normalized}Z`;
  const d = new Date(withZone);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}
