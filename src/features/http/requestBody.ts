/** Enough for any address or picker form; the checkout forms carry no files. */
export const MAX_FORM_BYTES = 64 * 1024;

export type BoundedFormResult =
  | { ok: true; form: URLSearchParams }
  | { ok: false; reason: 'too_large' | 'unsupported_content_type' };

/**
 * Parse a urlencoded form without buffering more than `maxBytes`.
 *
 * Multipart is refused rather than streamed: these forms carry only text, so
 * there is nothing to stream-parse and formData() would buffer an unbounded
 * upload before the first field is read.
 */
export async function readUrlEncodedForm(
  request: Request,
  maxBytes: number,
): Promise<BoundedFormResult> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.startsWith('application/x-www-form-urlencoded')) {
    return { ok: false, reason: 'unsupported_content_type' };
  }
  const body = await readBoundedText(request, maxBytes);
  if (body === null) return { ok: false, reason: 'too_large' };
  return { ok: true, form: new URLSearchParams(body) };
}

/** Read at most `maxBytes` from an untrusted body. Null means the limit was exceeded. */
export async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return '';

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}
