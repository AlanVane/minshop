import type { Message } from '../../core';

export const adminOrders = {
  'adminOrders.errors.notFound': 'Not found',

  // Stored order states, shown as labels only (filters and URLs keep the codes).
  'adminOrders.status.paid': 'paid',
  'adminOrders.status.refunded': 'refunded',
  'adminOrders.status.pending': 'pending',
  'adminOrders.fulfillment.fulfilled': 'Fulfilled',
  'adminOrders.fulfillment.unfulfilled': 'Unfulfilled',
  'adminOrders.fulfillment.collected': 'Collected',
  'adminOrders.fulfillment.readyForCollection': 'Ready for collection',
  'adminOrders.fulfillment.dispatched': 'Dispatched',
  'adminOrders.fulfillment.awaitingDispatch': 'Awaiting dispatch',
  'adminOrders.fulfillment.markCollected': 'Mark as collected',
  'adminOrders.fulfillment.markDispatched': 'Mark as dispatched',
  'adminOrders.fulfillment.markNotCollected': 'Mark not collected',
  'adminOrders.fulfillment.markNotDispatched': 'Mark not dispatched',
  'adminOrders.delivery.collection': 'Collection',
  'adminOrders.delivery.postage': 'Postage',
  'adminOrders.delivery.delivery': 'Delivery',

  // Filter options (features/orders/filter.ts).
  'adminOrders.filter.statusPaid': 'Paid',
  'adminOrders.filter.statusPartiallyRefunded': 'Partially refunded',
  'adminOrders.filter.statusRefunded': 'Refunded',
  'adminOrders.filter.statusPending': 'Unpaid',
  'adminOrders.filter.methodStripe': 'Card (Stripe)',
  'adminOrders.filter.methodOpennode': 'Bitcoin (OpenNode)',
  'adminOrders.filter.methodSumup': 'Card (SumUp)',
  'adminOrders.filter.methodChip': 'CHIP (FPX / DuitNow)',
  'adminOrders.filter.methodPaystack': 'Paystack',
  'adminOrders.filter.methodDemo': 'Demo',

  // Order list (admin/orders/index.astro).
  'adminOrders.list.matchCount': { one: '{count} order', other: '{count} orders' },
  'adminOrders.list.title': 'Orders',
  'adminOrders.list.lookupNoMatch': 'No order matches “{query}”.',
  'adminOrders.list.inventoryExceptionsTitle': {
    one: '{count} inventory exception needs attention',
    other: '{count} inventory exceptions need attention',
  },
  'adminOrders.list.inventoryExceptionsHelp':
    'These paid orders arrived after their stock holds ended. Open each order to reconcile the oversold quantity.',
  'adminOrders.list.snapshotIssuesTitle': 'Corrupt checkout snapshots need attention',
  'adminOrders.list.snapshotIssuesHelp':
    'These paid orders were recorded without line items because the provider snapshot could not be parsed. Open each order to review and resolve it.',
  'adminOrders.list.unitsOversold': {
    one: '{count} unit oversold',
    other: '{count} units oversold',
  },
  'adminOrders.list.refundEventsTitle': {
    one: '{count} refund needs attention',
    other: '{count} refunds need attention',
  },
  'adminOrders.list.refundEventsHelp':
    'Your payment provider reported these refunds but they could not be applied. Nothing was counted against your revenue yet.',
  'adminOrders.list.underpaidTitle': 'Underpaid charges ({count})',
  'adminOrders.list.underpaidHelp':
    'OpenNode reported these charges as underpaid. Stock is still held. Refund the customer in OpenNode and release the hold, or accept the shortfall and record the order at the amount received.',
  'adminOrders.list.underpaidReceived': 'Received',
  'adminOrders.list.underpaidRelease': 'Refunded, release stock',
  'adminOrders.list.underpaidReleaseConfirm':
    'Only release after refunding the customer in OpenNode. This frees the stock and closes this review.',
  'adminOrders.list.underpaidAccept': 'Accept shortfall and record order',
  'adminOrders.list.underpaidAcceptHelp':
    'The order is recorded at the amount received. The line-item mismatch stays visible.',
  'adminOrders.list.conflictsWith':
    'Conflicts with <a href="{href}" class="underline">order #{ref}</a>',
  'adminOrders.list.refundErrorCurrencyMismatch': 'currency mismatch',
  'adminOrders.list.dismiss': 'Dismiss',
  'adminOrders.list.noOrderForPayment': 'No order records this payment',
  'adminOrders.list.retry': 'Retry',
  'adminOrders.list.lookupPlaceholder': 'Order # or ID',
  'adminOrders.list.lookupLabel': 'Find an order by number or ID',
  'adminOrders.list.find': 'Find',
  'adminOrders.list.exportFiltered': 'Export these',
  'adminOrders.list.exportAll': 'Export CSV',
  'adminOrders.list.filterPayment': 'Payment',
  'adminOrders.list.filterAnyPayment': 'All payments',
  'adminOrders.list.filterFulfillment': 'Fulfillment',
  'adminOrders.list.filterAnyFulfillment': 'Any fulfillment',
  'adminOrders.list.filterMethod': 'Method',
  'adminOrders.list.filterAnyMethod': 'All methods',
  'adminOrders.list.colOrder': 'Order #',
  'adminOrders.list.colPublicId': 'Public ID',
  'adminOrders.list.colEmail': 'Email',
  'adminOrders.list.colTotal': 'Total',
  'adminOrders.list.colStatus': 'Status',
  'adminOrders.list.colFulfillment': 'Fulfillment',
  'adminOrders.list.colWhen': 'When',
  'adminOrders.list.emptyFiltered': 'No orders match these filters.',
  'adminOrders.list.empty': 'No orders yet.',

  // Order detail (admin/orders/[id].astro).
  'adminOrders.detail.title': 'Order #{ref}',
  'adminOrders.detail.back': 'Back to orders',
  'adminOrders.detail.inventoryTitle': 'Inventory reconciliation required',
  'adminOrders.detail.inventoryHelp':
    'Payment arrived after the stock hold ended. The order remains paid, but these quantities could not be deducted automatically.',
  'adminOrders.detail.inventoryLine':
    '<strong>{name}</strong>: ordered {requested}, only {consumed} available at settlement ({shortfall} oversold).',
  'adminOrders.detail.inventoryItemFallback': 'Order item',
  'adminOrders.detail.snapshotTitle': 'Checkout snapshot could not be parsed',
  'adminOrders.detail.snapshotHelp':
    'The payment and order header were recorded, but no line items could be reconstructed. Review the raw value, then fulfil or refund the order manually.',
  'adminOrders.detail.snapshotSource': 'Source',
  'adminOrders.detail.snapshotReference': 'Reference',
  'adminOrders.detail.snapshotRaw': 'Raw snapshot',
  'adminOrders.detail.snapshotResolve': 'Mark resolved',
  // Snapshot source codes, shared by the order list and detail.
  'adminOrders.snapshotSource.stripe': 'Stripe checkout',
  'adminOrders.snapshotSource.pendingPayment': 'Lightning pending payment',
  'adminOrders.detail.markReconciled': 'Mark reconciled',
  'adminOrders.detail.status': 'Status',
  'adminOrders.detail.placed': 'Placed',
  'adminOrders.detail.email': 'Email',
  'adminOrders.detail.shipping': 'Shipping',
  'adminOrders.detail.discount': 'Discount',
  'adminOrders.detail.tax': 'Tax',
  'adminOrders.detail.total': 'Total',
  'adminOrders.detail.shipTo': 'Ship to',
  'adminOrders.detail.paymentMethod': 'Payment method',
  'adminOrders.detail.paymentReference': 'Payment reference',
  'adminOrders.detail.methodStripe': 'Card (Stripe)',
  'adminOrders.detail.methodOpennode': 'Bitcoin (OpenNode)',
  'adminOrders.detail.methodPaypal': 'PayPal',
  'adminOrders.detail.methodSumup': 'Card (SumUp)',
  'adminOrders.detail.methodChip': 'CHIP (FPX / DuitNow)',
  'adminOrders.detail.methodPaystack': 'Paystack',
  'adminOrders.detail.methodDemo': 'Demo (no charge)',
  'adminOrders.detail.fulfillment': 'Fulfillment',
  'adminOrders.detail.labelUnreconciledTitle': 'A purchased label is not reflected on this order',
  'adminOrders.detail.labelTracking': 'tracking <span class="tabular-nums">{tracking}</span>',
  'adminOrders.detail.labelTransaction':
    'Provider transaction <code class="text-xs">{transaction}</code>',
  'adminOrders.detail.labelUnreconciledHelp':
    'The order changed state (refunded or fulfilled another way) while this label was being bought, so its tracking was not applied. The charge is real — void the label in Shippo if it won’t be used.',
  'adminOrders.detail.labelPdf': 'Label PDF',
  'adminOrders.detail.labelUncertain':
    'A label purchase for this order did not complete cleanly — it <strong>may</strong> have been charged (label provider order reference <code class="text-xs">{ref}</code>).',
  'adminOrders.detail.labelUncertainWithError':
    'A label purchase for this order did not complete cleanly ({error}) — it <strong>may</strong> have been charged (label provider order reference <code class="text-xs">{ref}</code>).',
  'adminOrders.detail.reconcile': 'Reconcile with the label provider',
  'adminOrders.detail.forceSummary': 'The request never reached the label provider? (risk-bearing override)',
  'adminOrders.detail.forceHelp':
    'Force-discarding abandons the single-purchase guarantee for this order: if the lost request did reach the label provider and completes later, that label will exist only in your provider dashboard and will not be recorded here. Reconcile first when in doubt.',
  'adminOrders.detail.forceDiscard': 'I accept the risk — force discard',
  'adminOrders.detail.shippingLabelPdf': 'Shipping label (PDF)',
  'adminOrders.detail.markUnfulfilled': 'Mark unfulfilled',
  'adminOrders.detail.buyLabelTitle': 'Buy shipping label',
  'adminOrders.detail.labelInFlight':
    'A label purchase is in progress for this order. Refresh in a moment — if it doesn’t complete within a couple of minutes it can be reconciled here.',
  'adminOrders.detail.labelUncertainReconcile':
    'A label purchase for this order did not complete cleanly — it <strong>may</strong> have been charged. Reconciling asks the label provider directly: a found label is recorded here and the order fulfilled; a confirmed no-purchase reopens rate fetching.',
  'adminOrders.detail.labelUncertainReconcileWithError':
    'A label purchase for this order did not complete cleanly ({error}) — it <strong>may</strong> have been charged. Reconciling asks the label provider directly: a found label is recorded here and the order fulfilled; a confirmed no-purchase reopens rate fetching.',
  'adminOrders.detail.labelPurchased': 'Label purchased ({provider} {service}).',
  'adminOrders.detail.labelInternationalCustoms':
    'This order ships to {to} from {from} — international labels need HS codes and country of origin on each product before rates can be fetched.',
  'adminOrders.detail.customsGapsHelp':
    'Edit the products, then return here. Or buy the label in your carrier dashboard and record tracking below.',
  'adminOrders.detail.estimatedDays': '~{days}d',
  'adminOrders.detail.buyLabel': 'Buy label',
  'adminOrders.detail.startOver': 'Start over',
  'adminOrders.detail.buyHelp':
    'Buying charges your label-provider account, records the tracking number, and marks the order fulfilled.',
  'adminOrders.detail.buyHelpEmail': 'The customer is emailed the tracking details.',
  'adminOrders.detail.buyHelpNoEmail':
    'No customer email will be sent (demo order or no email on file).',
  'adminOrders.detail.shipFromName': 'Ship from — name',
  'adminOrders.detail.street': 'Street',
  'adminOrders.detail.city': 'City',
  'adminOrders.detail.state': 'State',
  'adminOrders.detail.postalCode': 'Postal code',
  'adminOrders.detail.country': 'Country',
  'adminOrders.detail.length': 'Length ({unit})',
  'adminOrders.detail.width': 'Width ({unit})',
  'adminOrders.detail.height': 'Height ({unit})',
  'adminOrders.detail.packedWeight': 'Packed weight ({unit})',
  'adminOrders.detail.getRates': 'Get rates',
  'adminOrders.detail.ratesHelp':
    'Address and box size are remembered for the next label. Weight is prefilled from the order’s recorded shipment weight when there is one. Email and phone are required for Transglobal Express.',
  'adminOrders.detail.carrier': 'Carrier',
  'adminOrders.detail.trackingNumber': 'Tracking #',
  'adminOrders.detail.markFulfilled': 'Mark as fulfilled',
  'adminOrders.detail.labelHistory': 'Label history ({count})',
  'adminOrders.detail.outcomePurchased': 'Purchased',
  'adminOrders.detail.outcomeRefunded': 'Refunded',
  'adminOrders.detail.outcomeFailed': 'Failed',
  'adminOrders.detail.outcomeForceDiscarded': 'Force-discarded',
  'adminOrders.detail.attemptTracking': 'Tracking {tracking}',
  'adminOrders.detail.attemptTransaction': 'Transaction <code>{transaction}</code>',
  'adminOrders.detail.customerLink': 'Customer link',
  'adminOrders.detail.reissueConfirm':
    'Email {email} a fresh order link? Every previously shared link for this order stops working immediately.',
  'adminOrders.detail.reissue': 'Email a new order link',
  'adminOrders.detail.reissueHelp':
    'Use this if the customer reports a forwarded or leaked link. The old links stop working the moment the new one is issued.',
  'adminOrders.detail.items': 'Items',
  'adminOrders.detail.colProduct': 'Product',
  'adminOrders.detail.colUnitPrice': 'Unit price',
  'adminOrders.detail.colQty': 'Qty',
  'adminOrders.detail.colLineTotal': 'Line total',
  'adminOrders.detail.noItems': 'No line items recorded for this order.',
  'adminOrders.detail.totalMismatch':
    'Note: line items total {amount} differs from the order total — verify against the payment provider.',

  // Refunds panel (features/refunds/RefundPanel.astro).
  'adminOrders.refunds.title': 'Refunds',
  'adminOrders.refunds.stateFull': 'Refunded',
  'adminOrders.refunds.statePartial': 'Partially refunded',
  'adminOrders.refunds.needsReview': 'Needs review.',
  'adminOrders.refunds.reviewCurrencyMismatch':
    'A refund arrived in a different currency than this order was charged in. The totals were left untouched.',
  'adminOrders.refunds.reviewExceedsTotal':
    'The provider’s refund total plus what was recorded here is more than the order total.',
  'adminOrders.refunds.markReviewed': 'Mark reviewed',
  'adminOrders.refunds.orderTotal': 'Order total',
  'adminOrders.refunds.throughProvider': 'Through provider',
  'adminOrders.refunds.recordedByHand': 'Recorded by hand',
  'adminOrders.refunds.totalRefunded': 'Total refunded',
  'adminOrders.refunds.refundableLeft': 'Refundable left',
  'adminOrders.refunds.net': 'Net',
  'adminOrders.refunds.kindProviderApi': 'Refunded through provider',
  'adminOrders.refunds.kindProviderSync': 'Synced from provider',
  'adminOrders.refunds.kindManualExternal': 'Recorded by hand',
  'adminOrders.refunds.kindManualReversal': 'Correction',
  'adminOrders.refunds.kindDemo': 'Demo adjustment',
  'adminOrders.refunds.kindLegacy': 'Recorded before refund history',
  'adminOrders.refunds.voided': 'Voided',
  'adminOrders.refunds.voidConfirm':
    'Void this recorded refund? This corrects minshop’s records only and moves no money.',
  'adminOrders.refunds.void': 'Void',
  'adminOrders.refunds.refundConfirm':
    'Refund {amount} through the payment provider? This sends money back to the customer.',
  'adminOrders.refunds.refundButton': 'Refund {amount} through provider',
  'adminOrders.refunds.refundHelp':
    'Sends the money back. For a partial refund, use your provider’s dashboard — it syncs back here automatically.',
  'adminOrders.refunds.recordDemoTitle': 'Mark demo order refunded',
  'adminOrders.refunds.recordTitle': 'Record a refund you already sent',
  'adminOrders.refunds.amountLabel': 'Refund amount',
  'adminOrders.refunds.notePlaceholder': 'How it was sent (internal)',
  'adminOrders.refunds.noteLabel': 'Internal note',
  'adminOrders.refunds.markRefunded': 'Mark refunded',
  'adminOrders.refunds.recordRefund': 'Record refund',
  'adminOrders.refunds.recordDemoHelp':
    'This only updates the demo order and store statistics. No money was charged or returned.',
  'adminOrders.refunds.recordHelp':
    'This only updates minshop’s records and moves no money. Send the refund from your wallet or provider first.',
  'adminOrders.refunds.syncTitle': 'Sync a refund from your provider',
  'adminOrders.refunds.syncAmountLabel': 'Total refunded at the provider',
  'adminOrders.refunds.providerRefundIdPlaceholder': 'Provider refund ID (optional)',
  'adminOrders.refunds.providerRefundIdLabel': 'Provider refund ID',
  'adminOrders.refunds.syncTotal': 'Sync total',
  'adminOrders.refunds.syncHelp':
    'Use this only if a refund you made at the provider never appeared here. Enter the <strong>total refunded so far</strong>, not just the latest amount.',

  'adminOrders.api.invalidInventoryException': 'Invalid inventory exception.',
  'adminOrders.api.inventoryReconciled': 'Inventory exception marked reconciled.',
  'adminOrders.api.inventoryAlreadyResolved':
    'That inventory exception is already resolved or does not belong to this order.',
  'adminOrders.api.snapshotIssueResolved': 'Snapshot issue marked resolved.',
  'adminOrders.api.snapshotIssueAlreadyResolved':
    'That snapshot issue is already resolved or does not belong to this order.',
  'adminOrders.api.reissueNoEmail':
    'This order has no customer email, so a new link cannot be delivered. Nothing was changed.',
  'adminOrders.api.reissueDemo':
    'Demo orders never email customers, so their link cannot be reissued.',
  'adminOrders.api.reissueLegacy':
    'This order predates revocable guest links and cannot be reissued.',
  'adminOrders.api.reissueEmailOff':
    'Email is not configured, so the replacement link could not be delivered. Nothing was changed.',
  'adminOrders.api.reissueUnsettled': 'Only settled orders with a guest link can be reissued.',
  'adminOrders.api.reissued':
    'The old order links no longer work. A new link is being emailed to the customer.',
  'adminOrders.api.refundManualExists':
    'This order already has a manually recorded refund. Issue the remaining amount in your payment provider’s dashboard — it will sync back here automatically.',
  'adminOrders.api.refundAlreadyFull': 'This order is already fully refunded.',
  'adminOrders.api.refundUnsupported':
    'Refunds are not supported for this payment method — return the money yourself, then use "Record refund".',
  'adminOrders.api.refundFailed': 'Refund failed: {error}',
  'adminOrders.api.refundPending':
    'The provider accepted the refund but has not completed it yet. It will be recorded when the provider confirms.',
  'adminOrders.api.orderNotFound': 'Order not found.',
  'adminOrders.api.refundAmountRequired': 'Enter a refund amount above zero.',
  'adminOrders.api.refundDuplicate': 'That refund is already recorded — nothing was changed.',
  'adminOrders.api.refundOverBalance':
    'That is more than the remaining refundable balance ({amount}).',
  'adminOrders.api.refundNotAllowed': 'This order cannot be refunded.',
  'adminOrders.api.syncAmountRequired': 'Enter the total refunded so far.',
  'adminOrders.api.syncOverTotal': 'That is more than the order total.',
  'adminOrders.api.syncNotAllowed': 'This order cannot be reconciled.',
  'adminOrders.api.syncDuplicate': 'That total is already recorded — nothing was changed.',
  'adminOrders.api.syncConflict':
    'Recorded, but the provider total plus refunds recorded here now exceeds the order total. Review the refunds on this order.',
  'adminOrders.api.invalidRefund': 'Invalid refund.',
  'adminOrders.api.voidDuplicate': 'That entry has already been voided.',
  'adminOrders.api.voidNotAllowed': 'Only manually recorded refunds can be voided.',
  'adminOrders.api.labelDiscarded': 'Label attempt discarded. You can fetch rates again.',
  'adminOrders.api.labelNothingToDiscard':
    'There is no discardable label attempt — a submitted purchase must be reconciled with the label provider instead.',
  'adminOrders.api.labelForceDiscarded':
    'Attempt force-discarded. If the original request did reach the label provider, its label will appear only in your provider dashboard.',
  'adminOrders.api.labelNothingToForceDiscard': 'There is no submitted attempt to force-discard.',
  'adminOrders.api.labelProviderMissing': 'Configure a shipping-label provider in Settings first.',
  'adminOrders.api.labelNothingToReconcile': 'There is no unsettled label attempt to reconcile.',
  'adminOrders.api.reconcileFailed': 'Could not reconcile with the label provider: {error}',
  'adminOrders.api.reconcilePending':
    'The label provider has no settled answer yet — the purchase may still be processing or not yet visible. Try again shortly; nothing was changed.',
  'adminOrders.api.reconcileRaced':
    'The attempt changed state while reconciling — reload and check again.',
  'adminOrders.api.reconcileRefunded':
    'The label provider shows the label was purchased and then refunded (transaction {transaction}). Recorded — you can fetch rates again.',
  'adminOrders.api.reconcileNoneStored':
    'Reconciled with the label provider: the attempt terminated in ERROR without purchasing.',
  'adminOrders.api.reconcileNone':
    'The label provider explicitly reports the attempt failed without purchasing. You can fetch rates again.',
  'adminOrders.api.reconcileUnfulfilled':
    'Label {tracking} recovered from the label provider and recorded — but the order refused fulfillment (refunded or already fulfilled). Reconcile the shipment by hand.',
  'adminOrders.api.reconcileFulfilled':
    'Label {tracking} recovered from the label provider, recorded, and the order fulfilled.',
  'adminOrders.api.noShippingAddress': 'This order has no shipping address.',
  'adminOrders.api.addressUnreadable': 'This order’s shipping address could not be read.',
  'adminOrders.api.addressIncomplete':
    'This order’s shipping address is incomplete — a label needs name, street, city, postal code, and country.',
  'adminOrders.api.shipFromIncomplete':
    'Fill in the complete ship-from address (2-letter country).',
  'adminOrders.api.parcelInvalid': 'Check the parcel fields.',
  'adminOrders.api.quoteRefused':
    'This order can’t fetch rates right now — a label purchase already exists or the order is no longer eligible.',
  'adminOrders.api.pickRate': 'Pick a rate first.',
  'adminOrders.api.noOpenQuote':
    'No open quote to purchase — fetch rates first (or a purchase is already under way).',
  'adminOrders.api.rateGoneStored': 'Selected rate no longer offered.',
  'adminOrders.api.rateGone': 'That rate is no longer offered. Fetch rates again.',
  'adminOrders.api.purchaseUncertain':
    'The label provider’s answer was lost mid-purchase ({error}) — the label MAY have been bought. Use “Reconcile with provider” on this order to settle it either way.',
  'adminOrders.api.purchaseSuperseded':
    'A label ({tracking}) was purchased by an attempt that had already been discarded — it is not recorded here. Reconcile it in your label-provider dashboard (order {order}).',
  'adminOrders.api.purchaseUnfulfilled':
    'Label {tracking} was purchased and saved, but the order could not be marked fulfilled with it — it changed state meanwhile (refunded?). No customer email was sent. Reconcile by hand.',
  'adminOrders.api.purchasedEmailQueued':
    'Label purchased ({provider} {service}). Tracking {tracking} recorded. The tracking email to the customer has been queued.',
  'adminOrders.api.purchasedNoEmail':
    'Label purchased ({provider} {service}). Tracking {tracking} recorded. No customer email will be sent (demo order, no address, or email not configured).',
  'adminOrders.api.fulfillBlocked':
    'This order has a label purchase in progress or awaiting reconciliation — finish or discard that first.',

  // Unmatched refund events (api/admin/refunds.ts) — flash messages on the list.
  'adminOrders.refundEvents.missingEvent': 'Missing event.',
  'adminOrders.refundEvents.notWaiting': 'That event is no longer waiting to be reconciled.',
  'adminOrders.refundEvents.stillUnmatched':
    'Still no order matches that payment. It stays queued — you can retry again after the order’s payment ID is filled in.',
  'adminOrders.refundEvents.cannotDismiss':
    'This refund has not been matched to an order yet, so it can’t be dismissed — that would hide money that really moved. Use Retry once the order’s payment ID exists.',

  // Underpaid review actions (api/admin/payments/review.ts).
  'adminOrders.underpaid.notFound': 'That review item is no longer waiting.',
  'adminOrders.underpaid.releaseFailed':
    'The reservation is no longer active, likely because the order already settled. Check the order before releasing.',
  'adminOrders.underpaid.released': 'Marked refunded and released the stock.',
  'adminOrders.underpaid.invalidAmount':
    'Enter an amount between 0.01 and the charge total.',
  'adminOrders.underpaid.accepted': 'Recorded the order at the amount received.',

  // Shippo label errors (features/shipping/labels.ts).
  'adminOrders.labels.parcelDimensions':
    'Enter the parcel’s length, width, and height as positive numbers.',
  'adminOrders.labels.parcelWeight': 'Enter the packed parcel weight as a positive number.',
  'adminOrders.labels.unreachable': 'Shippo is unreachable right now.',
  'adminOrders.labels.tokenRejected': 'Shippo rejected the API token.',
  'adminOrders.labels.unreadableBody': 'Shippo answered {status} with an unreadable body.',
  'adminOrders.labels.httpStatus': 'Shippo answered {status}.',
  'adminOrders.labels.noRates': 'No carrier offered a rate for this parcel and address.',
  'adminOrders.labels.ratesExpired': 'That rate list has expired. Fetch rates again.',
  'adminOrders.labels.purchaseFailed': 'Shippo could not purchase that label.',
  'adminOrders.labels.unexpectedShape':
    'Shippo answered with an unexpected shape; reconciliation is inconclusive.',
  'adminOrders.labels.incompletePurchased':
    'Shippo reports a purchased label but its record is incomplete; reconcile in the dashboard.',
  'adminOrders.labels.conflictingStates':
    'Shippo returned conflicting transaction states; reconciliation is inconclusive.',
  'adminOrders.labels.incompleteRefunded':
    'Shippo reports a refunded label but its record is incomplete; reconcile in the dashboard.',
  'adminOrders.labels.unknownStatus':
    'Shippo reported a transaction status this version does not recognize; reconcile in the dashboard.',
  'adminOrders.labels.customsIdMissing': 'Shippo did not return a customs declaration id.',
  'adminOrders.labels.tgeUnreachable': 'Transglobal Express is unreachable right now.',
  'adminOrders.labels.tgeUnreadable':
    'Transglobal Express answered {status} with an unreadable body.',
  'adminOrders.labels.tgeAnswered': 'Transglobal Express answered {status}.',
  'adminOrders.labels.tgeContact':
    'Transglobal Express needs a ship-from email and phone number — add them on the label form.',
  'adminOrders.labels.tgeConsignment':
    'Transglobal Express needs a positive consignment value for the quote.',
  'adminOrders.labels.tgeCustoms':
    'International Transglobal quotes need a customs declaration — set HS code and country of origin on each product.',
  'adminOrders.labels.tgeQuoteStatus': 'Transglobal Express quote status: {status}.',
  'adminOrders.labels.tgeQuoteId':
    'Transglobal Express returned no bookable quote id — try again or check the addresses.',
  'adminOrders.labels.tgeNoService': 'No Transglobal Express service offered a rate for this parcel.',
  'adminOrders.labels.tgeQuoteUnreadable':
    'That Transglobal quote is not readable — fetch rates again.',
  'adminOrders.labels.tgeServiceId': 'Invalid Transglobal service id.',
  'adminOrders.labels.tgeBookFailed': 'Transglobal Express could not book that shipment.',
  'adminOrders.labels.tgeIncomplete':
    'Transglobal Express booked the shipment but returned an incomplete label — check the TGE dashboard.',
  'adminOrders.labels.tgeReconcileUnsupported':
    'Transglobal Express has no order-lookup API for reconciliation. Check the TGE dashboard for a booking with your order reference, then force-discard only if nothing was booked.',

  // CSV export column headers (admin/orders/export.csv.ts). Values stay codes.
  'adminOrders.export.order': 'Order',
  'adminOrders.export.date': 'Date',
  'adminOrders.export.email': 'Email',
  'adminOrders.export.status': 'Status',
  'adminOrders.export.fulfillment': 'Fulfillment',
  'adminOrders.export.subtotal': 'Subtotal',
  'adminOrders.export.shipping': 'Shipping',
  'adminOrders.export.discount': 'Discount',
  'adminOrders.export.tax': 'Tax',
  'adminOrders.export.total': 'Total',
  'adminOrders.export.currency': 'Currency',
  'adminOrders.export.providerRefunded': 'Provider refunded',
  'adminOrders.export.externallyRefunded': 'Externally refunded',
  'adminOrders.export.totalRefunded': 'Total refunded',
  'adminOrders.export.net': 'Net',
  'adminOrders.export.refundState': 'Refund state',
  'adminOrders.export.refundReview': 'Refund review',
  'adminOrders.export.carrier': 'Carrier',
  'adminOrders.export.tracking': 'Tracking',

  // Customers (admin/customers/*).
  'adminOrders.customers.title': 'Customers',
  'adminOrders.customers.colEmail': 'Email',
  'adminOrders.customers.colOrders': 'Orders',
  'adminOrders.customers.colLifetime': 'Lifetime value',
  'adminOrders.customers.colLastOrder': 'Last order',
  'adminOrders.customers.empty': 'No customers yet.',
  'adminOrders.customers.back': 'Back to customers',
  'adminOrders.customers.summary': {
    one: '{count} order · {lifetime} lifetime',
    other: '{count} orders · {lifetime} lifetime',
  },
  'adminOrders.customers.colOrder': 'Order',
  'adminOrders.customers.colTotal': 'Total',
  'adminOrders.customers.colStatus': 'Status',
  'adminOrders.customers.colWhen': 'When',
  "adminOrders.detail.shipFromEmail": "Email",
  "adminOrders.detail.shipFromPhone": "Phone",
  "adminOrders.detail.customsEori": "Exporter EORI (optional)",
  "adminOrders.detail.customsVat": "VAT number (optional)",
  "adminOrders.detail.customsHelp": "For international labels, customs lines use each product’s HS code, origin, and description (set on the product edit page). EORI/VAT are remembered.",
  "adminOrders.detail.clickDropTitle": "Royal Mail Click & Drop",
  "adminOrders.detail.clickDropPushed": "Pushed as C&D order <span class=\"tabular-nums font-medium\">{id}</span>",
  "adminOrders.detail.clickDropPrint": "Print the postage label in Click & Drop.",
  "adminOrders.detail.clickDropSyncNote": "; we sync printed/despatched status automatically (about every 5 minutes) or via the button below.",
  "adminOrders.detail.clickDropOpen": "Open in Click & Drop",
  "adminOrders.detail.clickDropUncertain":
    "The last push may have created a Click & Drop order, but the response was lost. Check Click & Drop before retrying; a duplicate would not be recorded here.",
  "adminOrders.detail.clickDropClearUncertain":
    "No Click & Drop order was created — clear and retry",
  "adminOrders.detail.clickDropClearConfirm":
    "Only clear this after checking Click & Drop. If an order exists, clearing lets a retry create a duplicate.",
  "adminOrders.detail.clickDropSync": "Sync status from Click & Drop",
  "adminOrders.detail.clickDropCreate": "Create this shipment in Click & Drop, then open it there to buy/print the label (programmatic PDFs need an OBA account).",
  "adminOrders.detail.clickDropPush": "Push to Click & Drop",
  "adminOrders.detail.clickDropRepush": "Re-push to Click & Drop",
  "adminOrders.detail.clickDropRepushHelp":
    "The remote order was not found. If Click & Drop still lists it, use Sync instead. Re-pushing creates a new Click & Drop order, so check the dashboard first to avoid labelling a duplicate.",
  "adminOrders.detail.clickDropRepushConfirm":
    "Re-push this order to Click & Drop? Only do this if no Click & Drop order for it exists; otherwise a duplicate would be created.",

  "adminOrders.clickDrop.incompleteAddress": "This order’s shipping address is incomplete — Click & Drop needs name, street, city, and country.",
  "adminOrders.clickDrop.noWeight": "This order has no packed weight. Set the shipping weight before pushing to Click & Drop.",
  "adminOrders.clickDrop.unreachable": "Click & Drop is unreachable right now.",
  "adminOrders.clickDrop.unreadable": "Click & Drop answered {status} with an unreadable body.",
  "adminOrders.clickDrop.keyRejected": "Click & Drop rejected the API key.",
  "adminOrders.clickDrop.answered": "Click & Drop answered {status}.",
  "adminOrders.clickDrop.noOrderId": "Click & Drop did not return an order id.",
  "adminOrders.clickDrop.notFound": "That Click & Drop order was not found.",
  "adminOrders.clickDrop.emptyPayload": "Click & Drop returned an empty order payload.",
  "adminOrders.clickDrop.skippedNotPushed": "Order has not been pushed to Click & Drop.",
  "adminOrders.clickDrop.skippedNotPaid": "Order is not paid.",
  "adminOrders.clickDrop.fulfillRace": "Could not mark the order fulfilled — a label purchase may be in progress. Try again shortly.",
  "adminOrders.clickDrop.onlyPaid": "Only paid delivery orders can be pushed to Click & Drop.",
  "adminOrders.clickDrop.pushUncertain": "{error} — check Click & Drop for a duplicate before retrying.",
  "adminOrders.clickDrop.pushedExisting": "Click & Drop order {id} — open {url} to print the label.",
  "adminOrders.clickDrop.pushed": "Pushed to Click & Drop as order {id}. Open the link on this order to print the label in Royal Mail’s dashboard.",
  "adminOrders.clickDrop.cleared": "Cleared the uncertain push. You can push again.",
  "adminOrders.clickDrop.uncertainMissing": "There is no uncertain push to clear.",
  "adminOrders.clickDrop.apiKeyMissing": "Add a Click & Drop API key in Settings first.",
  "adminOrders.clickDrop.syncedWithTracking": "Click & Drop shows this parcel as despatched. Tracking {tracking} recorded and the order fulfilled.",
  "adminOrders.clickDrop.syncedWithoutTracking": "Click & Drop shows this parcel as printed/despatched. Order marked fulfilled (no tracking number on the C&D record yet).",
  "adminOrders.clickDrop.syncPending": "Click & Drop has not printed or despatched this order yet — print the label there, then sync again (or wait for the automatic check).",
  "adminOrders.clickDrop.alreadyFulfilled": "This order is already fulfilled.",
  "adminOrders.clickDrop.syncUncertain": "{error} — try syncing again shortly.",
  "adminOrders.clickDrop.alreadyPushed": "Already pushed to Click & Drop (order {id}). Open it from the fulfillment card.",

  "adminOrders.customs.noShippable": "This order has no shippable line items to declare.",
  "adminOrders.customs.noLinkedProduct": "“{name}” has no linked product — set HS code and origin on a product, or remove the line.",
  "adminOrders.customs.missingProduct": "“{name}” (product #{id}) is missing from the catalogue.",
  "adminOrders.customs.needsHs": "“{name}” needs a customs HS code (Admin → product).",
  "adminOrders.customs.needsOrigin": "“{name}” needs a country of origin (Admin → product).",
  "adminOrders.customs.noLines": "Could not build any customs lines for this order.",
  "adminOrders.api.customsIncomplete": "International labels need customs data on each product: {missing}",

  "adminOrders.refunds.reasonFull": "Full refund issued from minshop",
  "adminOrders.refunds.reasonSynced": "Synced by hand from the provider dashboard",
  "adminOrders.refunds.reasonProviderEvent": "Synchronised from a provider refund event",

  "adminOrders.fulfillment.partiallyFulfilled": "Partially fulfilled",
  "adminOrders.fulfillment.partiallyCollected": "Partially collected",
  "adminOrders.fulfillment.partiallyDispatched": "Partially dispatched",
  "adminOrders.list.unitsShipped": "{shipped} / {total} shipped",
  "adminOrders.detail.packages": "Packages",
  "adminOrders.detail.packagesHelp": "Split this order into as many packages as it needs. A package can buy its own label or carry a hand-typed tracking number.",
  "adminOrders.detail.noPackages": "No packages yet.",
  "adminOrders.detail.createPackage": "Create package",
  "adminOrders.detail.createPackageHelp": "Choose the quantities going into this package. Lines already packed are not shown.",
  "adminOrders.detail.package": "Package",
  "adminOrders.detail.packageItems": "Contents",
  "adminOrders.detail.packageRemaining": "Remaining to pack",
  "adminOrders.detail.packageOpen": "Open package",
  "adminOrders.detail.shipRemaining": "Ship all remaining",
  "adminOrders.detail.packageQuantity": "Quantity",
  "adminOrders.shipment.title": "Package {id}",
  "adminOrders.shipment.back": "Back to order",
  "adminOrders.shipment.items": "Items",
  "adminOrders.shipment.quantity": "Quantity",
  "adminOrders.shipment.status": "Status",
  "adminOrders.shipment.pending": "Pending",
  "adminOrders.shipment.shipped": "Shipped",
  "adminOrders.shipment.cancelled": "Cancelled",
  "adminOrders.shipment.tracking": "Tracking",
  "adminOrders.shipment.label": "Label",
  "adminOrders.shipment.noItems": "This package has no items.",
  "adminOrders.shipment.markShipped": "Mark shipped",
  "adminOrders.shipment.markPending": "Mark pending",
  "adminOrders.shipment.packageOf": "Package for order #{ref}",
  "adminOrders.shipment.labelUnreconciledHelp":
    "The package was dispatched another way while this label was being bought, so its tracking was not applied. The charge is real — void the label in Shippo if it won’t be used.",
  "adminOrders.api.packageEmpty": "This package has no items to ship.",
  "adminOrders.api.packageCreated": "Package created.",
  "adminOrders.api.packageCreateFailed": "The package could not be created. Refresh the order and check the remaining quantities.",
  "adminOrders.export.shipments": "Shipments",
  "adminOrders.export.shippedUnits": "Shipped units",
  "adminOrders.export.totalUnits": "Total units",
  "adminOrders.export.trackingNumbers": "All tracking numbers",
  "adminOrders.clickDrop.skippedMultiPackage": "This order has more than one package; Click & Drop stays one package per order in this version.",
  "adminOrders.clickDrop.multiPackageUnsupported": "Click & Drop supports one package per order in this version. Use the package pages instead.",
  "adminOrders.clickDrop.skippedPartiallyPacked":
    "This order still has unpacked items; pack them or remove the partial package before syncing Click & Drop.",
  "adminOrders.clickDrop.partiallyPacked":
    "This order still has unpacked items. Pack them or remove the partial package before pushing to Click & Drop.",
  "adminOrders.shipment.unfulfillConfirm": "Mark this package pending? Its tracking will be cleared. A shipped email already sent cannot be recalled.",
  "adminOrders.api.packageCancelled": "Package cancelled. Its items are available to pack again.",
  "adminOrders.api.packageHasLabel": "This package has a purchased or in-flight label. Refund or reconcile it before cancelling the package.",
  "adminOrders.api.packageNotPending": "Only a pending package can be cancelled.",
  "adminOrders.shipment.cancelPackage": "Cancel package",
  "adminOrders.shipment.cancelConfirm": "Cancel this package? Its items will return to the unpacked list.",
  "adminOrders.shipment.cancelledHelp": "This package was cancelled. Its items are back in the unpacked list on the order.",
  "adminOrders.api.labelMultiPackage": "This order has more than one package. Buy and print labels from the package pages.",
  "adminOrders.api.labelPartiallyPacked": "This order still has unpacked items. Pack the remaining items, or cancel the partial package, before buying a label here.",
  "adminOrders.clickDrop.pushInProgress": "A Click & Drop push is already in progress for this order. Refresh in a moment before trying again.",
  "adminOrders.refunds.reviewProviderRefundDecreased": "The provider’s refund total went down — a refund probably failed or was cancelled. The totals were corrected; check that it matches what you expect.",
  "adminOrders.refunds.reviewProviderRefundPending": "A refund is pending at the payment provider. The totals will update when it completes.",
  "adminOrders.refunds.kindProviderCorrection": "Corrected provider total",
  "adminOrders.refunds.reasonProviderDecrease": "Corrected after the provider’s refund total decreased",
  "adminOrders.api.unknownOrderAction": "Unknown order action. Nothing was changed.",
  "adminOrders.detail.markLabelRefunded": "Mark label refunded",
  "adminOrders.detail.markLabelRefundedConfirm": "Mark this purchased label as refunded? This closes the label charge locally; tracking and fulfillment stay unchanged.",
  "adminOrders.detail.notificationFailures": "Notifications not delivered ({count})",
  "adminOrders.detail.notificationHelp": "Dead rows exhausted their retries; skipped rows were not applicable (email off or the order no longer qualified).",
  "adminOrders.detail.notificationStateDead": "Failed",
  "adminOrders.detail.notificationStateSkipped": "Skipped",
  "adminOrders.detail.notificationAttempts": "Attempts: {count}",
  "adminOrders.detail.notificationLastError": "Last error: {error}",
  "adminOrders.detail.notificationRetry": "Retry",
  "adminOrders.detail.notificationRetryConfirm": "Retry this notification now? Delivery is attempted immediately; if it fails, the backoff schedule keeps retrying.",
  "adminOrders.api.notificationUnknownKind": "Unknown notification kind. Nothing was changed.",
  "adminOrders.api.notificationNotDead": "Only a failed notification can be retried.",
  "adminOrders.api.notificationRetried": "Notification queued again and delivery attempted.",
  "adminOrders.api.labelNothingToMarkRefunded": "This package has no purchased label to mark refunded.",
  "adminOrders.api.labelMarkedRefunded": "Label marked refunded. You can fetch new rates for this package.",
  "adminOrders.clickDrop.syncDead":
    "Click & Drop order {id} was not found; automatic sync stopped. Sync again if the API recovered, or re-push to create a new Click & Drop order.",
  "adminOrders.clickDrop.repushNotDead":
    "This order is not marked as missing in Click & Drop, so there is nothing to re-push.",
  "adminOrders.clickDrop.tooHeavy": "This order weighs more than 30 kg — Click & Drop cannot create a label for it.",
  "adminOrders.detail.clickDropSyncDead": "Click & Drop sync stopped: order missing.",
} satisfies Record<`adminOrders.${string}`, Message>;
