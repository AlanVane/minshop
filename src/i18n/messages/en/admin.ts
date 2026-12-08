import type { Message } from '../../core';

export const admin = {
  'admin.language': 'Admin language',

  // Responses shared by the admin routes.
  'admin.notFound': 'Not found',
  'admin.invalidId': 'Invalid id',
  'admin.unknownAction': 'Unknown action',

  // AdminLayout: document title, sidebar, and the banners above every page.
  'admin.layout.pageTitle': '{title} — {store} admin',
  'admin.layout.pageTitleDefault': '{store} admin',
  'admin.layout.viewStore': 'View store',
  'admin.layout.logOut': 'Log out',
  'admin.layout.setupNudge':
    '<strong class="font-semibold">Finish setting up your store</strong> — store name, payment status, and more.',
  'admin.layout.demoMode':
    '<strong class="font-semibold">No real payment method configured.</strong> Only <strong>Demo checkout</strong> can take orders right now — they\'re recorded and tagged <code class="rounded bg-amber-100 px-1 text-xs">demo</code>. Shoppers see setup links for Card &amp; Lightning until you add a key. Demo stays available alongside real rails.',
  'admin.layout.shippingBlocked':
    '<strong class="font-semibold">Shipping checkout is blocked by invalid configuration:</strong> {reason}',
  'admin.layout.inventoryAttention': {
    one: '<strong class="font-semibold">Inventory needs attention.</strong> {count} paid order line arrived after its stock hold ended and could not be fully deducted. Open the affected orders and reconcile stock.',
    other:
      '<strong class="font-semibold">Inventory needs attention.</strong> {count} paid order lines arrived after their stock hold ended and could not be fully deducted. Open the affected orders and reconcile stock.',
  },
  'admin.nav.heading': 'Admin',
  'admin.nav.toggle': 'Toggle admin sections',
  'admin.nav.menu': 'Menu',
  'admin.nav.dashboard': 'Dashboard',
  'admin.nav.products': 'Products',
  'admin.nav.orders': 'Orders',
  'admin.nav.customers': 'Customers',
  'admin.nav.categories': 'Categories',
  'admin.nav.pages': 'Pages',
  'admin.nav.navigation': 'Navigation',
  'admin.nav.shipping': 'Shipping',
  'admin.nav.members': 'Member access',
  'admin.nav.media': 'Media',
  'admin.nav.settings': 'Settings',
  'admin.nav.password': 'Password',

  // Dashboard (src/pages/admin/index.astro).
  'admin.dashboard.title': 'Dashboard',
  'admin.dashboard.netRevenue': 'Net revenue',
  'admin.dashboard.refunded': '{amount} refunded',
  'admin.dashboard.orders': 'Orders',
  'admin.dashboard.products': 'Products',
  'admin.dashboard.customers': 'Customers',
  'admin.dashboard.recentOrders': 'Recent orders',
  'admin.dashboard.viewAll': 'View all',
  'admin.dashboard.noOrders': 'No orders yet.',
  'admin.dashboard.lowStock': 'Low stock',
  'admin.dashboard.stockLeft': { other: '{count} left' },
  'admin.dashboard.wellStocked': 'Everything\'s well-stocked.',

  // RevenueChart. The heading and summary keep their `&middot;` entity, so they
  // render through th().
  'admin.chart.heading': { other: 'Revenue &middot; last {count} days' },
  'admin.chart.summary': {
    one: '{total} &middot; {count} order',
    other: '{total} &middot; {count} orders',
  },
  'admin.chart.ariaLabel': { other: 'Daily revenue for the last {count} days' },
  'admin.chart.barTitle': {
    one: '{day}: {total} · {count} order',
    other: '{day}: {total} · {count} orders',
  },

  // Login (src/pages/admin/login.astro).
  'admin.login.pageTitle': 'Admin login',
  'admin.login.heading': 'Admin sign in',
  'admin.login.password': 'Password',
  'admin.login.submit': 'Sign in',
  'admin.login.verificationFailed': 'Verification failed — please try again.',
  'admin.login.incorrectPassword': 'Incorrect password.',

  // Cloudflare Access gate (src/features/auth/accessGate.ts): plain-text 403s.
  'admin.access.misconfigured':
    'Cloudflare Access is misconfigured: set both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD.',
  'admin.access.required': 'Cloudflare Access authentication required.',
  'admin.access.notConfigured':
    'Cloudflare Access is not configured: set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD.',
  'admin.access.invalidToken': 'Invalid Access token.',

  // Admin gate responses (src/middleware.ts): plain-text 401s for admin APIs.
  'admin.gate.authRequired': 'Authentication required.',
  'admin.gate.notSetUp': 'Admin not set up yet — complete /admin/setup first.',
  "admin.members.title": "Member access",
  "admin.members.eyebrow": "Storefront access",
  "admin.members.intro": "Optional gate for members’ clubs and local groups. Off by default. Codes are stored only as salted PBKDF2 hashes; disabling a code invalidates sessions issued from it. Sessions are signed with <code>AUTH_SECRET</code>.",
  "admin.members.errors.invalidMode": "Choose a valid access mode.",
  "admin.members.errors.codeLength": "Code must be at least 12 characters",
  "admin.members.errors.invalidExpiry": "Enter a valid expiry time.",
  "admin.members.saved.mode": "Access mode saved.",
  "admin.members.saved.code": "Access code created.",
  "admin.members.mode.title": "Access mode",
  "admin.members.mode.offLabel": "Off",
  "admin.members.mode.offDesc": "public storefront (default).",
  "admin.members.mode.storeLabel": "Entire store",
  "admin.members.mode.storeDesc": "visitors must enter a code before browsing or buying.",
  "admin.members.mode.selectiveLabel": "Selected products & categories",
  "admin.members.mode.selectiveDesc": "public catalog; items marked Members only require a code.",
  "admin.members.saveMode": "Save mode",
  "admin.members.codes.title": "Access codes",
  "admin.members.form.label": "Label",
  "admin.members.form.labelPlaceholder": "Main lodge members",
  "admin.members.form.expiry": "Expiry (optional)",
  "admin.members.form.expiryHint": "Store time zone: {timeZone}",
  "admin.members.form.code": "New access code",
  "admin.members.form.create": "Create code",
  "admin.members.table.label": "Label",
  "admin.members.table.status": "Status",
  "admin.members.table.lastUsed": "Last used",
  "admin.members.table.expires": "Expires",
  "admin.members.status.enabled": "Enabled",
  "admin.members.status.disabled": "Disabled",
  "admin.members.never": "Never",
  "admin.members.enable": "Enable",
  "admin.members.disable": "Disable",
  "admin.members.empty": "No member codes yet.",
  "admin.password.title": "Admin password",
  "admin.password.intro": "Changing the password signs out every other admin session. This browser stays signed in.",
  "admin.password.updated": "Password updated.",
  "admin.password.currentPassword": "Current password",
  "admin.password.newPassword": "New password",
  "admin.password.confirmPassword": "Confirm new password",
  "admin.password.update": "Update password",
  "admin.password.recovery.title": "Recovery code",
  "admin.password.recovery.set": "Set",
  "admin.password.recovery.notSet": "Not set",
  "admin.password.recovery.help": "Generate a one-time code before you need it. If you forget the password, use the code on the sign-in page to set a new one. It is shown only once; generating a new code replaces the old one. Changing the password also clears it.",
  "admin.password.recovery.saveNow": "Save this code now. It will not be shown again.",
  "admin.password.recovery.replace": "Replace recovery code",
  "admin.password.recovery.generate": "Generate recovery code",
  "admin.password.errors.currentIncorrect": "Current password is incorrect.",
  "admin.password.errors.tooShort": "New password must be at least {min} characters.",
  "admin.password.errors.tooLong": "New password must be at most {max} characters.",
  "admin.password.errors.mismatch": "New passwords do not match.",
  "admin.password.errors.sameAsCurrent": "New password must be different from the current one.",
  "admin.password.errors.credentialsChanged": "Admin credentials changed. Refresh the page and try again.",
  "admin.password.reset.title": "Reset admin password",
  "admin.password.reset.intro": "Enter the one-time recovery code you saved from Admin → Password, then choose a new password.",
  "admin.password.reset.recoveryCode": "Recovery code",
  "admin.password.reset.submit": "Set new password",
  "admin.password.reset.back": "Back to sign in",
  "admin.password.reset.verificationFailed": "Verification failed — please try again.",
  "admin.password.reset.rule": "Use a new password between {min} and {max} characters, and confirm it.",
  "admin.password.reset.invalidCode": "Recovery code is invalid or already used.",

  "admin.login.passwordUpdated": "Password updated. Sign in with your new password.",
  "admin.login.recoveryLink": "Forgot password? Use a recovery code",

} satisfies Record<`admin.${string}`, Message>;
