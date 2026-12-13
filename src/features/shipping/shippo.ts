/**
 * Shippo (goshippo.com) label-provider adapter.
 *
 * Plain fetch + API token (`ShippoToken`), no SDK. Payload/parse helpers are
 * pure and exported for unit tests; only the call functions touch the network.
 * Test tokens (`shippo_test_…`) purchase fake labels.
 */

import {
  defaultCarrierCodeFor,
  distanceUnitFor,
  labelReference,
  type LabelProvider,
  type LabelQuoteInput,
  type LabelRate,
  type LabelResult,
  type OrderShipTo,
  type ParcelInput,
  type PurchasedLabel,
  type ReconcileOutcome,
  type ShipFrom,
} from "./labelProvider.ts";
import { enI18n, type I18n } from "../../i18n/core.ts";
import { toMajorUnits, toMinorUnits } from "../../money.ts";
import type { CustomsDeclaration } from "./customs.ts";
import type { WeightUnit } from "./weight.ts";
import { fetchWithTimeout } from '../http/timeout.ts';

const SHIPPO_BASE = "https://api.goshippo.com";

interface ShippoAddress {
  name: string;
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  email?: string;
  phone?: string;
}

/** Pure: Shippo customs/declarations body from our shared declaration. */
export function buildShippoCustomsPayload(
  customs: CustomsDeclaration,
): Record<string, unknown> {
  const items = customs.items.map((line) => {
    const netWeight = Math.max(1, line.unitWeightGrams * line.quantity);
    return {
      description: line.description,
      quantity: line.quantity,
      net_weight: String(netWeight),
      mass_unit: "g",
      value_amount: String(
        toMajorUnits(
          toMinorUnits(line.unitValueMajor * line.quantity, customs.currency),
          customs.currency,
        ),
      ),
      value_currency: customs.currency,
      origin_country: line.originCountry,
      hs_code: line.hsCode,
    };
  });
  return {
    contents_type: "MERCHANDISE",
    non_delivery_option: "RETURN",
    certify: true,
    certify_signer: (customs.certifySigner ?? "Store").slice(0, 50),
    incoterm: "DDU",
    items,
    ...(customs.eori && {
      exporter_identification: { number: customs.eori, type: "EORI" },
    }),
  };
}

/** Build the create-shipment payload. Pure, so tests can pin the wire shape. */
export function buildShipmentPayload(
  from: ShipFrom,
  to: OrderShipTo,
  parcel: ParcelInput,
  weightUnit: WeightUnit,
  orderPublicId?: string | null,
  customsDeclarationId?: string | null,
): Record<string, unknown> {
  const addressFrom: ShippoAddress = {
    name: from.name,
    street1: from.street1,
    city: from.city,
    state: from.state,
    zip: from.zip,
    country: from.country.toUpperCase(),
    ...(from.email && { email: from.email }),
    ...(from.phone && { phone: from.phone }),
  };
  const addressTo: ShippoAddress = {
    name: to.name,
    street1: to.line1,
    ...(to.line2 && { street2: to.line2 }),
    city: to.city,
    state: to.state ?? "",
    zip: to.postal,
    country: to.country.toUpperCase(),
    ...(to.email && { email: to.email }),
  };
  return {
    address_from: addressFrom,
    address_to: addressTo,
    parcels: [
      {
        length: String(parcel.length),
        width: String(parcel.width),
        height: String(parcel.height),
        distance_unit: distanceUnitFor(weightUnit),
        weight: String(parcel.weightGrams),
        mass_unit: "g",
      },
    ],
    async: false,
    ...(orderPublicId && { metadata: `order ${orderPublicId}` }),
    ...(customsDeclarationId && { customs_declaration: customsDeclarationId }),
  };
}

interface ShippoRate {
  object_id?: string;
  amount?: string;
  currency?: string;
  provider?: string;
  servicelevel?: { name?: string };
  estimated_days?: number | null;
}

interface ShippoShipment {
  object_id?: string;
  status?: string;
  rates?: ShippoRate[];
  messages?: Array<{ text?: string }>;
}

/** Rates from a shipment response, cheapest first. Pure. */
export function parseRates(shipment: ShippoShipment): LabelRate[] {
  return (shipment.rates ?? [])
    .flatMap((r) => {
      const amount = Number(r.amount);
      if (!r.object_id || !Number.isFinite(amount)) return [];
      const currency = (r.currency ?? "USD").toUpperCase();
      return [
        {
          rateId: r.object_id,
          provider: r.provider ?? "Carrier",
          service: r.servicelevel?.name ?? "",
          amountCents: toMinorUnits(amount, currency),
          currency,
          estimatedDays: r.estimated_days ?? null,
        },
      ];
    })
    .sort((a, b) => a.amountCents - b.amountCents);
}

async function shippo(
  token: string,
  path: string,
  init?: { method?: string; body?: unknown },
  i18n: I18n = enI18n,
): Promise<LabelResult<unknown>> {
  let res: Response;
  try {
    res = await fetchWithTimeout(`${SHIPPO_BASE}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        authorization: `ShippoToken ${token}`,
        ...(init?.body != null && { "content-type": "application/json" }),
      },
      ...(init?.body != null && { body: JSON.stringify(init.body) }),
    });
  } catch {
    return {
      ok: false,
      error: i18n.t("adminOrders.labels.unreachable"),
      uncertain: true,
    };
  }
  if (res.status === 401)
    return { ok: false, error: i18n.t("adminOrders.labels.tokenRejected") };
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return {
      ok: false,
      error: i18n.t("adminOrders.labels.unreadableBody", {
        status: res.status,
      }),
      uncertain: res.ok || res.status >= 500,
    };
  }
  if (!res.ok) {
    const detail = (json as { detail?: string }).detail;
    return {
      ok: false,
      error:
        detail ||
        i18n.t("adminOrders.labels.httpStatus", { status: res.status }),
      uncertain: res.status >= 500,
    };
  }
  return { ok: true, value: json };
}

export async function fetchLabelRates(
  token: string,
  from: ShipFrom,
  to: OrderShipTo,
  parcel: ParcelInput,
  weightUnit: WeightUnit,
  orderPublicId?: string | null,
  customs?: CustomsDeclaration,
  i18n: I18n = enI18n,
): Promise<LabelResult<{ shipmentId: string; rates: LabelRate[] }>> {
  let customsId: string | null = null;
  if (customs && customs.items.length > 0) {
    const declared = await shippo(
      token,
      "/customs/declarations/",
      { method: "POST", body: buildShippoCustomsPayload(customs) },
      i18n,
    );
    if (!declared.ok) return declared;
    const id = (declared.value as { object_id?: string }).object_id;
    if (!id) {
      return {
        ok: false,
        error: i18n.t("adminOrders.labels.customsIdMissing"),
      };
    }
    customsId = id;
  }

  const result = await shippo(
    token,
    "/shipments/",
    {
      method: "POST",
      body: buildShipmentPayload(
        from,
        to,
        parcel,
        weightUnit,
        orderPublicId,
        customsId,
      ),
    },
    i18n,
  );
  if (!result.ok) return result;
  const shipment = result.value as ShippoShipment;
  const rates = parseRates(shipment);
  if (!shipment.object_id || rates.length === 0) {
    const why = (shipment.messages ?? [])
      .map((m) => m.text)
      .filter(Boolean)
      .join(" ");
    return { ok: false, error: why || i18n.t("adminOrders.labels.noRates") };
  }
  return { ok: true, value: { shipmentId: shipment.object_id, rates } };
}

export async function getShipmentRates(
  token: string,
  shipmentId: string,
  i18n: I18n = enI18n,
): Promise<LabelResult<LabelRate[]>> {
  const result = await shippo(
    token,
    `/shipments/${encodeURIComponent(shipmentId)}`,
    undefined,
    i18n,
  );
  if (!result.ok) return result;
  const rates = parseRates(result.value as ShippoShipment);
  if (rates.length === 0) {
    return { ok: false, error: i18n.t("adminOrders.labels.ratesExpired") };
  }
  return { ok: true, value: rates };
}

interface ShippoTransaction {
  object_id?: string;
  status?: string;
  tracking_number?: string;
  tracking_url_provider?: string;
  label_url?: string;
  messages?: Array<{ text?: string }>;
}

export async function purchaseLabel(
  token: string,
  rateId: string,
  provider: string,
  orderPublicId?: string | null,
  i18n: I18n = enI18n,
  shipmentPublicId?: string | null,
): Promise<LabelResult<PurchasedLabel>> {
  const reference = labelReference(orderPublicId, shipmentPublicId);
  const result = await shippo(
    token,
    "/transactions/",
    {
      method: "POST",
      body: {
        rate: rateId,
        label_file_type: "PDF_4x6",
        async: false,
        ...(reference && { metadata: `order ${reference}` }),
      },
    },
    i18n,
  );
  if (!result.ok) return result;
  const tx = result.value as ShippoTransaction;
  if (
    tx.status !== "SUCCESS" ||
    !tx.object_id ||
    !tx.tracking_number ||
    !tx.label_url
  ) {
    const why = (tx.messages ?? [])
      .map((m) => m.text)
      .filter(Boolean)
      .join(" ");
    const definite = tx.status === "ERROR";
    return {
      ok: false,
      error: why || i18n.t("adminOrders.labels.purchaseFailed"),
      uncertain: !definite,
    };
  }
  return {
    ok: true,
    value: {
      transactionId: tx.object_id,
      trackingNumber: tx.tracking_number,
      trackingUrl: tx.tracking_url_provider ?? null,
      labelUrl: tx.label_url,
      provider,
    },
  };
}

interface ShippoTransactionListItem {
  object_id?: string;
  status?: string;
  rate?: string | { object_id?: string };
  metadata?: string;
  tracking_number?: string;
  tracking_url_provider?: string;
  label_url?: string;
}

export async function findShippoTransactionForRate(
  token: string,
  rateId: string,
  provider: string,
  i18n: I18n = enI18n,
): Promise<LabelResult<ReconcileOutcome>> {
  const result = await shippo(
    token,
    `/transactions/?rate=${encodeURIComponent(rateId)}&results=25`,
    undefined,
    i18n,
  );
  if (!result.ok) return result;
  const results = (result.value as { results?: unknown }).results;
  if (!Array.isArray(results)) {
    return { ok: false, error: i18n.t("adminOrders.labels.unexpectedShape") };
  }
  const matches = (results as ShippoTransactionListItem[]).filter((tx) => {
    const txRate = typeof tx.rate === "string" ? tx.rate : tx.rate?.object_id;
    return txRate === rateId;
  });
  if (matches.length === 0) return { ok: true, value: { state: "pending" } };

  const toLabel = (tx: ShippoTransactionListItem): PurchasedLabel | null =>
    tx.object_id && tx.tracking_number && tx.label_url
      ? {
          transactionId: tx.object_id,
          trackingNumber: tx.tracking_number,
          trackingUrl: tx.tracking_url_provider ?? null,
          labelUrl: tx.label_url,
          provider,
        }
      : null;

  const success = matches.find(
    (tx) => tx.status === "SUCCESS" || tx.status === "REFUNDREJECTED",
  );
  if (success) {
    const label = toLabel(success);
    return label
      ? { ok: true, value: { state: "purchased", label } }
      : { ok: false, error: i18n.t("adminOrders.labels.incompletePurchased") };
  }
  if (
    matches.some(
      (tx) =>
        tx.status === "QUEUED" ||
        tx.status === "WAITING" ||
        tx.status === "REFUNDPENDING",
    )
  ) {
    return { ok: true, value: { state: "pending" } };
  }
  const refunded = matches.find((tx) => tx.status === "REFUNDED");
  if (refunded) {
    const onlySettled = matches.every(
      (tx) => tx.status === "REFUNDED" || tx.status === "ERROR",
    );
    if (!onlySettled) {
      return {
        ok: false,
        error: i18n.t("adminOrders.labels.conflictingStates"),
      };
    }
    const label = toLabel(refunded);
    return label
      ? { ok: true, value: { state: "refunded", label } }
      : { ok: false, error: i18n.t("adminOrders.labels.incompleteRefunded") };
  }
  if (matches.every((tx) => tx.status === "ERROR")) {
    return { ok: true, value: { state: "none" } };
  }
  return { ok: false, error: i18n.t("adminOrders.labels.unknownStatus") };
}

/** Shippo adapter implementing the label-provider port. */
export function createShippoLabelProvider(token: string): LabelProvider {
  return {
    id: "shippo",
    fetchRates: (input: LabelQuoteInput, i18n?: I18n) =>
      fetchLabelRates(
        token,
        input.from,
        input.to,
        input.parcel,
        input.weightUnit,
        input.orderPublicId,
        input.customs,
        i18n,
      ),
    getRates: (shipmentId, i18n?: I18n) =>
      getShipmentRates(token, shipmentId, i18n),
    purchase: (rate, orderPublicId, _shipmentId, i18n?: I18n, shipmentPublicId?: string | null) =>
      purchaseLabel(
        token,
        rate.rateId,
        rate.provider,
        orderPublicId,
        i18n,
        shipmentPublicId,
      ),
    findTransactionForRate: (rateId, provider, i18n?: I18n) =>
      findShippoTransactionForRate(token, rateId, provider, i18n),
    carrierCodeFor: defaultCarrierCodeFor,
  };
}
