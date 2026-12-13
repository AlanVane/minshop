import type { RateLimit } from '@cloudflare/workers-types';
import { enI18n, escapeHtml, type I18n } from '../../i18n/core.ts';

export type RateLimitBucket = 'auth' | 'checkout' | 'search';

/** Public routes that can spend scarce resources or amplify credential abuse. */
export function rateLimitBucket(
  method: string,
  pathname: string,
  hasSearchQuery = false,
  checkoutMethod = '',
): RateLimitBucket | null {
  if (
    method === 'GET' &&
    hasSearchQuery &&
    (pathname === '/search' || pathname === '/api/products')
  ) {
    return 'search';
  }
  // The demo rail submits itself on a GET, minting a stock hold; that is as
  // expensive as a checkout POST. A GET /checkout for any other rail only
  // renders the address form and claims nothing. The key below is shared by
  // this GET and POST /checkout, so the demo GET spends the POST budget.
  if (method === 'GET' && pathname === '/checkout' && checkoutMethod.trim() === 'demo')
    return 'checkout';
  if (method !== 'POST') return null;
  if (
    pathname === '/admin/login' ||
    pathname === '/admin/password' ||
    pathname === '/admin/reset-password' ||
    pathname === '/admin/setup' ||
    pathname === '/account/login' ||
    pathname === '/api/member-login'
  )
    return 'auth';
  if (pathname === '/api/checkout' || pathname === '/checkout' || pathname.startsWith('/pay/')) {
    return 'checkout';
  }
  return null;
}

/**
 * Anonymous auth and checkout requests have no trustworthy user id yet. Scope the
 * edge counter to the store + route + connecting client. The route keeps login
 * and checkout budgets independent; the host prevents shared namespace ids from
 * coupling separately provisioned stores in one Cloudflare account.
 */
export function anonymousRateLimitKey(request: Request, pathname: string): string {
  const client = request.headers.get('cf-connecting-ip')?.trim() || 'unknown-client';
  return `${new URL(request.url).hostname}:${pathname}:${client}`;
}

export async function checkRateLimit(
  limiter: RateLimit | undefined,
  request: Request,
  pathname: string,
): Promise<boolean> {
  // Old/custom Wrangler configs may not have adopted the binding yet. Keep the
  // storefront available while the checked-in configs make throttling the normal
  // production path.
  if (!limiter) return true;
  const result = await limiter.limit({ key: anonymousRateLimitKey(request, pathname) });
  return result.success;
}

/** A browser navigation or form post needs a page, not a bare line of text. */
function rateLimitedPage(message: string, locale: I18n['locale']): string {
  const text = escapeHtml(message);
  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${text}</title>
</head>
<body>
<main>
<p>${text}</p>
</main>
</body>
</html>`;
}

/** APIs keep the JSON shape; browser navigations and form posts get a small
 *  localized page, so a rate-limited GET is not a bare line of text. */
export function rateLimitedResponse(pathname: string, i18n: I18n = enI18n): Response {
  const api = pathname.startsWith('/api/');
  const message = i18n.t('checkout.rateLimit.tooMany');
  return new Response(
    api ? JSON.stringify({ error: message }) : rateLimitedPage(message, i18n.locale),
    {
      status: 429,
      headers: {
        'cache-control': 'no-store',
        'content-type': api ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
        'retry-after': '60',
        ...(pathname === '/api/checkout' || pathname === '/api/products'
          ? { 'access-control-allow-origin': '*' }
          : {}),
      },
    },
  );
}
