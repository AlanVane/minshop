// Response hardening for a store on a real domain. Applied to every response.
//
// The static CSP policy carries the directives that are not page-specific.
// Astro adds a second, page-specific policy with script/style hashes on HTML
// responses (see astro.config.mjs). Browsers enforce both policies as an
// intersection, so this policy must not set `default-src`, `script-src`, or
// `style-src` without those hashes, or every inline script would be blocked.
// Capability pages set `referrer-policy: no-referrer` themselves; keep their
// stricter value instead of overwriting it.
const CSP_DIRECTIVES = [
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https:",
  "frame-ancestors 'none'",
] as const;

export const STATIC_CSP = CSP_DIRECTIVES.join("; ");

export const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff", // don't MIME-sniff responses
  "x-frame-options": "DENY", // block framing (clickjacking) — nothing here is meant to be embedded
  "strict-transport-security": "max-age=31536000; includeSubDomains", // force HTTPS for a year
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": STATIC_CSP,
};

/**
 * Astro renders a page-specific CSP policy with script/style hashes on HTML
 * responses and sets it as a header. Keep that policy and append ours as a
 * second policy: browsers enforce the intersection, so the hashed inline
 * scripts stay allowed while our network/framing restrictions still apply.
 */
function mergedCsp(existing: string | null): string {
  if (!existing) return STATIC_CSP;
  if (existing.includes("frame-ancestors 'none'")) return existing;
  return `${existing}, ${STATIC_CSP}`;
}

/** Add the security headers, rebuilding when the response's headers are immutable
 *  (e.g. a Response.redirect to a payment provider, or a Cache API hit). */
export function withSecurityHeaders(res: Response): Response {
  try {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (k === "referrer-policy" && res.headers.has(k)) continue;
      if (k === "content-security-policy") {
        res.headers.set(k, mergedCsp(res.headers.get(k)));
        continue;
      }
      res.headers.set(k, v);
    }
    return res;
  } catch {
    const rebuilt = new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: new Headers(res.headers),
    });
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (k === "referrer-policy" && rebuilt.headers.has(k)) continue;
      if (k === "content-security-policy") {
        rebuilt.headers.set(k, mergedCsp(rebuilt.headers.get(k)));
        continue;
      }
      rebuilt.headers.set(k, v);
    }
    return rebuilt;
  }
}
