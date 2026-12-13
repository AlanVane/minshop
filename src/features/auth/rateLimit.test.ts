import { describe, expect, it, vi } from 'vitest';
import { createI18n } from '../../i18n/core';
import {
  anonymousRateLimitKey,
  checkRateLimit,
  rateLimitBucket,
  rateLimitedResponse,
} from './rateLimit';

describe('rateLimitBucket', () => {
  it.each([
    '/admin/login',
    '/admin/password',
    '/admin/reset-password',
    '/admin/setup',
    '/account/login',
    '/api/member-login',
  ])('limits auth POST %s', (path) => {
    expect(rateLimitBucket('POST', path)).toBe('auth');
  });

  it.each(['/api/checkout', '/checkout', '/pay/order-token'])('limits checkout POST %s', (path) => {
    expect(rateLimitBucket('POST', path)).toBe('checkout');
  });

  it('counts the demo GET because it submits and mints a stock hold', () => {
    expect(rateLimitBucket('GET', '/checkout', false, 'demo')).toBe('checkout');
    // /checkout trims the rail, so a padded value still submits.
    expect(rateLimitBucket('GET', '/checkout', false, ' demo ')).toBe('checkout');
  });

  it.each(['lightning', 'opennode', 'paypal', 'sumup', 'chip', 'paystack', 'stripe', 'bogus', ''])(
    'leaves the address-page GET for %s outside the checkout budget',
    (rail) => {
      expect(rateLimitBucket('GET', '/checkout', false, rail)).toBeNull();
    },
  );

  it.each(['/search', '/api/products'])('limits search GET %s only when q is present', (path) => {
    expect(rateLimitBucket('GET', path, true)).toBe('search');
    expect(rateLimitBucket('GET', path, false)).toBeNull();
  });

  it('does not limit unrelated reads, webhooks, or authenticated admin APIs', () => {
    expect(rateLimitBucket('GET', '/admin/login')).toBeNull();
    expect(rateLimitBucket('GET', '/api/products/mug', true)).toBeNull();
    expect(rateLimitBucket('POST', '/api/webhook/stripe')).toBeNull();
    expect(rateLimitBucket('POST', '/api/admin/products')).toBeNull();
  });
});

it('scopes anonymous counters to host, route, and connecting client', () => {
  const request = new Request('https://shop.example/api/checkout', {
    headers: { 'CF-Connecting-IP': '203.0.113.7' },
  });
  expect(anonymousRateLimitKey(request, '/api/checkout')).toBe(
    'shop.example:/api/checkout:203.0.113.7',
  );
});

it('shares one /checkout budget between the demo GET and the checkout POST', () => {
  const headers = { 'CF-Connecting-IP': '203.0.113.9' };
  const get = new Request('https://shop.example/checkout?method=demo', { headers });
  const post = new Request('https://shop.example/checkout', { method: 'POST', headers });
  expect(anonymousRateLimitKey(get, '/checkout')).toBe(
    anonymousRateLimitKey(post, '/checkout'),
  );
});

it('passes the scoped key to the Cloudflare binding and honors its decision', async () => {
  const limit = vi.fn(async () => ({ success: false }));
  const limiter = { limit };
  const request = new Request('https://shop.example/admin/login', {
    method: 'POST',
    headers: { 'CF-Connecting-IP': '203.0.113.8' },
  });

  await expect(checkRateLimit(limiter, request, '/admin/login')).resolves.toBe(false);
  expect(limit).toHaveBeenCalledWith({ key: 'shop.example:/admin/login:203.0.113.8' });
  await expect(checkRateLimit(undefined, request, '/admin/login')).resolves.toBe(true);
});

it('returns a non-cacheable 429 with retry guidance', async () => {
  const response = rateLimitedResponse('/api/checkout');
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toBe('60');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('access-control-allow-origin')).toBe('*');
  await expect(response.json()).resolves.toEqual({ error: 'Too many requests. Try again shortly.' });
});

it('returns a browser-readable 429 page for navigations and form posts', async () => {
  const response = rateLimitedResponse('/checkout');
  expect(response.status).toBe(429);
  expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
  expect(response.headers.get('retry-after')).toBe('60');
  expect(response.headers.get('cache-control')).toBe('no-store');
  const html = await response.text();
  expect(html).toContain('<!doctype html>');
  expect(html).toContain('<html lang="en">');
  expect(html).toContain('<meta name="robots" content="noindex">');
  expect(html).toContain('Too many requests. Try again shortly.');
});

it('uses the request translator for the 429 page', async () => {
  const html = await rateLimitedResponse('/admin/login', createI18n('zh-TW')).text();
  expect(html).toContain('<html lang="zh-TW">');
  expect(html).toContain('操作過於頻繁，請稍後再試。');
});

it('keeps catalog search 429s readable cross-origin', () => {
  expect(rateLimitedResponse('/api/products').headers.get('access-control-allow-origin')).toBe('*');
});
