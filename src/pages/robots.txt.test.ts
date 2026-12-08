import { describe, expect, it } from 'vitest';
import { GET } from './robots.txt';

type RobotsContext = Parameters<typeof GET>[0];

const request = () =>
  GET({
    url: new URL('https://shop.example/robots.txt'),
  } as unknown as RobotsContext);

describe('robots.txt', () => {
  it('keeps private shopper paths out of the index', async () => {
    const body = await (await request()).text();
    for (const path of ['/cart', '/checkout', '/account', '/pay/']) {
      expect(body).toContain(`Disallow: ${path}`);
    }
    expect(body).toContain('Sitemap: https://shop.example/sitemap.xml');
  });

  it('leaves search indexable until the store decides otherwise', async () => {
    const body = await (await request()).text();
    expect(body).not.toContain('Disallow: /search');
  });
});
