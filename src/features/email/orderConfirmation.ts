import { formatPrice, getConfig } from '../../config';
import { storeI18n, type I18n, type MessageKey } from '../../i18n/index.ts';
import type { Order, OrderItemWithImage, ShippingAddress } from '../orders/db';
import { orderReference } from '../orders/number';
import {
  productEmailImageUrl,
  type ImageDelivery,
} from '../products/image';
import { carrierName, trackingUrl } from '../orders/tracking';
import type { EmailMessage } from './provider';
import {
  PALETTE,
  emailShell,
  emailButton,
  emailLabel,
  emailItemsTable,
  escapeHtml,
  type TotalRow,
} from './layout';

// Every builder takes a trailing `i18n`. Emails go out after the request that
// caused them (webhooks, the outbox sweep, the cron), so the default is the
// store's language rather than any one shopper's.

/** A 48px product thumbnail cell (absolute URL so email clients can fetch it).
 *  `new URL` resolves both an absolute image base (R2 domain) and the relative
 *  /images route against the site origin. */
const thumbCell = (
  imageKey: string | null,
  baseUrl: string,
  imageDelivery: ImageDelivery,
): string => {
  const src = productEmailImageUrl(
    imageKey,
    baseUrl,
    getConfig().images.baseUrl,
    imageDelivery,
  );
  return `<td style="width:60px;padding:10px 0;border-bottom:1px solid ${PALETTE.line};"><img src="${escapeHtml(src)}" width="48" height="48" alt="" style="display:block;border-radius:4px;object-fit:cover;background:${PALETTE.paper};" /></td>`;
};

/** Shipping / discount / tax / total, in the order they appear on a receipt. */
function totalRows(order: Order, money: (cents: number) => string, i18n: I18n): TotalRow[] {
  const { t } = i18n;
  return [
    ...(order.shipping_cents > 0
      ? [{ label: t('email.totals.shipping'), amount: money(order.shipping_cents) }]
      : []),
    ...(order.discount_cents > 0
      ? [{ label: t('email.totals.discount'), amount: `&minus;${money(order.discount_cents)}` }]
      : []),
    ...(order.tax_cents > 0 ? [{ label: t('email.totals.tax'), amount: money(order.tax_cents) }] : []),
    { label: t('email.totals.total'), amount: money(order.amount_total_cents), strong: true },
  ];
}

/** The same totals as plain-text lines. */
function totalLines(order: Order, money: (cents: number) => string, i18n: I18n): string[] {
  const { t } = i18n;
  return [
    ...(order.shipping_cents > 0 ? [t('email.text.shipping', { amount: money(order.shipping_cents) })] : []),
    ...(order.discount_cents > 0 ? [t('email.text.discount', { amount: money(order.discount_cents) })] : []),
    ...(order.tax_cents > 0 ? [t('email.text.tax', { amount: money(order.tax_cents) })] : []),
    t('email.text.total', { amount: money(order.amount_total_cents) }),
  ];
}

/** One-line-per-field shipping address, blank lines dropped. */
function formatShipAddress(order: Order): string {
  if (!order.ship_address) return '-';
  const a = JSON.parse(order.ship_address) as ShippingAddress;
  return [
    a.name,
    a.line1,
    a.line2,
    [a.city, a.state, a.postal].filter(Boolean).join(', '),
    a.country,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Build the order-confirmation email for a paid order. `order.email` must be set.
 * `baseUrl` is the site origin (e.g. https://shop.example.com) for the order link.
 */
export function orderConfirmationEmail(
  order: Order,
  items: OrderItemWithImage[],
  baseUrl: string,
  storeName: string,
  imageDelivery: ImageDelivery = 'original',
  /** Tokenized guest link (allowlisted email position); null = omit the link. */
  guestOrderUrl?: string | null,
  i18n: I18n = storeI18n(),
): EmailMessage {
  const { t, th } = i18n;
  const cfg = getConfig();
  const num = orderReference(order.public_id, order.id, cfg.orderNumber);
  const money = (cents: number) => formatPrice(cents, order.currency, i18n.intl);
  const orderUrl = guestOrderUrl ?? null;
  const hasDigital = items.some((item) => Boolean(item.file_key));

  const rows = items.map(
    (it) => `${it.name} × ${it.quantity}: ${money(it.price_cents * it.quantity)}`,
  );

  const text = [
    t('email.confirmation.textThanks'),
    ``,
    t('email.confirmation.textOrder', { num, store: storeName }),
    ``,
    ...rows,
    ...totalLines(order, money, i18n),
    ...(hasDigital && orderUrl ? [``, t('email.confirmation.downloadReady')] : []),
    ...(orderUrl ? [``, t('email.text.viewOrder', { url: orderUrl })] : []),
  ].join('\n');

  const html = emailShell({
    storeName,
    heading: t('email.confirmation.heading'),
    subheading: th('email.confirmation.subheading', { num }),
    body:
      emailItemsTable(
        items.map((it) => ({
          thumb: thumbCell(it.image_key, baseUrl, imageDelivery),
          name: it.name,
          quantity: it.quantity,
          amount: money(it.price_cents * it.quantity),
        })),
        totalRows(order, money, i18n),
      ) +
      (hasDigital && orderUrl
        ? `<p style="margin:20px 0 0;font-size:14px;">${t('email.confirmation.downloadReady')}</p>`
        : '') +
      (orderUrl ? emailButton(orderUrl, t('email.button.viewOrder')) : ''),
    footer: t('email.confirmation.footer'),
  });

  return {
    to: order.email!,
    subject: t('email.confirmation.subject', { store: storeName, num }),
    html,
    text,
  };
}

/**
 * Build the store-owner "new order" notification. `to` is the owner address;
 * `baseUrl` is the site origin for the admin order link.
 */
export function orderNotificationEmail(
  order: Order,
  items: OrderItemWithImage[],
  to: string,
  baseUrl: string,
  storeName: string,
  imageDelivery: ImageDelivery = 'original',
  i18n: I18n = storeI18n(),
): EmailMessage {
  const { t, th } = i18n;
  const publicId = order.public_id ?? '—';
  // The customer-facing reference, not the row id: that is the number the
  // merchant and the shopper can both quote. Legacy rows without a public id
  // still fall back to their previously communicated calculated number.
  const reference = orderReference(order.public_id, order.id, getConfig().orderNumber);
  // ASCII hyphen on purpose: a non-ASCII char anywhere in a header forces RFC
  // 2047 encoded-words, which read as "=?utf-8?b?...?=" in raw logs. The em
  // dashes in the BODY are fine — bodies declare their charset.
  const subjectPublicId = order.public_id ? ` - ${order.public_id}` : '';
  const money = (cents: number) => formatPrice(cents, order.currency, i18n.intl);
  const shipText = formatShipAddress(order);
  // Admin orders are addressed by public id; a numeric row-id URL 404s, so a
  // legacy row without one simply omits the link.
  const adminUrl = order.public_id ? `${baseUrl}/admin/orders/${order.public_id}` : null;

  const rows = items.map(
    (it) => `${it.name} × ${it.quantity}: ${money(it.price_cents * it.quantity)}`,
  );

  const text = [
    t('email.notification.textHeading', { id: reference }),
    t('email.notification.textPublicId', { publicId }),
    ``,
    t('email.notification.textCustomer', { email: order.email ?? '-' }),
    ``,
    t('email.notification.textShipTo'),
    shipText,
    ``,
    ...rows,
    ...totalLines(order, money, i18n),
    ...(adminUrl ? [``, t('email.notification.textViewInAdmin', { url: adminUrl })] : []),
  ].join('\n');

  const html = emailShell({
    storeName,
    heading: t('email.notification.heading', { id: reference }),
    subheading: th('email.notification.subheading', {
      amount: money(order.amount_total_cents),
      email: order.email ?? t('email.notification.unknownAddress'),
    }),
    body:
      emailLabel(t('email.notification.identifiers')) +
      `<p style="margin:0;font-size:14px;line-height:1.6;">${th('email.notification.orderNumber', { id: reference })}<br><span style="font-family:monospace;">${escapeHtml(publicId)}</span></p>` +
      emailLabel(t('email.notification.shipTo')) +
      `<p style="margin:0;font-size:14px;line-height:1.6;">${escapeHtml(shipText).replace(/\n/g, '<br>')}</p>` +
      emailItemsTable(
        items.map((it) => ({
          thumb: thumbCell(it.image_key, baseUrl, imageDelivery),
          name: it.name,
          quantity: it.quantity,
          amount: money(it.price_cents * it.quantity),
        })),
        totalRows(order, money, i18n),
      ) +
      (adminUrl ? emailButton(adminUrl, t('email.notification.viewInAdmin')) : ''),
  });

  return {
    to,
    subject: `${t('email.notification.subject', { store: storeName, id: reference })}${subjectPublicId}`,
    html,
    text,
  };
}

/** Build the "your order has shipped" email. `order.email` must be set. */
export function orderShippedEmail(
  order: Order,
  storeName: string,
  /** Tokenized guest link (allowlisted email position); null = omit the link. */
  guestOrderUrl?: string | null,
  i18n: I18n = storeI18n(),
  /** Package tracking; defaults to the order-level compatibility projection. */
  tracking?: { carrier: string | null; number: string | null },
): EmailMessage {
  const { t, th } = i18n;
  const cfg = getConfig();
  const num = orderReference(order.public_id, order.id, cfg.orderNumber);
  const carrierCode = tracking ? tracking.carrier : order.tracking_carrier;
  const trackingNumber = tracking ? tracking.number : order.tracking_number;
  const url = trackingUrl(carrierCode, trackingNumber);
  const orderUrl = guestOrderUrl ?? null;
  const carrier = carrierName(carrierCode, i18n);
  // Pickup and digital orders are fulfilled at the order level with no
  // shipment, but they still deliver the legacy order-shipped row. Their copy
  // must say ready/collected, never that a package is on its way.
  const copy: {
    subject: MessageKey;
    heading: MessageKey;
    subheading: MessageKey;
    text: MessageKey;
  } =
    order.delivery_method === 'pickup'
      ? {
          subject: 'email.shipped.subjectPickup',
          heading: 'email.shipped.headingPickup',
          subheading: 'email.shipped.subheadingPickup',
          text: 'email.shipped.textReadyPickup',
        }
      : order.delivery_method == null
        ? {
            subject: 'email.shipped.subjectDigital',
            heading: 'email.shipped.headingDigital',
            subheading: 'email.shipped.subheadingDigital',
            text: 'email.shipped.textReadyDigital',
          }
        : {
            subject: 'email.shipped.subject',
            heading: 'email.shipped.heading',
            subheading: 'email.shipped.subheading',
            text: 'email.shipped.textShipped',
          };

  const text = [
    t(copy.text, { num }),
    ...(trackingNumber
      ? [
          ``,
          t('email.shipped.textCarrier', { carrier }),
          t('email.shipped.textTracking', { number: trackingNumber }),
          ...(url ? [t('email.shipped.textTrackIt', { url })] : []),
        ]
      : []),
    ...(orderUrl ? [``, t('email.text.viewOrder', { url: orderUrl })] : []),
  ].join('\n');

  const trackingHtml = trackingNumber
    ? emailLabel(t('email.shipped.tracking')) +
      `<p style="margin:0;font-size:14px;line-height:1.6;">
        ${escapeHtml(carrier)}<br>
        ${
          url
            ? `<a href="${url}" style="color:${PALETTE.brand};font-weight:600;">${escapeHtml(trackingNumber)}</a>`
            : escapeHtml(trackingNumber)
        }
      </p>`
    : '';

  const html = emailShell({
    storeName,
    heading: t(copy.heading),
    subheading: th(copy.subheading, { num }),
    body:
      trackingHtml +
      (url
        ? emailButton(url, t('email.shipped.trackPackage'))
        : orderUrl
          ? emailButton(orderUrl, t('email.button.viewOrder'))
          : ''),
    footer:
      orderUrl && url
        ? `${t('email.shipped.orderDetails')} <a href="${orderUrl}" style="color:${PALETTE.muted};">${orderUrl}</a>`
        : undefined,
  });

  return {
    to: order.email!,
    subject: t(copy.subject, { store: storeName, num }),
    html,
    text,
  };
}

/**
 * Refund notice. Sent once per newly recognised refund — the amount the total
 * just advanced by, not the cumulative total — so a partial refund followed by
 * another reads as two distinct amounts rather than one growing number.
 *
 * `refundedCents` is the running total, shown only when it differs from this
 * refund, i.e. when there was an earlier one.
 */
export function orderRefundedEmail(
  order: Order,
  refundCents: number,
  refundedCents: number,
  storeName: string,
  /** Tokenized guest link (allowlisted email position); null = omit the link. */
  guestOrderUrl?: string | null,
  i18n: I18n = storeI18n(),
): EmailMessage {
  const { t, th } = i18n;
  const cfg = getConfig();
  const num = orderReference(order.public_id, order.id, cfg.orderNumber);
  const orderUrl = guestOrderUrl ?? null;
  const full = refundedCents >= order.amount_total_cents;
  const remaining = Math.max(0, order.amount_total_cents - refundedCents);
  const method = order.payment_method;

  // How the money actually gets back differs per rail, and the honest answer is
  // "it depends on your bank" for cards. Saying nothing invites a support email.
  const timing =
    method === 'stripe' || method === null
      ? t('email.refunded.timingCard')
      : t('email.refunded.timingOther');

  // Prices in the ORDER's currency, not the store's current one — an order
  // placed before a currency change must still read back in what was charged.
  const money = (cents: number) => formatPrice(cents, order.currency, i18n.intl);

  const priorLine =
    refundedCents > refundCents
      ? t('email.refunded.textTotalSoFar', { amount: money(refundedCents) })
      : null;

  const text = [
    full ? t('email.refunded.textFull', { num }) : t('email.refunded.textPartial', { num }),
    ``,
    t('email.refunded.textRefunded', { amount: money(refundCents) }),
    ...(priorLine ? [priorLine] : []),
    ...(full ? [] : [t('email.refunded.textStillPaid', { amount: money(remaining) })]),
    ``,
    timing,
    ...(orderUrl ? [``, t('email.text.viewOrder', { url: orderUrl })] : []),
  ].join('\n');

  const rows: TotalRow[] = [
    { label: t('email.refunded.refunded'), amount: money(refundCents), strong: true },
    ...(priorLine ? [{ label: t('email.refunded.totalRefunded'), amount: money(refundedCents) }] : []),
    ...(full ? [] : [{ label: t('email.refunded.stillPaid'), amount: money(remaining) }]),
  ];

  const html = emailShell({
    storeName,
    heading: full ? t('email.refunded.headingFull') : t('email.refunded.headingPartial'),
    subheading: th('email.refunded.subheading', { num }),
    body:
      emailLabel(t('email.refunded.refund')) +
      `<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">${rows
        .map(
          (r) =>
            `<tr><td style="padding:4px 0;font-size:14px;color:${PALETTE.muted};">${escapeHtml(r.label)}</td>` +
            `<td align="right" style="padding:4px 0;font-size:14px;${r.strong ? 'font-weight:600;' : ''}">${escapeHtml(r.amount)}</td></tr>`,
        )
        .join('')}</table>` +
      `<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:${PALETTE.muted};">${escapeHtml(timing)}</p>` +
      (orderUrl ? emailButton(orderUrl, t('email.button.viewOrder')) : ''),
  });

  return {
    to: order.email!,
    subject: full
      ? t('email.refunded.subjectFull', { store: storeName, num })
      : t('email.refunded.subjectPartial', { store: storeName, num }),
    html,
    text,
  };
}
