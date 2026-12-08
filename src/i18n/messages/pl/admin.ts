import type { Catalog } from '../../core';

export const admin = {
  'admin.language': 'Język panelu',

  // Responses shared by the admin routes.
  'admin.notFound': 'Nie znaleziono',
  'admin.invalidId': 'Nieprawidłowy identyfikator',
  'admin.unknownAction': 'Nieznana akcja',

  // AdminLayout: document title, sidebar, and the banners above every page.
  'admin.layout.pageTitle': '{title} – panel {store}',
  'admin.layout.pageTitleDefault': 'Panel {store}',
  'admin.layout.viewStore': 'Zobacz sklep',
  'admin.layout.logOut': 'Wyloguj się',
  'admin.layout.setupNudge':
    '<strong class="font-semibold">Dokończ konfigurację sklepu</strong> – nazwa sklepu, status płatności i więcej.',
  'admin.layout.demoMode':
    '<strong class="font-semibold">Nie skonfigurowano żadnej prawdziwej metody płatności.</strong> Obecnie zamówienia może przyjmować tylko <strong>Kasa demo</strong> – są one zapisywane i oznaczane jako <code class="rounded bg-amber-100 px-1 text-xs">demo</code>. Dopóki nie dodasz klucza, kupujący widzą linki do konfiguracji płatności kartą i Lightning. Kasa demo pozostaje dostępna obok prawdziwych metod płatności.',
  'admin.layout.shippingBlocked':
    '<strong class="font-semibold">Zamówienia z dostawą są zablokowane przez nieprawidłową konfigurację:</strong> {reason}',
  'admin.layout.inventoryAttention': {
    one: '<strong class="font-semibold">Stany magazynowe wymagają uwagi.</strong> {count} pozycja zamówienia została opłacona po wygaśnięciu rezerwacji towaru i nie udało się w pełni zdjąć jej ze stanu. Otwórz zamówienia, których to dotyczy, i uzgodnij stany.',
    few: '<strong class="font-semibold">Stany magazynowe wymagają uwagi.</strong> {count} pozycje zamówień zostały opłacone po wygaśnięciu rezerwacji towaru i nie udało się w pełni zdjąć ich ze stanu. Otwórz zamówienia, których to dotyczy, i uzgodnij stany.',
    many: '<strong class="font-semibold">Stany magazynowe wymagają uwagi.</strong> {count} pozycji zamówień zostało opłaconych po wygaśnięciu rezerwacji towaru i nie udało się w pełni zdjąć ich ze stanu. Otwórz zamówienia, których to dotyczy, i uzgodnij stany.',
    other:
      '<strong class="font-semibold">Stany magazynowe wymagają uwagi.</strong> {count} pozycji zamówień zostało opłaconych po wygaśnięciu rezerwacji towaru i nie udało się w pełni zdjąć ich ze stanu. Otwórz zamówienia, których to dotyczy, i uzgodnij stany.',
  },
  'admin.nav.heading': 'Panel',
  'admin.nav.toggle': 'Pokaż lub ukryj sekcje panelu',
  'admin.nav.menu': 'Menu',
  'admin.nav.dashboard': 'Pulpit',
  'admin.nav.products': 'Produkty',
  'admin.nav.orders': 'Zamówienia',
  'admin.nav.customers': 'Klienci',
  'admin.nav.categories': 'Kategorie',
  'admin.nav.pages': 'Strony',
  'admin.nav.navigation': 'Nawigacja',
  'admin.nav.shipping': 'Dostawa',
  'admin.nav.media': 'Multimedia',
  'admin.nav.settings': 'Ustawienia',

  // Dashboard (src/pages/admin/index.astro).
  'admin.dashboard.title': 'Pulpit',
  'admin.dashboard.netRevenue': 'Przychód po zwrotach',
  'admin.dashboard.refunded': 'Zwrócono {amount}',
  'admin.dashboard.orders': 'Zamówienia',
  'admin.dashboard.products': 'Produkty',
  'admin.dashboard.customers': 'Klienci',
  'admin.dashboard.recentOrders': 'Ostatnie zamówienia',
  'admin.dashboard.viewAll': 'Zobacz wszystkie',
  'admin.dashboard.noOrders': 'Brak zamówień.',
  'admin.dashboard.lowStock': 'Niski stan magazynowy',
  'admin.dashboard.stockLeft': {
    one: 'Została {count} szt.',
    few: 'Zostały {count} szt.',
    many: 'Zostało {count} szt.',
    other: 'Zostało {count} szt.',
  },
  'admin.dashboard.wellStocked': 'Stany magazynowe są w porządku.',

  // RevenueChart. The heading and summary keep their `&middot;` entity, so they
  // render through th().
  'admin.chart.heading': {
    one: 'Przychód &middot; ostatni {count} dzień',
    few: 'Przychód &middot; ostatnie {count} dni',
    many: 'Przychód &middot; ostatnie {count} dni',
    other: 'Przychód &middot; ostatnie {count} dnia',
  },
  'admin.chart.summary': {
    one: '{total} &middot; {count} zamówienie',
    few: '{total} &middot; {count} zamówienia',
    many: '{total} &middot; {count} zamówień',
    other: '{total} &middot; {count} zamówienia',
  },
  'admin.chart.ariaLabel': {
    one: 'Dzienny przychód z ostatniego {count} dnia',
    few: 'Dzienny przychód z ostatnich {count} dni',
    many: 'Dzienny przychód z ostatnich {count} dni',
    other: 'Dzienny przychód z ostatnich {count} dnia',
  },
  'admin.chart.barTitle': {
    one: '{day}: {total} · {count} zamówienie',
    few: '{day}: {total} · {count} zamówienia',
    many: '{day}: {total} · {count} zamówień',
    other: '{day}: {total} · {count} zamówienia',
  },

  // Login (src/pages/admin/login.astro).
  'admin.login.pageTitle': 'Logowanie do panelu',
  'admin.login.heading': 'Logowanie do panelu',
  'admin.login.password': 'Hasło',
  'admin.login.submit': 'Zaloguj się',
  'admin.login.verificationFailed': 'Weryfikacja nie powiodła się – spróbuj ponownie.',
  'admin.login.incorrectPassword': 'Nieprawidłowe hasło.',

  // Cloudflare Access gate (src/features/auth/accessGate.ts): plain-text 403s.
  'admin.access.misconfigured':
    'Cloudflare Access jest błędnie skonfigurowany: ustaw zarówno CF_ACCESS_TEAM_DOMAIN, jak i CF_ACCESS_AUD.',
  'admin.access.required': 'Wymagane uwierzytelnienie przez Cloudflare Access.',
  'admin.access.notConfigured':
    'Cloudflare Access nie jest skonfigurowany: ustaw CF_ACCESS_TEAM_DOMAIN i CF_ACCESS_AUD.',
  'admin.access.invalidToken': 'Nieprawidłowy token Access.',

  // Admin gate responses (src/middleware.ts): plain-text 401s for admin APIs.
  'admin.gate.authRequired': 'Wymagane uwierzytelnienie.',
  'admin.gate.notSetUp': 'Panel nie jest jeszcze skonfigurowany – najpierw dokończ /admin/setup.',
  "admin.nav.members": "Dostęp członkowski",
  "admin.nav.password": "Hasło",

  "admin.members.title": "Dostęp członkowski",
  "admin.members.eyebrow": "Dostęp do sklepu",
  "admin.members.intro": "Opcjonalna brama dla klubów członkowskich i lokalnych grup. Domyślnie wyłączona. Kody są przechowywane wyłącznie jako solone skróty PBKDF2; wyłączenie kodu unieważnia sesje z niego wydane. Sesje są podpisywane przez <code>AUTH_SECRET</code>.",
  "admin.members.errors.invalidMode": "Wybierz prawidłowy tryb dostępu.",
  "admin.members.errors.codeLength": "Kod musi mieć co najmniej 12 znaków",
  "admin.members.saved.mode": "Tryb dostępu zapisany.",
  "admin.members.saved.code": "Kod dostępu utworzony.",
  "admin.members.mode.title": "Tryb dostępu",
  "admin.members.mode.offLabel": "Wyłączony",
  "admin.members.mode.offDesc": "publiczna witryna (domyślnie).",
  "admin.members.mode.storeLabel": "Cały sklep",
  "admin.members.mode.storeDesc": "odwiedzający muszą podać kod przed przeglądaniem lub zakupem.",
  "admin.members.mode.selectiveLabel": "Wybrane produkty i kategorie",
  "admin.members.mode.selectiveDesc": "publiczny katalog; pozycje oznaczone jako Tylko dla członków wymagają kodu.",
  "admin.members.saveMode": "Zapisz tryb",
  "admin.members.codes.title": "Kody dostępu",
  "admin.members.form.label": "Etykieta",
  "admin.members.form.labelPlaceholder": "Członkowie głównego domku",
  "admin.members.form.expiry": "Ważność (opcjonalnie)",
  "admin.members.form.code": "Nowy kod dostępu",
  "admin.members.form.create": "Utwórz kod",
  "admin.members.table.label": "Etykieta",
  "admin.members.table.status": "Status",
  "admin.members.table.lastUsed": "Ostatnio użyty",
  "admin.members.table.expires": "Wygasa",
  "admin.members.status.enabled": "Włączony",
  "admin.members.status.disabled": "Wyłączony",
  "admin.members.never": "Nigdy",
  "admin.members.enable": "Włącz",
  "admin.members.disable": "Wyłącz",
  "admin.members.empty": "Brak kodów członkowskich.",
  "admin.password.title": "Hasło administratora",
  "admin.password.intro": "Zmiana hasła wylogowuje wszystkie inne sesje administratora. Ta przeglądarka pozostaje zalogowana.",
  "admin.password.updated": "Hasło zaktualizowane.",
  "admin.password.currentPassword": "Obecne hasło",
  "admin.password.newPassword": "Nowe hasło",
  "admin.password.confirmPassword": "Potwierdź nowe hasło",
  "admin.password.update": "Zaktualizuj hasło",
  "admin.password.recovery.title": "Kod odzyskiwania",
  "admin.password.recovery.set": "Ustawiony",
  "admin.password.recovery.notSet": "Nie ustawiono",
  "admin.password.recovery.help": "Wygeneruj jednorazowy kod, zanim będzie potrzebny. Jeśli zapomnisz hasła, użyj kodu na stronie logowania, aby ustawić nowe. Kod jest pokazywany tylko raz; wygenerowanie nowego zastępuje stary. Zmiana hasła również go usuwa.",
  "admin.password.recovery.saveNow": "Zapisz ten kod teraz. Nie zostanie ponownie pokazany.",
  "admin.password.recovery.replace": "Zastąp kod odzyskiwania",
  "admin.password.recovery.generate": "Wygeneruj kod odzyskiwania",
  "admin.password.errors.currentIncorrect": "Obecne hasło jest nieprawidłowe.",
  "admin.password.errors.tooShort": "Nowe hasło musi mieć co najmniej {min} znaków.",
  "admin.password.errors.tooLong": "Nowe hasło może mieć najwyżej {max} znaków.",
  "admin.password.errors.mismatch": "Nowe hasła nie są zgodne.",
  "admin.password.errors.sameAsCurrent": "Nowe hasło musi różnić się od obecnego.",
  "admin.password.errors.credentialsChanged": "Dane administratora uległy zmianie. Odśwież stronę i spróbuj ponownie.",
  "admin.password.reset.title": "Zmień hasło administratora",
  "admin.password.reset.intro": "Wpisz jednorazowy kod odzyskiwania zapisany w Admin → Hasło, a następnie wybierz nowe hasło.",
  "admin.password.reset.recoveryCode": "Kod odzyskiwania",
  "admin.password.reset.submit": "Ustaw nowe hasło",
  "admin.password.reset.back": "Powrót do logowania",
  "admin.password.reset.verificationFailed": "Weryfikacja nie powiodła się — spróbuj ponownie.",
  "admin.password.reset.rule": "Użyj nowego hasła o długości od {min} do {max} znaków i potwierdź je.",
  "admin.password.reset.invalidCode": "Kod odzyskiwania jest nieprawidłowy lub już użyty.",

  "admin.login.passwordUpdated": "Hasło zaktualizowane. Zaloguj się nowym hasłem.",
  "admin.login.recoveryLink": "Nie pamiętasz hasła? Użyj kodu odzyskiwania",

} satisfies Catalog;
