import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { capturePayPalOrder } from '../../../features/payments/paypal';
import { recordPaidWebhookOrder } from '../../../features/orders/recordWebhook';
import { getStoreSettings } from '../../../features/settings/db';
import { getSecret } from '../../../features/secrets/store';

export const prerender = false;

export const GET: APIRoute = async ({ url, locals }) => {
  const { t } = locals.i18n;
  const orderId = url.searchParams.get('token');
  // A malformed `success` is a bad request, not a server fault: new URL('')
  // throws, and an unguarded parse turned that into a 500.
  let success: URL;
  try {
    success = new URL(url.searchParams.get('success') ?? '');
  } catch {
    return new Response(t('checkout.error.paypalInvalidReturn'), { status: 400 });
  }
  if (!orderId || success.origin !== url.origin) {
    return new Response(t('checkout.error.paypalInvalidReturn'), { status: 400 });
  }

  const clientId = await getSecret(env.DB, 'paypal_client_id');
  const clientSecret = await getSecret(env.DB, 'paypal_client_secret');
  const webhookId = await getSecret(env.DB, 'paypal_webhook_id');
  if (!clientId || !clientSecret || !webhookId) {
    return new Response(t('checkout.error.paypalNotConfigured'), { status: 503 });
  }

  try {
    const settings = await getStoreSettings(env.DB);
    const result = await capturePayPalOrder(
      env.DB,
      {
        clientId,
        clientSecret,
        webhookId,
        apiBase: settings.paypalApiUrl ?? undefined,
      },
      orderId,
    );
    await recordPaidWebhookOrder(result, url.origin, 'paypal', settings);
    return Response.redirect(success, 303);
  } catch (error) {
    console.error('PayPal capture failed:', error);
    return new Response(t('checkout.error.paymentUnconfirmed'), {
      status: 502,
    });
  }
};
