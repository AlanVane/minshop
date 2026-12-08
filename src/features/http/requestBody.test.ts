import { describe, expect, it } from 'vitest';
import { readBoundedText } from './requestBody';

const post = (body: BodyInit, headers?: HeadersInit) =>
  new Request('https://shop.example/api/webhook', { method: 'POST', body, headers });

describe('readBoundedText', () => {
  it('reads a body under the cap', async () => {
    await expect(readBoundedText(post('hello'), 10)).resolves.toBe('hello');
  });

  it('rejects a declared content-length over the cap', async () => {
    await expect(readBoundedText(post('hello'), 4)).resolves.toBeNull();
  });

  it('rejects a streamed body over the cap without a declared length', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('hello'));
        controller.close();
      },
    });
    const request = new Request('https://shop.example/api/webhook', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit);
    await expect(readBoundedText(request, 4)).resolves.toBeNull();
  });

  it('returns an empty string for a bodyless request', async () => {
    const request = new Request('https://shop.example/api/webhook', { method: 'POST' });
    await expect(readBoundedText(request, 10)).resolves.toBe('');
  });
});
