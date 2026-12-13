import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import {
  getOrder,
  getOrderByPublicId,
  fulfillOrder,
  unfulfillOrder,
  listOrderItems,
  recordClickDropPush,
  claimClickDropPush,
  releaseClickDropPushClaim,
  markClickDropPushUncertain,
  clearClickDropPushUncertain,
  forgetDeadClickDropOrder,
  type ShippingAddress,
  resolveInventoryException,
  resolveSnapshotIssue,
} from "../../../../features/orders/db";
import { getProductsByIds } from "../../../../features/products/db";
import { getSecret } from "../../../../features/secrets/store";
import { setSetting } from "../../../../features/settings/db";
import {
  getLabelProvider,
  parseParcelForm,
  type ShipFrom,
} from "../../../../features/shipping/labels.ts";
import {
  buildCustomsDeclaration,
  needsCustomsDeclaration,
  shippableValueCents,
  type CustomsProductFields,
} from "../../../../features/shipping/customs.ts";
import {
  clickDropDashboardUrl,
  pushOrderToClickDrop,
} from "../../../../features/shipping/clickDrop.ts";
import { syncOneClickDropOrder } from "../../../../features/shipping/clickDropSync.ts";
import { orderLabelEligibility } from "../../../../features/shipments/db.ts";
import {
  claimPurchase,
  discardLabelAttempt,
  forceDiscardLabelAttempt,
  getLabelRecord,
  isPurchaseStale,
  markLabelFailed,
  markLabelUncertain,
  recordPurchased,
  recordQuote,
  recordRefundedAttempt,
} from "../../../../features/shipping/labelStore";
import {
  recordExternalRefund,
  syncProviderRefund,
  voidRecordedRefund,
  acknowledgeRefundReview,
  refundableCents,
  openReviewIfOverRefunded,
  openRefundReview,
  countProviderRefundCorrections,
  getRefundByPublicId,
} from "../../../../features/refunds/db";
import type { ProviderRefundResult } from "../../../../features/payments/provider";
import { syncProviderRefundWithReview } from "../../../../features/refunds/providerRefund";
import { sendRefundNotice } from "../../../../features/refunds/notify";
import { getEmailProvider } from "../../../../features/email";
import { reissueGuestAccess } from "../../../../features/orders/guestAccess.ts";
import { deliverOrderNotifications } from "../../../../features/email/outbox";
import {
  isNotificationKind,
  requeueDeadNotification,
} from "../../../../features/email/outboxStore";
import { getStoreSettings } from "../../../../features/settings/db";
import { shouldSendCustomerOrderEmail } from "../../../../features/email/orderPolicy";
import {
  getPaymentProvider,
  type PaymentMethod,
} from "../../../../features/payments";
import { formatPrice } from "../../../../config";
import { toMajorUnits, toMinorUnits } from "../../../../money";
import {
  parseOrderOrLegacyPublicId,
  parsePublicId,
} from "../../../../features/ids/publicId";

export const prerender = false;

// POST /api/admin/orders/:id — fulfill, unfulfill, refund, or reissue the guest
// link. :id is the order public ID (ord_ or a preserved legacy shape); numeric
// row ids are not accepted.
export const POST: APIRoute = async ({ request, params, redirect, locals }) => {
  const { i18n } = locals;
  const { t } = i18n;
  const publicId = parseOrderOrLegacyPublicId(params.id, "order");
  const existing = publicId ? await getOrderByPublicId(env.DB, publicId) : null;
  if (!existing)
    return new Response(t("adminOrders.errors.notFound"), { status: 404 });
  const id = existing.id;

  const form = await request.formData();
  const action = String(form.get("_action"));
  const back = redirect(`/admin/orders/${publicId}`, 303);

  if (action === "unfulfill") {
    await unfulfillOrder(env.DB, id);
    return back;
  }

  const fail = (msg: string) =>
    redirect(`/admin/orders/${publicId}?error=${encodeURIComponent(msg)}`, 303);
  const notice = (msg: string) =>
    redirect(
      `/admin/orders/${publicId}?notice=${encodeURIComponent(msg)}`,
      303,
    );
  const parseAmount = () => {
    const raw = String(form.get("amount") ?? "").trim();
    // Merchants type major units; everything downstream is integer minor units.
    const n = toMinorUnits(Number(raw), existing.currency);
    return Number.isFinite(n) ? n : NaN;
  };
  // The identity is server-owned: Access supplies the verified email, while a
  // password session has no identity, so fall back to a stable label rather than
  // a hidden form field the page could omit (which left resolved_by NULL).
  const admin = locals.adminEmail ?? "admin";
  const note = String(form.get("note") ?? "").trim() || null;
  const reason = String(form.get("reason") ?? "").trim() || null;

  if (action === "resolve_inventory_exception") {
    const exceptionId = parsePublicId(
      form.get("exception_id"),
      "inventoryException",
    );
    if (!exceptionId)
      return fail(t("adminOrders.api.invalidInventoryException"));
    const resolved = await resolveInventoryException(env.DB, id, exceptionId);
    return resolved
      ? notice(t("adminOrders.api.inventoryReconciled"))
      : fail(t("adminOrders.api.inventoryAlreadyResolved"));
  }

  if (action === "resolve_snapshot_issue") {
    const resolved = await resolveSnapshotIssue(env.DB, id, admin);
    return resolved
      ? notice(t("adminOrders.api.snapshotIssueResolved"))
      : fail(t("adminOrders.api.snapshotIssueAlreadyResolved"));
  }

  // Rotate the guest access token and email the customer the replacement link.
  // The token itself NEVER appears in admin output — the queued customer email
  // is the only delivery path. Reissue applies to settled orders with a
  // revocable registry token; anything else is refused with a reason.
  if (action === "reissue_link") {
    if (!existing.email) {
      return fail(t("adminOrders.api.reissueNoEmail"));
    }
    if (!shouldSendCustomerOrderEmail(existing.payment_method)) {
      return fail(t("adminOrders.api.reissueDemo"));
    }
    if (!existing.public_id?.startsWith("ord_")) {
      // A legacy order's guest link IS its preserved public ID — there is no
      // registry token to rotate.
      return fail(t("adminOrders.api.reissueLegacy"));
    }
    // Rotation kills every old link the instant it lands, so refuse up front
    // when no email provider could deliver the replacement — otherwise the
    // customer would lose access with nothing on the way.
    if (!(await getEmailProvider(await getStoreSettings(env.DB)))) {
      return fail(t("adminOrders.api.reissueEmailOff"));
    }
    // Atomic: rotates the token AND queues the versioned
    // guest-link-reissue:<generation> notification in one D1 batch; refuses
    // unsettled checkouts (and unknown registry rows).
    const reissued = await reissueGuestAccess(env.DB, existing.public_id);
    if (!reissued) {
      return fail(t("adminOrders.api.reissueUnsettled"));
    }
    try {
      await deliverOrderNotifications(env.DB, id, new URL(request.url).origin);
    } catch (err) {
      // The row stays queued; the piggyback sweep will retry it.
      console.error("Guest-link reissue delivery failed:", err);
    }
    return notice(t("adminOrders.api.reissued"));
  }

  // The only way out of a dead row: a human, after fixing whatever the last
  // error names, resets the retry budget and attempts delivery now. Skipped is
  // not retryable — it means the send was never applicable, and a repeat would
  // just re-derive that answer.
  if (action === "notification_retry") {
    const kind = String(form.get("kind") ?? "");
    if (!isNotificationKind(kind)) {
      return fail(t("adminOrders.api.notificationUnknownKind"));
    }
    if (!(await requeueDeadNotification(env.DB, id, kind))) {
      return fail(t("adminOrders.api.notificationNotDead"));
    }
    try {
      await deliverOrderNotifications(env.DB, id, new URL(request.url).origin);
    } catch (err) {
      // The row is pending again; the scheduled sweep will pick it up.
      console.error("Notification retry delivery failed:", err);
    }
    return notice(t("adminOrders.api.notificationRetried"));
  }

  // Refund through the provider. Moves money.
  if (action === "refund") {
    const order = await getOrder(env.DB, id);
    if (!order?.provider_session_id) {
      return fail(t("adminOrders.api.refundUnsupported"));
    }

    // Local guards first, before building a provider client: constructing one
    // throws when the rail isn't fully configured, and a request we were going
    // to reject anyway shouldn't surface as a 500 with no explanation.
    //
    // A refund already recorded by hand makes a full provider refund ambiguous:
    // we would be asking the provider for the whole total while part of it has
    // already gone back another way. The merchant should refund the remainder
    // in the provider's own dashboard, which syncs back automatically.
    if (order.external_refunded_cents > 0) {
      return fail(t("adminOrders.api.refundManualExists"));
    }
    if (refundableCents(order) <= 0)
      return fail(t("adminOrders.api.refundAlreadyFull"));

    // A failed Stripe refund is reported first as a success and later as a
    // smaller total. Counting corrections gives the next attempt a fresh
    // provider idempotency key instead of replaying the failed response for
    // 24 hours, while a double-click sees the same state and therefore the
    // same key.
    const corrections = await countProviderRefundCorrections(env.DB, id);
    let refund: ProviderRefundResult | void = undefined;
    try {
      // NULL predates payment_method and was always Stripe. Falling through to
      // the store's CURRENT default would send a legacy card refund at whatever
      // rail happens to be configured now.
      const provider = await getPaymentProvider(
        (order.payment_method ?? "stripe") as PaymentMethod,
      );
      if (!provider.refund) {
        return fail(t("adminOrders.api.refundUnsupported"));
      }
      refund = await provider.refund(order.provider_session_id, {
        idempotencyKey: `refund-${order.provider_session_id}:${order.provider_refunded_cents}:${corrections}`,
      });
    } catch (err) {
      return fail(
        t("adminOrders.api.refundFailed", { error: (err as Error).message }),
      );
    }
    if (refund?.status === "failed") {
      return fail(
        t("adminOrders.api.refundFailed", {
          error: refund.providerStatus ?? "failed",
        }),
      );
    }
    // A pending/requires_action refund is real but not money returned yet.
    // Do not mark the order refunded or mail the customer; the provider's
    // completion/failure event (or a manual sync) records the final state.
    if (refund?.status === "pending") {
      await openRefundReview(env.DB, id, "provider_refund_pending");
      return notice(t("adminOrders.api.refundPending"));
    }
    // Absolute, not additive: the provider now holds the full total. The
    // charge.refunded webhook that follows reports the same number and is
    // therefore a no-op rather than a second refund. The helper also reviews
    // the combined total, because a hand-recorded refund can land while the
    // provider call is in flight. The provider refund id (when the adapter
    // reports one) is the ledger key: a retried request returns the same id,
    // while a new attempt after a failure gets a new one.
    const { synced, conflict } = await syncProviderRefundWithReview(env.DB, {
      orderId: id,
      cumulativeRefundedCents: order.amount_total_cents,
      provider: order.payment_method ?? "stripe",
      kind: "provider_api",
      idempotencyKey: `admin:provider-refund:${id}:${
        refund?.id ?? order.amount_total_cents
      }`,
      reason: reason ?? "Full refund issued from minshop",
      createdBy: admin,
    });
    // Precisely because that webhook is a no-op, it will not mail the customer
    // either — so this path has to. Whichever of the two recognises the money
    // first sends exactly one notice. Sent before the conflict response so the
    // customer still hears about money that really moved.
    if (synced.ok && synced.advanced) {
      await sendRefundNotice(
        id,
        synced.deltaCents,
        new URL(request.url).origin,
      );
    }
    if (conflict) {
      return fail(t("adminOrders.api.syncConflict"));
    }
    return back;
  }

  // Record money already returned outside the provider. Moves no money.
  if (action === "record_refund") {
    const order = await getOrder(env.DB, id);
    if (!order) return fail(t("adminOrders.api.orderNotFound"));
    const amount = parseAmount();
    if (!Number.isFinite(amount) || amount <= 0) {
      return fail(t("adminOrders.api.refundAmountRequired"));
    }
    // Per-render nonce from the refund panel (record_refund and sync_refund
    // share it). Trimmed and length-bounded so a stray newline cannot split the
    // ledger key.
    const nonce =
      String(form.get("refund_nonce") ?? "")
        .trim()
        .slice(0, 64) || null;

    const result = await recordExternalRefund(env.DB, {
      orderId: id,
      amountCents: amount,
      // Same order + amount + note + nonce submitted twice is a double-click,
      // not two refunds. The nonce is minted per render, so a form refreshed
      // after voiding the original row records a real corrected entry instead
      // of colliding with the voided key forever. Nonce-less callers keep the
      // old shape and the old collapse-to-one behaviour.
      idempotencyKey: `manual:${id}:${amount}:${note ?? ""}${
        nonce ? `:${nonce}` : ""
      }`,
      kind: order.payment_method === "demo" ? "demo" : "manual_external",
      provider: order.payment_method,
      reason,
      note,
      createdBy: admin,
    });

    if (!result.ok) {
      if (result.reason === "duplicate") {
        return fail(t("adminOrders.api.refundDuplicate"));
      }
      if (result.reason === "insufficient_balance") {
        return fail(
          t("adminOrders.api.refundOverBalance", {
            amount: formatPrice(refundableCents(order), undefined, i18n.intl),
          }),
        );
      }
      if (result.reason === "invalid_amount")
        return fail(t("adminOrders.api.refundAmountRequired"));
      return fail(t("adminOrders.api.refundNotAllowed"));
    }
    // sendRefundNotice applies the demo rule itself, so demo orders stay silent.
    await sendRefundNotice(id, amount, new URL(request.url).origin);
    return back;
  }

  // Reconcile a refund the merchant made in the provider's own dashboard, for
  // when the webhook never arrived. Absolute: this is the provider's total.
  if (action === "sync_refund") {
    const order = await getOrder(env.DB, id);
    if (!order) return fail(t("adminOrders.api.orderNotFound"));
    const amount = parseAmount();
    if (!Number.isFinite(amount) || amount <= 0) {
      return fail(t("adminOrders.api.syncAmountRequired"));
    }
    if (amount > order.amount_total_cents) {
      return fail(t("adminOrders.api.syncOverTotal"));
    }

    // Same per-render nonce as record_refund. A correction that lowered the
    // provider total leaves the key of the sync it corrected behind, so without
    // the nonce an absolute re-sync of the same amount and reason would collide
    // with that dead key and report "already recorded" while the books stay
    // short. The monotonic guard in syncProviderRefund still collapses a
    // double-click, which reuses one rendered form and therefore one nonce.
    const nonce =
      String(form.get("refund_nonce") ?? "")
        .trim()
        .slice(0, 64) || null;

    const result = await syncProviderRefund(env.DB, {
      orderId: id,
      cumulativeRefundedCents: amount,
      provider: order.payment_method ?? "stripe",
      idempotencyKey: `admin:sync:${id}:${amount}:${reason ?? ""}${
        nonce ? `:${nonce}` : ""
      }`,
      providerRefundId:
        String(form.get("provider_refund_id") ?? "").trim() || null,
      reason: reason ?? "Synced by hand from the provider dashboard",
      createdBy: admin,
    });

    if (!result.ok) return fail(t("adminOrders.api.syncNotAllowed"));
    if (!result.advanced) {
      return fail(t("adminOrders.api.syncDuplicate"));
    }
    // The provider total can be individually valid yet exceed the order once
    // added to what was recorded by hand. The generated aggregate clamps, so
    // without this the conflict would be absorbed silently — the webhook path
    // has always checked, and this path must too.
    const conflict = await openReviewIfOverRefunded(env.DB, id);
    await sendRefundNotice(id, result.deltaCents, new URL(request.url).origin);
    if (conflict) {
      return fail(t("adminOrders.api.syncConflict"));
    }
    return back;
  }

  // Correct a mistaken manual entry. Moves no money. The form submits the
  // refund's public ID (rfnd_ or a preserved legacy UUID); resolution happens
  // here at the boundary and the ledger write stays integer.
  if (action === "void_refund") {
    const refundPublicId = parseOrderOrLegacyPublicId(
      form.get("refund_id"),
      "refund",
    );
    const target = refundPublicId
      ? await getRefundByPublicId(env.DB, refundPublicId)
      : null;
    if (!target || target.order_id !== id)
      return fail(t("adminOrders.api.invalidRefund"));
    const result = await voidRecordedRefund(env.DB, {
      refundId: target.id,
      idempotencyKey: `void:${target.id}`,
      reason,
      createdBy: admin,
    });
    if (!result.ok) {
      return fail(
        result.reason === "duplicate"
          ? t("adminOrders.api.voidDuplicate")
          : t("adminOrders.api.voidNotAllowed"),
      );
    }
    return back;
  }

  if (action === "review_refund") {
    await acknowledgeRefundReview(env.DB, id, admin);
    return back;
  }

  /** Attempt outbox delivery of the shipped notice; true iff an email will go. */
  const queueShippedDelivery = async (orderId: number): Promise<boolean> => {
    const settings = await getStoreSettings(env.DB);
    const order = await getOrder(env.DB, orderId);
    const willEmail =
      !!order?.email &&
      shouldSendCustomerOrderEmail(order.payment_method) &&
      !!(await getEmailProvider(settings));
    if (willEmail) {
      try {
        await deliverOrderNotifications(
          env.DB,
          orderId,
          new URL(request.url).origin,
          settings,
        );
      } catch (err) {
        // Row stays queued; the piggyback sweep retries it.
        console.error("Shipped-notification delivery failed:", err);
      }
    }
    return willEmail;
  };

  // ── Royal Mail Click & Drop (push, not label purchase) ────────────────────
  // Creates a C&D order so the merchant can print in the dashboard. Does not
  // mark the minshop order fulfilled and does not buy a PDF (OBA-only API).
  // `click_drop_repush` is the recovery path for a dead marker: the remote
  // order 404s, so the recorded pointer and terminal state must be forgotten
  // before a new remote order can be created.
  if (action === "click_drop_push" || action === "click_drop_repush") {
    const token = await getSecret(env.DB, "royal_mail_click_drop_api_key");
    if (!token) return fail(t("adminOrders.clickDrop.apiKeyMissing"));
    if (action === "click_drop_push" && existing.click_drop_order_id != null) {
      return notice(
        t("adminOrders.clickDrop.alreadyPushed", {
          id: existing.click_drop_order_id ?? "",
        }),
      );
    }
    if (existing.status !== "paid" || existing.delivery_method !== "shipping") {
      return fail(t("adminOrders.clickDrop.onlyPaid"));
    }
    const eligibility = await orderLabelEligibility(env.DB, id);
    // Cancelled packages are history, not packages. One active partial package
    // would make Click & Drop print a label for the whole order while minshop
    // still thinks some units are on the bench.
    if (eligibility === "multi_package") {
      return fail(t("adminOrders.clickDrop.multiPackageUnsupported"));
    }
    if (eligibility === "partially_packed") {
      return fail(t("adminOrders.clickDrop.partiallyPacked"));
    }
    if (!existing.ship_address)
      return fail(t("adminOrders.api.noShippingAddress"));
    let shipTo: ShippingAddress;
    try {
      shipTo = JSON.parse(existing.ship_address) as ShippingAddress;
    } catch {
      return fail(t("adminOrders.api.addressUnreadable"));
    }
    // Digital lines travel on the order but not in the parcel. Declaring them
    // in C&D would overstate contents, customs value and weight, so only the
    // snapshot's physical lines are pushed.
    const lines = (await listOrderItems(env.DB, id)).filter(
      (line) => line.requires_shipping === 1,
    );
    // C&D needs per-line customs facts and weights. Read them from the
    // catalogue (including inactive products — the order was sold when it was
    // active); a line whose product is gone passes nulls and C&D will reject it
    // if customs is required.
    const products = await getProductsByIds(
      env.DB,
      lines
        .map((i) => i.product_id)
        .filter((pid): pid is number => pid != null),
      { activeOnly: false },
    );
    const productsById = new Map(products.map((p) => [p.id, p]));
    const items = lines.map((line) => {
      const product =
        line.product_id != null ? productsById.get(line.product_id) : undefined;
      return {
        name: line.name,
        price_cents: line.price_cents,
        quantity: line.quantity,
        weightGrams: product?.weight_grams ?? null,
        hsCode: product?.hs_code ?? null,
        originCountryCode: product?.country_of_origin ?? null,
        customsDescription: product?.customs_description ?? null,
        sku: product?.slug ?? null,
      };
    });
    // The dead remote pointer blocks both the poll and the normal push, so a
    // confirmed re-push forgets it here, after every other precondition passed.
    // A refused re-push therefore leaves the marker intact instead of erasing
    // the only record of the missing C&D order.
    if (
      action === "click_drop_repush" &&
      !(await forgetDeadClickDropOrder(env.DB, id))
    ) {
      return fail(t("adminOrders.clickDrop.repushNotDead"));
    }
    // Fence the remote create before it happens. C&D does not dedupe by
    // orderReference, so two tabs that both passed the checks above would both
    // POST. The claim is a lease in click_drop_pushed_at; the loser is told a
    // push is already in flight rather than creating a remote duplicate.
    if (!(await claimClickDropPush(env.DB, id))) {
      return fail(t("adminOrders.clickDrop.pushInProgress"));
    }
    const pushed = await pushOrderToClickDrop(
      token,
      { order: existing, shipTo, items },
      i18n,
    );
    if (!pushed.ok) {
      // An uncertain result may have created the remote order. Keep a durable
      // marker, not just the 10-minute lease, so a retry after the lease
      // expires cannot create a second C&D order. Only a definite failure may
      // be retried immediately.
      if (pushed.uncertain) {
        await markClickDropPushUncertain(env.DB, id);
      } else {
        await releaseClickDropPushClaim(env.DB, id);
      }
      return fail(
        pushed.uncertain
          ? t("adminOrders.clickDrop.pushUncertain", { error: pushed.error })
          : pushed.error,
      );
    }
    const recorded = await recordClickDropPush(
      env.DB,
      id,
      pushed.value.orderIdentifier,
    );
    if (!recorded) {
      const again = await getOrder(env.DB, id);
      const oid = again?.click_drop_order_id ?? pushed.value.orderIdentifier;
      return notice(
        t("adminOrders.clickDrop.pushedExisting", {
          id: oid,
          url: clickDropDashboardUrl(oid),
        }),
      );
    }
    return notice(
      t("adminOrders.clickDrop.pushed", { id: pushed.value.orderIdentifier }),
    );
  }

  // A human confirmed the uncertain push created no remote order. Clearing the
  // marker also clears the lease, so the merchant can push again immediately.
  if (action === "click_drop_clear_uncertain") {
    const cleared = await clearClickDropPushUncertain(env.DB, id);
    if (!cleared) return fail(t("adminOrders.clickDrop.uncertainMissing"));
    return notice(t("adminOrders.clickDrop.cleared"));
  }

  if (action === "click_drop_sync") {
    const token = await getSecret(env.DB, "royal_mail_click_drop_api_key");
    if (!token) return fail(t("adminOrders.clickDrop.apiKeyMissing"));
    const order = await getOrder(env.DB, id);
    if (!order) return fail(t("adminOrders.api.orderNotFound"));
    const outcome = await syncOneClickDropOrder(env.DB, token, order, {
      origin: new URL(request.url).origin,
      i18n,
      // An explicit check must not count toward the cron's backoff.
      manual: true,
    });
    if (outcome.status === "fulfilled") {
      return notice(
        outcome.trackingNumber
          ? t("adminOrders.clickDrop.syncedWithTracking", {
              tracking: outcome.trackingNumber,
            })
          : t("adminOrders.clickDrop.syncedWithoutTracking"),
      );
    }
    if (outcome.status === "pending") {
      return fail(t("adminOrders.clickDrop.syncPending"));
    }
    if (outcome.status === "already_fulfilled") {
      return notice(t("adminOrders.clickDrop.alreadyFulfilled"));
    }
    if (outcome.status === "skipped") {
      return fail(outcome.reason);
    }
    return fail(
      outcome.uncertain
        ? t("adminOrders.clickDrop.syncUncertain", { error: outcome.error })
        : outcome.error,
    );
  }

  // ── Shipping labels ────────────────────────────────────────────────────────
  // Buying moves money on the merchant's label-provider account, so every step
  // runs through the shipping_labels state machine: one row per order, conditional
  // claims, and an explicit human gate for ambiguous outcomes. The shipment id
  // is NEVER taken from the request — only from this order's own row.

  if (action === "label_discard") {
    // Quotes and definitively-failed attempts only. A SUBMITTED purchase may
    // still be completing at the provider — only reconciliation can settle those.
    return (await discardLabelAttempt(env.DB, id))
      ? notice(t("adminOrders.api.labelDiscarded"))
      : fail(t("adminOrders.api.labelNothingToDiscard"));
  }

  if (action === "label_force_discard") {
    // The risk-bearing override, chosen by a human who has read what it costs:
    // deleting a submitted attempt ends the single-shot guarantee for this
    // order — if the lost request completes after all, its label will exist
    // only at the provider. Reconciliation is always the safe path; this exists
    // for attempts whose POST plausibly never left the building.
    return (await forceDiscardLabelAttempt(env.DB, id))
      ? notice(t("adminOrders.api.labelForceDiscarded"))
      : fail(t("adminOrders.api.labelNothingToForceDiscard"));
  }

  // Ask the label provider what actually happened to a submitted-but-unsettled
  // attempt. This is the ONLY path that reopens (proven no purchase → 'failed')
  // or durably records (found a SUCCESS transaction → same guarded completion
  // as a live purchase) an ambiguous attempt.
  if (action === "label_reconcile") {
    const labels = await getLabelProvider(env.DB);
    if (!labels) return fail(t("adminOrders.api.labelProviderMissing"));
    const record = await getLabelRecord(env.DB, id);
    const settleable =
      record &&
      record.claim_token &&
      record.rate_id &&
      (record.status === "uncertain" ||
        (record.status === "purchasing" && isPurchaseStale(record)));
    if (!record || !settleable) {
      return fail(t("adminOrders.api.labelNothingToReconcile"));
    }

    // Provider/service/amount come from the shipment's own rate list — the
    // transaction record does not carry them.
    const rates = await labels.getRates(record.provider_shipment_id, i18n);
    const rate = rates.ok
      ? rates.value.find((r) => r.rateId === record.rate_id)
      : null;
    const outcome = await labels.findTransactionForRate(
      record.rate_id!,
      rate?.provider ?? record.provider ?? "Carrier",
      i18n,
    );
    if (!outcome.ok)
      return fail(
        t("adminOrders.api.reconcileFailed", { error: outcome.error }),
      );

    if (outcome.value.state === "pending") {
      return fail(t("adminOrders.api.reconcilePending"));
    }
    if (outcome.value.state === "refunded") {
      // Bought, then refunded at the provider: record the original transaction
      // for the audit trail; only that recording reopens quoting.
      const refFound = outcome.value.label;
      const audited = await recordRefundedAttempt(
        env.DB,
        id,
        record.claim_token!,
        {
          transactionId: refFound.transactionId,
          provider: refFound.provider,
          service: rate?.service ?? record.service ?? "",
          amountCents: rate?.amountCents ?? record.amount_cents ?? 0,
          trackingNumber: refFound.trackingNumber,
          labelUrl: refFound.labelUrl,
          carrierCode: labels.carrierCodeFor(refFound.provider),
        },
      );
      if (!audited) return fail(t("adminOrders.api.reconcileRaced"));
      return notice(
        t("adminOrders.api.reconcileRefunded", {
          transaction: refFound.transactionId,
        }),
      );
    }
    if (outcome.value.state === "none") {
      const failed = await markLabelFailed(
        env.DB,
        id,
        record.claim_token!,
        t("adminOrders.api.reconcileNoneStored"),
      );
      if (!failed) {
        return fail(t("adminOrders.api.reconcileRaced"));
      }
      return notice(t("adminOrders.api.reconcileNone"));
    }
    const found = outcome.value.label;
    const recorded = await recordPurchased(env.DB, id, record.claim_token!, {
      transactionId: found.transactionId,
      provider: found.provider,
      service: rate?.service ?? record.service ?? "",
      amountCents: rate?.amountCents ?? record.amount_cents ?? 0,
      trackingNumber: found.trackingNumber,
      labelUrl: found.labelUrl,
      carrierCode: labels.carrierCodeFor(found.provider),
    });
    if (!recorded.recorded) {
      return fail(t("adminOrders.api.reconcileRaced"));
    }
    if (!recorded.orderFulfilled) {
      return notice(
        t("adminOrders.api.reconcileUnfulfilled", {
          tracking: found.trackingNumber,
        }),
      );
    }
    await queueShippedDelivery(id);
    return notice(
      t("adminOrders.api.reconcileFulfilled", {
        tracking: found.trackingNumber,
      }),
    );
  }

  if (action === "label_rates" || action === "buy_label") {
    // The order-level form exists only for a single, fully packed package. A
    // partial package would declare goods that are not in the parcel; several
    // packages need the package pages, which each own their label.
    const eligibility = await orderLabelEligibility(env.DB, id);
    if (eligibility === "multi_package") {
      return fail(t("adminOrders.api.labelMultiPackage"));
    }
    if (eligibility === "partially_packed") {
      return fail(t("adminOrders.api.labelPartiallyPacked"));
    }
    const labels = await getLabelProvider(env.DB);
    if (!labels) return fail(t("adminOrders.api.labelProviderMissing"));
    if (!existing.ship_address)
      return fail(t("adminOrders.api.noShippingAddress"));
    let raw: ShippingAddress;
    try {
      raw = JSON.parse(existing.ship_address) as ShippingAddress;
    } catch {
      return fail(t("adminOrders.api.addressUnreadable"));
    }
    // The snapshot's fields are nullable (provider shapes vary); a label needs
    // the essentials, so refuse with the gap named rather than 500 at the provider.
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
      email: existing.email,
    };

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
      if (!parsed.parcel)
        return fail(parsed.error ?? t("adminOrders.api.parcelInvalid"));

      const eori = String(form.get("customs_eori") ?? "").trim();
      const vatNumber = String(form.get("customs_vat") ?? "").trim();

      // Declare what is actually in the parcel. Digital lines travel on the
      // order but occupy no space in the box, so neither customs nor the
      // consignment value may include them — and the value is goods only,
      // never the order total (which adds shipping, tax and subtracts discount).
      const orderItems = await listOrderItems(env.DB, id);
      const physicalLines = orderItems.filter((i) => i.requires_shipping === 1);
      const goodsValueCents = shippableValueCents(physicalLines);

      let customs = undefined;
      if (needsCustomsDeclaration(from.country, shipTo.country)) {
        const products = await getProductsByIds(
          env.DB,
          physicalLines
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
            lines: physicalLines.map((i) => ({
              name: i.name,
              price_cents: i.price_cents,
              quantity: i.quantity,
              product_id: i.product_id,
              requires_shipping: i.requires_shipping,
            })),
            productsById,
            currency: existing.currency,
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

      // Remember for next time regardless of whether a label gets bought.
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

      const rates = await labels.fetchRates(
        {
          from,
          to: shipTo,
          parcel: parsed.parcel,
          weightUnit: settings.weightUnit,
          orderPublicId: existing.public_id,
          consignmentValueMajor: toMajorUnits(
            goodsValueCents,
            existing.currency,
          ),
          currency: existing.currency,
          customs,
        },
        i18n,
      );
      if (!rates.ok) return fail(rates.error);
      // The quote binds to THIS order in D1. Refusal means a purchase is in
      // progress, done, or the order is no longer labelable (unpaid, fulfilled,
      // pickup) — nothing was charged either way.
      if (!(await recordQuote(env.DB, id, rates.value.shipmentId))) {
        return fail(t("adminOrders.api.quoteRefused"));
      }
      return back;
    }

    // buy_label — the claim flips this order's quote to 'purchasing'; exactly
    // one concurrent submit wins, and the shipment bought from is the row's.
    const rateId = String(form.get("rate") ?? "").trim();
    if (!rateId) return fail(t("adminOrders.api.pickRate"));
    const claim = await claimPurchase(env.DB, id, rateId);
    if (!claim) {
      return fail(t("adminOrders.api.noOpenQuote"));
    }
    const rates = await labels.getRates(claim.providerQuoteId, i18n);
    if (!rates.ok) {
      await markLabelFailed(env.DB, id, claim.claimToken, rates.error);
      return fail(rates.error);
    }
    const rate = rates.value.find((r) => r.rateId === rateId);
    if (!rate) {
      await markLabelFailed(
        env.DB,
        id,
        claim.claimToken,
        t("adminOrders.api.rateGoneStored"),
      );
      return fail(t("adminOrders.api.rateGone"));
    }

    const bought = await labels.purchase(
      rate,
      existing.public_id,
      claim.providerQuoteId,
      i18n,
    );
    if (!bought.ok) {
      if (bought.uncertain) {
        // The charge MAY have landed. Park it — never auto-retry a purchase —
        // and point the merchant at reconciliation before they explicitly discard.
        await markLabelUncertain(env.DB, id, claim.claimToken, bought.error);
        return fail(
          t("adminOrders.api.purchaseUncertain", { error: bought.error }),
        );
      }
      await markLabelFailed(env.DB, id, claim.claimToken, bought.error);
      return fail(bought.error);
    }

    // One batch: label row, guarded fulfillment, label URL, and the durable
    // shipped-notification row. A crash after the charge can no longer leave a
    // paid label unrecorded, and the email survives via the outbox sweep.
    const recorded = await recordPurchased(env.DB, id, claim.claimToken, {
      transactionId: bought.value.transactionId,
      provider: rate.provider,
      service: rate.service,
      amountCents: rate.amountCents,
      trackingNumber: bought.value.trackingNumber,
      labelUrl: bought.value.labelUrl,
      carrierCode: labels.carrierCodeFor(bought.value.provider),
    });
    if (!recorded.recorded) {
      // This attempt was superseded (its lease expired and it was discarded)
      // while the provider processed it — the label exists ONLY at the provider.
      // Nothing here was touched, by design; the charge still needs human eyes.
      return fail(
        t("adminOrders.api.purchaseSuperseded", {
          tracking: bought.value.trackingNumber,
          order: String(existing.public_id),
        }),
      );
    }
    if (!recorded.orderFulfilled) {
      // The charge is real and saved, but the order refused fulfillment — it
      // was refunded or otherwise changed state while the provider call was in
      // flight. No shipped email was queued. Say so — pretending this
      // succeeded is how paid labels get lost.
      return fail(
        t("adminOrders.api.purchaseUnfulfilled", {
          tracking: bought.value.trackingNumber,
        }),
      );
    }
    const willEmail = await queueShippedDelivery(id);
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

  if (action === "fulfill") {
    const carrier = String(form.get("carrier") ?? "").trim() || null;
    const trackingNumber =
      String(form.get("tracking_number") ?? "").trim() || null;
    if (!(await fulfillOrder(env.DB, id, carrier, trackingNumber))) {
      return fail(t("adminOrders.api.fulfillBlocked"));
    }

    // The shipped notice was queued inside fulfillOrder (per-package for a
    // shipment, the legacy fixed kind for pickup/digital). Attempt now; a failed
    // send is retried by the outbox sweep instead of vanishing into a log line.
    try {
      await deliverOrderNotifications(env.DB, id, new URL(request.url).origin);
    } catch (err) {
      console.error("Shipped-notification delivery failed:", err);
    }

    return back;
  }

  // An unknown action is a form/route mismatch. Fulfilling as a fallback is how
  // a typo silently ships a package.
  return fail(t("adminOrders.api.unknownOrderAction"));
};
