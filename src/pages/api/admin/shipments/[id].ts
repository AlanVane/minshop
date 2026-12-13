import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { getOrder, type ShippingAddress } from "../../../../features/orders/db";
import { getProductsByIds } from "../../../../features/products/db";
import { setSetting } from "../../../../features/settings/db";
import {
  getLabelProvider,
  parseParcelForm,
  type ShipFrom,
} from "../../../../features/shipping/labels.ts";
import {
  buildCustomsDeclaration,
  needsCustomsDeclaration,
  type CustomsProductFields,
} from "../../../../features/shipping/customs.ts";
import {
  cancelShipment,
  getShipmentByPublicId,
  listShipmentItems,
  shipShipment,
  unshShipment,
} from "../../../../features/shipments/db.ts";
import {
  claimPurchaseForShipment,
  discardLabelAttemptForShipment,
  forceDiscardLabelAttemptForShipment,
  getLabelRecordByShipment,
  isPurchaseStale,
  markLabelFailedForShipment,
  markLabelUncertainForShipment,
  recordPurchasedForShipment,
  recordQuoteForShipment,
  recordRefundedAttemptForShipment,
} from "../../../../features/shipping/labelStore.ts";
import { deliverOrderNotifications } from "../../../../features/email/outbox";
import { getEmailProvider } from "../../../../features/email";
import { shouldSendCustomerOrderEmail } from "../../../../features/email/orderPolicy";
import { getStoreSettings } from "../../../../features/settings/db";
import { toMajorUnits } from "../../../../money";
import { parsePublicId } from "../../../../features/ids/publicId";

export const prerender = false;

/**
 * Per-shipment admin actions. The order detail page is the compatibility
 * surface; this route is the package's own write entry. Every action resolves
 * the shipment from its public id, then the order from the shipment, so a form
 * can never act on another order's package.
 */
export const POST: APIRoute = async ({ request, params, redirect, locals }) => {
  const { i18n } = locals;
  const { t } = i18n;
  const shipmentPublicId = parsePublicId(params.id, "shipment");
  const shipment = shipmentPublicId
    ? await getShipmentByPublicId(env.DB, shipmentPublicId)
    : null;
  if (!shipment)
    return new Response(t("adminOrders.errors.notFound"), { status: 404 });
  const order = await getOrder(env.DB, shipment.order_id);
  if (!order)
    return new Response(t("adminOrders.errors.notFound"), { status: 404 });

  const base = `/admin/orders/${order.public_id}/shipments/${shipment.public_id}`;
  const back = redirect(base, 303);
  const fail = (msg: string) =>
    redirect(`${base}?error=${encodeURIComponent(msg)}`, 303);
  const notice = (msg: string) =>
    redirect(`${base}?notice=${encodeURIComponent(msg)}`, 303);

  const form = await request.formData();
  const action = String(form.get("_action"));

  if (action === "unfulfill") {
    await unshShipment(env.DB, shipment.id, order.id);
    return back;
  }

  if (action === "fulfill") {
    const carrier = String(form.get("carrier") ?? "").trim() || null;
    const trackingNumber =
      String(form.get("tracking_number") ?? "").trim() || null;
    if (
      !(await shipShipment(
        env.DB,
        shipment.id,
        order.id,
        carrier,
        trackingNumber,
      ))
    ) {
      return fail(t("adminOrders.api.fulfillBlocked"));
    }
    try {
      await deliverOrderNotifications(
        env.DB,
        order.id,
        new URL(request.url).origin,
      );
    } catch (err) {
      console.error("Shipped-notification delivery failed:", err);
    }
    return back;
  }

  if (action === "cancel_package") {
    const result = await cancelShipment(env.DB, shipment.id, order.id);
    if (result === "cancelled") {
      return redirect(
        `/admin/orders/${order.public_id}?notice=${encodeURIComponent(t("adminOrders.api.packageCancelled"))}#packages`,
        303,
      );
    }
    return fail(
      t(
        result === "label_attached"
          ? "adminOrders.api.packageHasLabel"
          : "adminOrders.api.packageNotPending",
      ),
    );
  }

  const labels = await getLabelProvider(env.DB);
  if (!labels) return fail(t("adminOrders.api.labelProviderMissing"));

  if (action === "label_discard") {
    return (await discardLabelAttemptForShipment(env.DB, shipment.id))
      ? notice(t("adminOrders.api.labelDiscarded"))
      : fail(t("adminOrders.api.labelNothingToDiscard"));
  }

  if (action === "label_force_discard") {
    return (await forceDiscardLabelAttemptForShipment(env.DB, shipment.id))
      ? notice(t("adminOrders.api.labelForceDiscarded"))
      : fail(t("adminOrders.api.labelNothingToForceDiscard"));
  }

  const record = await getLabelRecordByShipment(env.DB, shipment.id);

  if (action === "label_mark_refunded") {
    if (record?.status !== "purchased" || !record.claim_token) {
      return fail(t("adminOrders.api.labelNothingToMarkRefunded"));
    }
    const audited = await recordRefundedAttemptForShipment(
      env.DB,
      shipment.id,
      record.claim_token,
      {
        transactionId: record.transaction_id ?? "",
        provider: record.provider ?? "",
        service: record.service ?? "",
        amountCents: record.amount_cents ?? 0,
        trackingNumber: record.tracking_number ?? "",
        labelUrl: record.label_url ?? "",
        carrierCode: labels.carrierCodeFor(record.provider ?? ""),
      },
    );
    return audited
      ? notice(t("adminOrders.api.labelMarkedRefunded"))
      : fail(t("adminOrders.api.labelNothingToMarkRefunded"));
  }

  if (action === "label_reconcile") {
    const settleable =
      record &&
      record.claim_token &&
      record.rate_id &&
      (record.status === "uncertain" ||
        (record.status === "purchasing" && isPurchaseStale(record)));
    if (!record || !settleable) {
      return fail(t("adminOrders.api.labelNothingToReconcile"));
    }

    const rates = await labels.getRates(record.provider_shipment_id, i18n);
    const rate = rates.ok
      ? rates.value.find((r) => r.rateId === record.rate_id)
      : null;
    const outcome = await labels.findTransactionForRate(
      record.rate_id!,
      rate?.provider ?? record.provider ?? "Carrier",
      i18n,
    );
    if (!outcome.ok) {
      return fail(
        t("adminOrders.api.reconcileFailed", { error: outcome.error }),
      );
    }

    if (outcome.value.state === "pending") {
      return fail(t("adminOrders.api.reconcilePending"));
    }
    if (outcome.value.state === "refunded") {
      const found = outcome.value.label;
      const audited = await recordRefundedAttemptForShipment(
        env.DB,
        shipment.id,
        record.claim_token!,
        {
          transactionId: found.transactionId,
          provider: found.provider,
          service: rate?.service ?? record.service ?? "",
          amountCents: rate?.amountCents ?? record.amount_cents ?? 0,
          trackingNumber: found.trackingNumber,
          labelUrl: found.labelUrl,
          carrierCode: labels.carrierCodeFor(found.provider),
        },
      );
      if (!audited) return fail(t("adminOrders.api.reconcileRaced"));
      return notice(
        t("adminOrders.api.reconcileRefunded", {
          transaction: found.transactionId,
        }),
      );
    }
    if (outcome.value.state === "none") {
      const failed = await markLabelFailedForShipment(
        env.DB,
        shipment.id,
        record.claim_token!,
        t("adminOrders.api.reconcileNoneStored"),
      );
      if (!failed) return fail(t("adminOrders.api.reconcileRaced"));
      return notice(t("adminOrders.api.reconcileNone"));
    }

    const found = outcome.value.label;
    const recorded = await recordPurchasedForShipment(
      env.DB,
      shipment.id,
      order.id,
      record.claim_token!,
      {
        transactionId: found.transactionId,
        provider: found.provider,
        service: rate?.service ?? record.service ?? "",
        amountCents: rate?.amountCents ?? record.amount_cents ?? 0,
        trackingNumber: found.trackingNumber,
        labelUrl: found.labelUrl,
        carrierCode: labels.carrierCodeFor(found.provider),
      },
    );
    if (!recorded.recorded) return fail(t("adminOrders.api.reconcileRaced"));
    if (!recorded.shipmentShipped) {
      return notice(
        t("adminOrders.api.reconcileUnfulfilled", {
          tracking: found.trackingNumber,
        }),
      );
    }
    try {
      await deliverOrderNotifications(
        env.DB,
        order.id,
        new URL(request.url).origin,
      );
    } catch (err) {
      console.error("Shipped-notification delivery failed:", err);
    }
    return notice(
      t("adminOrders.api.reconcileFulfilled", {
        tracking: found.trackingNumber,
      }),
    );
  }

  if (action === "label_rates" || action === "buy_label") {
    if (!order.ship_address)
      return fail(t("adminOrders.api.noShippingAddress"));
    let raw: ShippingAddress;
    try {
      raw = JSON.parse(order.ship_address) as ShippingAddress;
    } catch {
      return fail(t("adminOrders.api.addressUnreadable"));
    }
    if (!raw.name || !raw.line1 || !raw.city || !raw.postal || !raw.country) {
      return fail(t("adminOrders.api.addressIncomplete"));
    }
    const shipTo = {
      name: raw.name,
      line1: raw.line1,
      line2: raw.line2,
      city: raw.city,
      state: raw.state,
      postal: raw.postal,
      country: raw.country,
      email: order.email,
    };
    const items = await listShipmentItems(env.DB, shipment.id);
    if (items.length === 0) {
      return fail(t("adminOrders.api.packageEmpty"));
    }

    if (action === "label_rates") {
      const from: ShipFrom = {
        name: String(form.get("from_name") ?? "").trim(),
        street1: String(form.get("from_street1") ?? "").trim(),
        city: String(form.get("from_city") ?? "").trim(),
        state: String(form.get("from_state") ?? "").trim(),
        zip: String(form.get("from_zip") ?? "").trim(),
        country: String(form.get("from_country") ?? "")
          .trim()
          .toUpperCase(),
        email: String(form.get("from_email") ?? "").trim() || undefined,
        phone: String(form.get("from_phone") ?? "").trim() || undefined,
      };
      if (
        !from.name ||
        !from.street1 ||
        !from.city ||
        !from.zip ||
        from.country.length !== 2
      ) {
        return fail(t("adminOrders.api.shipFromIncomplete"));
      }
      const settings = await getStoreSettings(env.DB);
      const parsed = parseParcelForm(
        {
          length: String(form.get("parcel_length") ?? ""),
          width: String(form.get("parcel_width") ?? ""),
          height: String(form.get("parcel_height") ?? ""),
          weight: String(form.get("parcel_weight") ?? ""),
        },
        settings.weightUnit,
        i18n,
      );
      if (!parsed.parcel) {
        return fail(parsed.error ?? t("adminOrders.api.parcelInvalid"));
      }

      const eori = String(form.get("customs_eori") ?? "").trim();
      const vatNumber = String(form.get("customs_vat") ?? "").trim();

      let customs = undefined;
      if (needsCustomsDeclaration(from.country, shipTo.country)) {
        const products = await getProductsByIds(
          env.DB,
          items
            .map((i) => i.product_id)
            .filter((pid): pid is number => pid != null),
          { activeOnly: false },
        );
        const productsById = new Map<number, CustomsProductFields>(
          products.map((p) => [
            p.id,
            {
              hs_code: p.hs_code,
              country_of_origin: p.country_of_origin,
              customs_description: p.customs_description,
              weight_grams: p.weight_grams,
              requires_shipping: p.requires_shipping,
            },
          ]),
        );
        const built = buildCustomsDeclaration(
          {
            lines: items.map((i) => ({
              name: i.name,
              price_cents: i.price_cents,
              quantity: i.quantity,
              product_id: i.product_id,
              requires_shipping: 1,
            })),
            productsById,
            currency: order.currency,
            parcelWeightGrams: parsed.parcel.weightGrams,
            eori: eori || undefined,
            vatNumber: vatNumber || undefined,
            certifySigner: from.name,
          },
          i18n,
        );
        if (!built.ok) {
          return fail(
            t("adminOrders.api.customsIncomplete", {
              missing: built.missing.join(" "),
            }),
          );
        }
        customs = built.declaration;
      }

      await setSetting(env.DB, "ship_from", JSON.stringify(from));
      await setSetting(
        env.DB,
        "parcel_default",
        JSON.stringify({
          length: parsed.parcel.length,
          width: parsed.parcel.width,
          height: parsed.parcel.height,
        }),
      );
      await setSetting(env.DB, "customs_eori", eori);
      await setSetting(env.DB, "customs_vat", vatNumber);

      const shipmentValueCents = items.reduce(
        (sum, item) => sum + item.price_cents * item.quantity,
        0,
      );
      const rates = await labels.fetchRates(
        {
          from,
          to: shipTo,
          parcel: parsed.parcel,
          weightUnit: settings.weightUnit,
          orderPublicId: order.public_id,
          consignmentValueMajor: toMajorUnits(
            shipmentValueCents,
            order.currency,
          ),
          currency: order.currency,
          customs,
        },
        i18n,
      );
      if (!rates.ok) return fail(rates.error);
      if (
        !(await recordQuoteForShipment(
          env.DB,
          shipment.id,
          rates.value.shipmentId,
        ))
      ) {
        return fail(t("adminOrders.api.quoteRefused"));
      }
      return back;
    }

    const rateId = String(form.get("rate") ?? "").trim();
    if (!rateId) return fail(t("adminOrders.api.pickRate"));
    const claim = await claimPurchaseForShipment(env.DB, shipment.id, rateId);
    if (!claim) return fail(t("adminOrders.api.noOpenQuote"));
    const rates = await labels.getRates(claim.providerShipmentId, i18n);
    if (!rates.ok) {
      await markLabelFailedForShipment(
        env.DB,
        shipment.id,
        claim.claimToken,
        rates.error,
      );
      return fail(rates.error);
    }
    const rate = rates.value.find((r) => r.rateId === rateId);
    if (!rate) {
      await markLabelFailedForShipment(
        env.DB,
        shipment.id,
        claim.claimToken,
        t("adminOrders.api.rateGoneStored"),
      );
      return fail(t("adminOrders.api.rateGone"));
    }

    const bought = await labels.purchase(
      rate,
      order.public_id,
      claim.providerShipmentId,
      i18n,
      shipment.public_id,
    );
    if (!bought.ok) {
      if (bought.uncertain) {
        await markLabelUncertainForShipment(
          env.DB,
          shipment.id,
          claim.claimToken,
          bought.error,
        );
        return fail(
          t("adminOrders.api.purchaseUncertain", { error: bought.error }),
        );
      }
      await markLabelFailedForShipment(
        env.DB,
        shipment.id,
        claim.claimToken,
        bought.error,
      );
      return fail(bought.error);
    }

    const recorded = await recordPurchasedForShipment(
      env.DB,
      shipment.id,
      order.id,
      claim.claimToken,
      {
        transactionId: bought.value.transactionId,
        provider: rate.provider,
        service: rate.service,
        amountCents: rate.amountCents,
        trackingNumber: bought.value.trackingNumber,
        labelUrl: bought.value.labelUrl,
        carrierCode: labels.carrierCodeFor(bought.value.provider),
      },
    );
    if (!recorded.recorded) {
      return fail(
        t("adminOrders.api.purchaseSuperseded", {
          tracking: bought.value.trackingNumber,
          order: String(order.public_id),
        }),
      );
    }
    if (!recorded.shipmentShipped) {
      return fail(
        t("adminOrders.api.purchaseUnfulfilled", {
          tracking: bought.value.trackingNumber,
        }),
      );
    }
    let willEmail = false;
    const settings = await getStoreSettings(env.DB);
    willEmail =
      !!order.email &&
      shouldSendCustomerOrderEmail(order.payment_method) &&
      !!(await getEmailProvider(settings));
    if (willEmail) {
      try {
        await deliverOrderNotifications(
          env.DB,
          order.id,
          new URL(request.url).origin,
          settings,
        );
      } catch (err) {
        console.error("Shipped-notification delivery failed:", err);
      }
    }
    return notice(
      t(
        willEmail
          ? "adminOrders.api.purchasedEmailQueued"
          : "adminOrders.api.purchasedNoEmail",
        {
          provider: rate.provider,
          service: rate.service,
          tracking: bought.value.trackingNumber,
        },
      ),
    );
  }

  return fail(t("adminOrders.errors.notFound"));
};
