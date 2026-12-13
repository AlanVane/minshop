import { defineMiddleware } from "astro:middleware";
import type { APIContext, MiddlewareNext } from "astro";
import { env } from "cloudflare:workers";
import { verifyAccessJwt, type AccessIdentity } from "./features/auth/access";
import { accessGateDecision } from "./features/auth/accessGate";
import { verifySession } from "./features/auth/session";
import { adminCredential } from "./features/auth/admin";
import { adminGateDecision } from "./features/auth/adminGate";
import {
  getStoreSettings,
  parseStoreSettings,
  STORE_SETTINGS_SQL,
} from "./features/settings/db";
import {
  MENU_ITEMS_SQL,
  EMPTY_MENUS,
  groupMenus,
  type MenuItemRow,
} from "./features/navigation/db";
import {
  checkRateLimit,
  rateLimitBucket,
  rateLimitedResponse,
} from "./features/auth/rateLimit";
import { memberAwareCacheControl } from "./features/cache/public";
import { addCacheTags, responseCacheTags } from "./features/cache/tags";
import { normalizeSearchQuery } from "./features/search/query";
import { isForbiddenFormOrigin } from "./features/auth/formOrigin";
import {
  isMemberPublicPath,
  memberAccessMode,
  readMemberAccessMode,
  readMemberAccessSettings,
} from "./features/auth/memberAccess";
import { memberSessionIsActive } from "./features/auth/member";
import { requestI18n } from "./i18n";

/**
 * Admin auth gate. Protects BOTH the admin UI (`/admin/*`) and the admin API
 * (`/api/admin/*`) — the API is a separate path, so gating only `/admin` would
 * leave the mutation endpoints open.
 *
 * Precedence:
 *   1. Local dev (`astro dev`) → always allowed (no Access in front of localhost).
 *   2. Admin password set in D1 (via the setup wizard) → form login at
 *      `/admin/login` (password + optional Turnstile) that issues a signed session
 *      cookie; protected requests without a valid cookie are redirected to the
 *      login form (APIs get 401).
 *   3. Cloudflare Access assertion present → ALWAYS verify the JWT signature
 *      against the team JWKS (forge-proof, even against direct *.workers.dev
 *      hits). Access mode REQUIRES CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD; without
 *      both, an assertion is rejected (403) rather than trusted — a bare header is
 *      forgeable at the public origin, so trust-on-presence is a bypass.
 *   4. BOOTSTRAP (first run): no password yet and no Access → the setup wizard
 *      (`/admin/setup`) is OPEN so the operator can create the password; the rest
 *      of /admin bounces there. The wizard auto-logs-you-in on save, which trips
 *      step 2 and closes the window. Set the password promptly, or front /admin
 *      with Access, on a public deploy.
 *
 * Cloudflare Access is the recommended production protection (edge SSO/MFA); the
 * wizard-set password is the built-in alternative. See README → Admin auth. JWT
 * verification lives in features/auth/access.ts; session signing in
 * features/auth/session.ts.
 *
 * Optional members’ access (Admin → Member access) may gate the storefront when
 * mode is `store`. Selective product/category gates are enforced in those routes.
 */
function isProtected(pathname: string): boolean {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/api/admin" ||
    pathname.startsWith("/api/admin/")
  );
}

/** API and HTML paths that may need member_access_mode without a prior settings load. */
function needsMemberSettings(pathname: string): boolean {
  return (
    pathname.startsWith("/api/") ||
    pathname === "/login" ||
    (!pathname.startsWith("/_") && !pathname.startsWith("/partials/"))
  );
}

async function gate(
  context: APIContext,
  next: MiddlewareNext,
): Promise<Response> {
  // Runtime settings overlay (store name etc.) — only for HTML page requests, so
  // the storefront/admin can reflect wizard-set values without a redeploy. APIs and
  // static assets skip it (one indexed D1 read per page, not per asset/API call).
  const path = context.url.pathname;
  const isDocument =
    !path.startsWith("/api/") &&
    !path.startsWith("/_") &&
    !path.startsWith("/partials/");
  if (isDocument) {
    // Storefront documents also need the header/footer menus. Both reads go in
    // ONE batch so /cart, /checkout, /account, /order, and /pay — which are never
    // edge-cached — don't pay a second D1 round trip.
    const wantsMenus = !path.startsWith("/admin");
    try {
      if (wantsMenus) {
        const [settings, menus] = await env.DB.batch<Record<string, string>>([
          env.DB.prepare(STORE_SETTINGS_SQL),
          env.DB.prepare(MENU_ITEMS_SQL),
        ]);
        context.locals.settings = parseStoreSettings(
          (settings.results ?? []) as Array<{ key: string; value: string }>,
        );
        context.locals.menus = groupMenus(
          (menus.results ?? []) as unknown as MenuItemRow[],
          context.locals.settings.homePage,
        );
      } else {
        context.locals.settings = await getStoreSettings(env.DB);
      }
    } catch {
      // A batch is all-or-nothing, so a missing `menu_items` table (pre-migration)
      // would take settings down with it — and losing settings silently
      // disables the first-run setup funnel below. Retry settings alone.
      // Empty menus render a bare header and a copyright-only footer: degraded
      // but navigable. Losing settings is not.
      try {
        context.locals.settings = await getStoreSettings(env.DB);
        context.locals.menus = EMPTY_MENUS;
      } catch {
        // Settings table missing too → fall back to build-time defaults.
      }
    }
  }

  // First-run funnel: until the setup wizard is finished, send the STOREFRONT to it
  // too — the admin already redirects /admin → /admin/setup the same way. Skips
  // /admin (its own gate), /api, and assets to avoid loops; only fires once settings
  // loaded and setup_complete isn't set.
  if (
    isDocument &&
    !path.startsWith("/admin") &&
    context.locals.settings &&
    !context.locals.settings.setupComplete
  ) {
    return context.redirect("/admin/setup", 302);
  }

  // Throttle anonymous, resource-spending mutations and cache-missing searches.
  // Webhooks are excluded: providers retry them and signatures are verified.
  const bucket = rateLimitBucket(
    context.request.method,
    path,
    normalizeSearchQuery(context.url.searchParams.get("q") ?? "") !== "",
    context.url.searchParams.get("method") ?? "",
  );
  if (bucket) {
    const limiter =
      bucket === "auth"
        ? env.AUTH_RATE_LIMITER
        : bucket === "checkout"
          ? env.CHECKOUT_RATE_LIMITER
          : env.SEARCH_RATE_LIMITER;
    try {
      if (!(await checkRateLimit(limiter, context.request, path))) {
        console.warn(JSON.stringify({ event: "rate_limited", bucket, path }));
        return rateLimitedResponse(path, context.locals.i18n);
      }
    } catch (error) {
      // A limiter outage must not make checkout or login unavailable. Binding
      // failures remain visible in Workers Logs for operational follow-up.
      console.error(
        JSON.stringify({
          event: "rate_limit_error",
          bucket,
          path,
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  // Optional members’ access. Resolve the session on storefront requests; when
  // mode is `store`, require it before any non-public path (webhooks/admin stay open).
  if (!isProtected(path)) {
    let settings = context.locals.settings;
    if (!settings && needsMemberSettings(path)) {
      const read = await readMemberAccessSettings(() =>
        getStoreSettings(env.DB),
      );
      if (!read.available) {
        // A failed full read must not be mistaken for a public storefront.
        // Try the one row that decides the gate: a store that never enabled
        // member access can keep serving defaults, while a gated store (or a
        // failed mode read) still refuses the request.
        const mode = await readMemberAccessMode(env.DB);
        if (mode !== "off") {
          console.error(
            JSON.stringify({
              event: "member_settings_unavailable",
              path,
              mode,
            }),
          );
          return new Response(context.locals.i18n.t("storefront.unavailable"), {
            status: 503,
          });
        }
      } else {
        settings = read.settings;
      }
    }
    const mode = memberAccessMode(settings);
    context.locals.memberAccessMode = mode;
    if (mode !== "off" && env.AUTH_SECRET) {
      context.locals.memberAuthenticated = await memberSessionIsActive(
        env.DB,
        context.cookies.get("member_session")?.value,
        env.AUTH_SECRET,
        Date.now() / 1000,
      );
    } else {
      context.locals.memberAuthenticated = false;
    }

    if (
      mode === "store" &&
      !isMemberPublicPath(path) &&
      !context.locals.memberAuthenticated
    ) {
      if (!env.AUTH_SECRET) {
        return new Response(
          "Member access is enabled but AUTH_SECRET is not set.",
          { status: 503 },
        );
      }
      if (path.startsWith("/api/")) {
        return new Response("Member access required.", { status: 401 });
      }
      const next = `${path}${context.url.search}`;
      return context.redirect(`/login?next=${encodeURIComponent(next)}`, 303);
    }

    return next();
  }

  // 1-4. The pure precedence lives in features/auth/adminGate.ts. This block
  // only performs the credential, session, and Access lookups it needs.
  const dev = import.meta.env.DEV;

  // 1. Localhost dev has no Access edge — don't lock yourself out.
  // 2. Steady state: an admin password is set (via the setup wizard) → require a
  //    valid signed session. Checked before the Access header so it can't be
  //    bypassed by forging it.
  const credential = dev
    ? { enabled: false as const, tagSource: "" }
    : await adminCredential(env.DB);
  const session = credential.enabled
    ? (context.cookies.get("admin_session")?.value ?? null)
    : null;
  // Sign/verify with AUTH_SECRET (high-entropy key); the credential is the bound tag.
  const signingKey = env.AUTH_SECRET || credential.tagSource;
  const sessionValid = credential.enabled
    ? await verifySession(
        session,
        signingKey,
        credential.tagSource,
        Date.now() / 1000,
      )
    : false;

  // 3. Cloudflare Access. The edge injects a signed JWT into the origin request.
  //    We ALWAYS verify its signature (against the team JWKS) — the header is
  //    otherwise trivially forgeable against the public *.workers.dev origin,
  //    which bypasses the edge Access app bound to your custom hostname. So
  //    Access mode REQUIRES CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD; without both we
  //    fail closed rather than trust an unverifiable header.
  const access = dev
    ? ({ action: "bootstrap" } as const)
    : accessGateDecision(
        context.request.headers.get("Cf-Access-Jwt-Assertion"),
        env.CF_ACCESS_TEAM_DOMAIN,
        env.CF_ACCESS_AUD,
        context.locals.i18n,
      );
  let identity: AccessIdentity | null = null;
  if (!credential.enabled && access.action === "verify") {
    try {
      identity = await verifyAccessJwt(access.token, {
        teamDomain: access.teamDomain,
        aud: access.aud,
      });
    } catch {
      identity = null; // JWKS unreachable etc. → fail closed
    }
  }

  // 4. Bootstrap (first run): no admin password and no Access configuration. The
  //    setup wizard is open so the operator can create the password — which trips
  //    step 2 and locks the door. Everything else under /admin bounces to setup;
  //    admin APIs get 401. (Set the password promptly, or front /admin with
  //    Cloudflare Access, to close this window. See README → Admin auth.)
  const decision = adminGateDecision(
    {
      dev,
      path,
      credentialEnabled: credential.enabled,
      sessionValid,
      access,
      accessIdentityValid: identity !== null,
    },
    context.locals.i18n,
  );
  if (identity) context.locals.adminEmail = identity.email;
  if (decision.action === "respond") {
    return new Response(decision.message, { status: decision.status });
  }
  if (decision.action === "redirect") {
    return context.redirect(decision.location, 303);
  }
  return next();
}

async function route(
  context: APIContext,
  next: MiddlewareNext,
): Promise<Response> {
  const path = context.url.pathname;
  // Every route renders through a translator: the admin language on admin paths,
  // the store language everywhere else (see src/i18n/index.ts).
  context.locals.i18n = requestI18n(path, context.cookies);
  const productError =
    path.startsWith("/products/") && context.url.searchParams.has("error");

  let response = isForbiddenFormOrigin(context.request, context.url)
    ? new Response(
        `Cross-site ${context.request.method} form submissions are forbidden`,
        {
          status: 403,
        },
      )
    : await gate(context, next);

  // Workers Caching heuristically stores headerless responses, so make every
  // response explicit: only allowlisted public successes/301s are shared.
  // Member access makes storefront responses shopper-specific. Disable shared
  // caching for the whole store while any mode is on: a member's 200 must never
  // be replayed to an anonymous visitor, and an anonymous cached page must not
  // hide gated content from a member.
  const cacheControl = memberAwareCacheControl(
    context.locals.memberAccessMode,
    path,
    response.status,
    response.headers.get("cache-control"),
    productError,
  );
  if (response.headers.get("cache-control") !== cacheControl) {
    try {
      response.headers.set("cache-control", cacheControl);
    } catch {
      // Redirect responses can have immutable headers.
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: new Headers(response.headers),
      });
      response.headers.set("cache-control", cacheControl);
    }
  }

  const cacheTags = responseCacheTags(path, response.status);
  if (cacheTags.length > 0) {
    try {
      addCacheTags(response.headers, cacheTags);
    } catch {
      // A route-specific response can have immutable headers even when its
      // Cache-Control already matched. Rebuild before adding purge metadata.
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: new Headers(response.headers),
      });
      addCacheTags(response.headers, cacheTags);
    }
  }

  return response;
}

// Response hardening for a store on a real domain. Applied to EVERY response.
const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff", // don't MIME-sniff responses
  "x-frame-options": "DENY", // block framing (clickjacking) — nothing here is meant to be embedded
  "strict-transport-security": "max-age=31536000; includeSubDomains", // force HTTPS for a year
};

/** Add the security headers, rebuilding when the response's headers are immutable
 *  (e.g. a Response.redirect to a payment provider, or a Cache API hit). */
function withSecurityHeaders(res: Response): Response {
  try {
    for (const [k, v] of Object.entries(SECURITY_HEADERS))
      res.headers.set(k, v);
    return res;
  } catch {
    const rebuilt = new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: new Headers(res.headers),
    });
    for (const [k, v] of Object.entries(SECURITY_HEADERS))
      rebuilt.headers.set(k, v);
    return rebuilt;
  }
}

export const onRequest = defineMiddleware(async (context, next) => {
  return withSecurityHeaders(await route(context, next));
});
