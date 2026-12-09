import type { Catalog } from '../../core';

export const adminOrders = {
  'adminOrders.errors.notFound': 'Nie znaleziono',

  // Stored order states, shown as labels only (filters and URLs keep the codes).
  'adminOrders.status.paid': 'opłacone',
  'adminOrders.status.refunded': 'zwrócone',
  'adminOrders.status.pending': 'oczekujące',
  'adminOrders.fulfillment.fulfilled': 'Wysłane',
  'adminOrders.fulfillment.unfulfilled': 'Niewysłane',

  // Filter options (features/orders/filter.ts).
  'adminOrders.filter.statusPaid': 'Opłacone',
  'adminOrders.filter.statusPartiallyRefunded': 'Częściowo zwrócone',
  'adminOrders.filter.statusRefunded': 'Zwrócone',
  'adminOrders.filter.statusPending': 'Nieopłacone',
  'adminOrders.filter.methodStripe': 'Karta (Stripe)',
  'adminOrders.filter.methodOpennode': 'Bitcoin (OpenNode)',
  'adminOrders.filter.methodDemo': 'Demo',

  // Order list (admin/orders/index.astro).
  'adminOrders.list.matchCount': {
    one: '{count} zamówienie',
    few: '{count} zamówienia',
    many: '{count} zamówień',
    other: '{count} zamówienia',
  },
  'adminOrders.list.title': 'Zamówienia',
  'adminOrders.list.lookupNoMatch': 'Żadne zamówienie nie pasuje do „{query}”.',
  'adminOrders.list.inventoryExceptionsTitle': {
    one: '{count} rozbieżność magazynowa wymaga uwagi',
    few: '{count} rozbieżności magazynowe wymagają uwagi',
    many: '{count} rozbieżności magazynowych wymaga uwagi',
    other: '{count} rozbieżności magazynowej wymaga uwagi',
  },
  'adminOrders.list.inventoryExceptionsHelp':
    'Płatności za te zamówienia wpłynęły po wygaśnięciu rezerwacji towaru. Otwórz każde z nich, aby uzgodnić ilość sprzedaną ponad stan.',
  'adminOrders.list.snapshotIssuesTitle': 'Uszkodzone migawki koszyka wymagają uwagi',
  'adminOrders.list.snapshotIssuesHelp':
    'Te opłacone zamówienia zapisano bez pozycji, ponieważ nie udało się odczytać migawki od dostawcy. Otwórz każde zamówienie, aby je sprawdzić i oznaczyć.',
  'adminOrders.list.unitsOversold': {
    one: 'Sprzedano {count} sztukę ponad stan',
    few: 'Sprzedano {count} sztuki ponad stan',
    many: 'Sprzedano {count} sztuk ponad stan',
    other: 'Sprzedano {count} sztuki ponad stan',
  },
  'adminOrders.list.refundEventsTitle': {
    one: '{count} zwrot środków wymaga uwagi',
    few: '{count} zwroty środków wymagają uwagi',
    many: '{count} zwrotów środków wymaga uwagi',
    other: '{count} zwrotu środków wymaga uwagi',
  },
  'adminOrders.list.refundEventsHelp':
    'Operator płatności zgłosił te zwroty środków, ale nie udało się ich zastosować. Nic nie zostało jeszcze odjęte od przychodu.',
  'adminOrders.list.conflictsWith':
    'Konflikt z <a href="{href}" class="underline">zamówieniem nr {ref}</a>',
  'adminOrders.list.refundErrorCurrencyMismatch': 'niezgodność waluty',
  'adminOrders.list.dismiss': 'Odrzuć',
  'adminOrders.list.noOrderForPayment': 'Żadne zamówienie nie odpowiada tej płatności',
  'adminOrders.list.retry': 'Ponów',
  'adminOrders.list.lookupPlaceholder': 'Nr lub ID zamówienia',
  'adminOrders.list.lookupLabel': 'Znajdź zamówienie po numerze lub ID',
  'adminOrders.list.find': 'Znajdź',
  'adminOrders.list.exportFiltered': 'Eksportuj widoczne',
  'adminOrders.list.exportAll': 'Eksportuj CSV',
  'adminOrders.list.filterPayment': 'Płatność',
  'adminOrders.list.filterAnyPayment': 'Wszystkie płatności',
  'adminOrders.list.filterFulfillment': 'Wysyłka',
  'adminOrders.list.filterAnyFulfillment': 'Dowolny status wysyłki',
  'adminOrders.list.filterMethod': 'Metoda',
  'adminOrders.list.filterAnyMethod': 'Wszystkie metody',
  'adminOrders.list.colOrder': 'Nr zamówienia',
  'adminOrders.list.colPublicId': 'Publiczny ID',
  'adminOrders.list.colEmail': 'E-mail',
  'adminOrders.list.colTotal': 'Razem',
  'adminOrders.list.colStatus': 'Status',
  'adminOrders.list.colFulfillment': 'Wysyłka',
  'adminOrders.list.colWhen': 'Data',
  'adminOrders.list.emptyFiltered': 'Żadne zamówienie nie pasuje do tych filtrów.',
  'adminOrders.list.empty': 'Brak zamówień.',

  // Order detail (admin/orders/[id].astro).
  'adminOrders.detail.title': 'Zamówienie nr {ref}',
  'adminOrders.detail.back': 'Wróć do zamówień',
  'adminOrders.detail.inventoryTitle': 'Wymagane uzgodnienie stanów magazynowych',
  'adminOrders.detail.inventoryHelp':
    'Płatność wpłynęła po wygaśnięciu rezerwacji towaru. Zamówienie pozostaje opłacone, ale tych ilości nie udało się automatycznie zdjąć ze stanu.',
  'adminOrders.detail.inventoryLine':
    '<strong>{name}</strong>: zamówiono {requested}, przy rozliczeniu dostępne tylko {consumed} (sprzedano ponad stan: {shortfall}).',
  'adminOrders.detail.inventoryItemFallback': 'Pozycja zamówienia',
  'adminOrders.detail.snapshotTitle': 'Nie udało się odczytać migawki koszyka',
  'adminOrders.detail.snapshotHelp':
    'Płatność i nagłówek zamówienia zostały zapisane, ale nie udało się odtworzyć pozycji. Sprawdź surową wartość, a następnie zrealizuj lub zwróć zamówienie ręcznie.',
  'adminOrders.detail.snapshotSource': 'Źródło',
  'adminOrders.detail.snapshotReference': 'Odwołanie',
  'adminOrders.detail.snapshotRaw': 'Surowa migawka',
  'adminOrders.detail.snapshotResolve': 'Oznacz jako rozwiązane',
  'adminOrders.snapshotSource.stripe': 'Płatność Stripe',
  'adminOrders.snapshotSource.pendingPayment': 'Oczekująca płatność Lightning',
  'adminOrders.detail.markReconciled': 'Oznacz jako uzgodnione',
  'adminOrders.detail.status': 'Status',
  'adminOrders.detail.placed': 'Złożono',
  'adminOrders.detail.email': 'E-mail',
  'adminOrders.detail.shipping': 'Dostawa',
  'adminOrders.detail.discount': 'Rabat',
  'adminOrders.detail.tax': 'Podatek',
  'adminOrders.detail.total': 'Razem',
  'adminOrders.detail.shipTo': 'Adres dostawy',
  'adminOrders.detail.paymentMethod': 'Metoda płatności',
  'adminOrders.detail.paymentReference': 'Identyfikator płatności',
  'adminOrders.detail.methodStripe': 'Karta (Stripe)',
  'adminOrders.detail.methodOpennode': 'Bitcoin (OpenNode)',
  'adminOrders.detail.methodDemo': 'Demo (bez opłaty)',
  'adminOrders.detail.fulfillment': 'Wysyłka',
  'adminOrders.detail.labelUnreconciledTitle': 'Zakupiona etykieta nie jest uwzględniona w tym zamówieniu',
  'adminOrders.detail.labelTracking': 'numer przesyłki <span class="tabular-nums">{tracking}</span>',
  'adminOrders.detail.labelTransaction':
    'transakcja Shippo <code class="text-xs">{transaction}</code>',
  'adminOrders.detail.labelUnreconciledHelp':
    'Zamówienie zmieniło stan (zwrot środków lub wysyłka w inny sposób) w trakcie zakupu tej etykiety, więc jej numer przesyłki nie został zapisany. Opłata jest prawdziwa – anuluj etykietę w Shippo, jeśli nie zostanie użyta.',
  'adminOrders.detail.labelPdf': 'Etykieta PDF',
  'adminOrders.detail.labelUncertain':
    'Zakup etykiety dla tego zamówienia nie zakończył się poprawnie – opłata <strong>mogła</strong> zostać pobrana (numer zamówienia w Shippo: <code class="text-xs">{ref}</code>).',
  'adminOrders.detail.labelUncertainWithError':
    'Zakup etykiety dla tego zamówienia nie zakończył się poprawnie ({error}) – opłata <strong>mogła</strong> zostać pobrana (numer zamówienia w Shippo: <code class="text-xs">{ref}</code>).',
  'adminOrders.detail.reconcile': 'Uzgodnij z Shippo',
  'adminOrders.detail.forceSummary': 'Żądanie nie dotarło do Shippo? (ryzykowne obejście)',
  'adminOrders.detail.forceHelp':
    'Wymuszone odrzucenie znosi gwarancję pojedynczego zakupu dla tego zamówienia: jeśli utracone żądanie jednak dotarło do Shippo i zakończy się później, etykieta będzie widoczna tylko w panelu Shippo i nie zostanie tu zapisana. W razie wątpliwości najpierw wykonaj uzgodnienie.',
  'adminOrders.detail.forceDiscard': 'Akceptuję ryzyko – wymuś odrzucenie',
  'adminOrders.detail.shippingLabelPdf': 'Etykieta wysyłkowa (PDF)',
  'adminOrders.detail.markUnfulfilled': 'Oznacz jako niewysłane',
  'adminOrders.detail.buyLabelTitle': 'Kup etykietę wysyłkową',
  'adminOrders.detail.labelInFlight':
    'Trwa zakup etykiety dla tego zamówienia. Odśwież stronę za chwilę – jeśli zakup nie zakończy się w ciągu kilku minut, można go tutaj uzgodnić.',
  'adminOrders.detail.labelUncertainReconcile':
    'Zakup etykiety dla tego zamówienia nie zakończył się poprawnie – opłata <strong>mogła</strong> zostać pobrana. Uzgodnienie wysyła zapytanie bezpośrednio do Shippo: znaleziona etykieta zostanie tu zapisana, a zamówienie oznaczone jako wysłane; potwierdzony brak zakupu ponownie umożliwi pobranie stawek.',
  'adminOrders.detail.labelUncertainReconcileWithError':
    'Zakup etykiety dla tego zamówienia nie zakończył się poprawnie ({error}) – opłata <strong>mogła</strong> zostać pobrana. Uzgodnienie wysyła zapytanie bezpośrednio do Shippo: znaleziona etykieta zostanie tu zapisana, a zamówienie oznaczone jako wysłane; potwierdzony brak zakupu ponownie umożliwi pobranie stawek.',
  'adminOrders.detail.labelPurchased': 'Zakupiono etykietę ({provider} {service}).',
  'adminOrders.detail.estimatedDays': '~{days} d.',
  'adminOrders.detail.buyLabel': 'Kup etykietę',
  'adminOrders.detail.startOver': 'Zacznij od nowa',
  'adminOrders.detail.buyHelp':
    'Zakup obciąża konto Shippo, zapisuje numer przesyłki i oznacza zamówienie jako wysłane.',
  'adminOrders.detail.buyHelpEmail': 'Klient otrzyma e-mail z numerem przesyłki.',
  'adminOrders.detail.buyHelpNoEmail':
    'Klient nie otrzyma e-maila (zamówienie demo lub brak adresu e-mail).',
  'adminOrders.detail.shipFromName': 'Nadawca – nazwa',
  'adminOrders.detail.street': 'Ulica',
  'adminOrders.detail.city': 'Miasto',
  'adminOrders.detail.state': 'Województwo / region',
  'adminOrders.detail.postalCode': 'Kod pocztowy',
  'adminOrders.detail.country': 'Kraj',
  'adminOrders.detail.length': 'Długość ({unit})',
  'adminOrders.detail.width': 'Szerokość ({unit})',
  'adminOrders.detail.height': 'Wysokość ({unit})',
  'adminOrders.detail.packedWeight': 'Waga z opakowaniem ({unit})',
  'adminOrders.detail.getRates': 'Pobierz stawki',
  'adminOrders.detail.ratesHelp':
    'Adres i wymiary paczki zostaną zapamiętane dla kolejnej etykiety. Waga jest uzupełniana z zapisanej wagi przesyłki zamówienia, jeśli jest dostępna.',
  'adminOrders.detail.carrier': 'Przewoźnik',
  'adminOrders.detail.trackingNumber': 'Numer przesyłki',
  'adminOrders.detail.markFulfilled': 'Oznacz jako wysłane',
  'adminOrders.detail.labelHistory': 'Historia etykiet ({count})',
  'adminOrders.detail.outcomePurchased': 'Zakupiona',
  'adminOrders.detail.outcomeRefunded': 'Zwrócona',
  'adminOrders.detail.outcomeFailed': 'Nieudana',
  'adminOrders.detail.outcomeForceDiscarded': 'Wymuszone odrzucenie',
  'adminOrders.detail.attemptTracking': 'Numer przesyłki {tracking}',
  'adminOrders.detail.attemptTransaction': 'Transakcja <code>{transaction}</code>',
  'adminOrders.detail.customerLink': 'Link dla klienta',
  'adminOrders.detail.reissueConfirm':
    'Wysłać na adres {email} nowy link do zamówienia? Wszystkie wcześniej udostępnione linki do tego zamówienia natychmiast przestaną działać.',
  'adminOrders.detail.reissue': 'Wyślij nowy link do zamówienia',
  'adminOrders.detail.reissueHelp':
    'Użyj tej opcji, jeśli klient zgłasza przekazany dalej lub ujawniony link. Stare linki przestają działać w chwili wydania nowego.',
  'adminOrders.detail.items': 'Pozycje',
  'adminOrders.detail.colProduct': 'Produkt',
  'adminOrders.detail.colUnitPrice': 'Cena jedn.',
  'adminOrders.detail.colQty': 'Ilość',
  'adminOrders.detail.colLineTotal': 'Wartość',
  'adminOrders.detail.noItems': 'Brak zapisanych pozycji dla tego zamówienia.',
  'adminOrders.detail.totalMismatch':
    'Uwaga: suma pozycji ({amount}) różni się od wartości zamówienia – sprawdź dane u operatora płatności.',

  // Refunds panel (features/refunds/RefundPanel.astro).
  'adminOrders.refunds.title': 'Zwroty środków',
  'adminOrders.refunds.stateFull': 'Zwrócone',
  'adminOrders.refunds.statePartial': 'Częściowo zwrócone',
  'adminOrders.refunds.needsReview': 'Wymaga sprawdzenia.',
  'adminOrders.refunds.reviewCurrencyMismatch':
    'Zwrot środków wpłynął w innej walucie niż ta, w której opłacono zamówienie. Sumy pozostały bez zmian.',
  'adminOrders.refunds.reviewExceedsTotal':
    'Suma zwrotów u operatora płatności wraz z kwotą zapisaną tutaj przekracza wartość zamówienia.',
  'adminOrders.refunds.markReviewed': 'Oznacz jako sprawdzone',
  'adminOrders.refunds.orderTotal': 'Wartość zamówienia',
  'adminOrders.refunds.throughProvider': 'Przez operatora płatności',
  'adminOrders.refunds.recordedByHand': 'Zapisane ręcznie',
  'adminOrders.refunds.totalRefunded': 'Łącznie zwrócono',
  'adminOrders.refunds.refundableLeft': 'Pozostało do zwrotu',
  'adminOrders.refunds.net': 'Po zwrotach',
  'adminOrders.refunds.kindProviderApi': 'Zwrot przez operatora płatności',
  'adminOrders.refunds.kindProviderSync': 'Zsynchronizowany od operatora płatności',
  'adminOrders.refunds.kindManualExternal': 'Zapisany ręcznie',
  'adminOrders.refunds.kindManualReversal': 'Korekta',
  'adminOrders.refunds.kindDemo': 'Korekta demo',
  'adminOrders.refunds.kindLegacy': 'Zapisany przed wprowadzeniem historii zwrotów',
  'adminOrders.refunds.voided': 'Unieważniony',
  'adminOrders.refunds.voidConfirm':
    'Unieważnić ten zapisany zwrot? Poprawia to tylko zapisy w minshop i nie przesyła żadnych pieniędzy.',
  'adminOrders.refunds.void': 'Unieważnij',
  'adminOrders.refunds.refundConfirm':
    'Zwrócić {amount} przez operatora płatności? Pieniądze zostaną odesłane klientowi.',
  'adminOrders.refunds.refundButton': 'Zwróć {amount} przez operatora',
  'adminOrders.refunds.refundHelp':
    'Odsyła pieniądze. Aby zwrócić część kwoty, użyj panelu operatora płatności – zwrot zsynchronizuje się tutaj automatycznie.',
  'adminOrders.refunds.recordDemoTitle': 'Oznacz zamówienie demo jako zwrócone',
  'adminOrders.refunds.recordTitle': 'Zarejestruj wykonany już zwrot',
  'adminOrders.refunds.amountLabel': 'Kwota zwrotu',
  'adminOrders.refunds.notePlaceholder': 'Jak został wykonany (notatka wewnętrzna)',
  'adminOrders.refunds.noteLabel': 'Notatka wewnętrzna',
  'adminOrders.refunds.markRefunded': 'Oznacz jako zwrócone',
  'adminOrders.refunds.recordRefund': 'Zarejestruj zwrot',
  'adminOrders.refunds.recordDemoHelp':
    'Aktualizuje tylko zamówienie demo i statystyki sklepu. Żadne pieniądze nie zostały pobrane ani zwrócone.',
  'adminOrders.refunds.recordHelp':
    'Aktualizuje tylko zapisy w minshop i nie przesyła pieniędzy. Najpierw wyślij zwrot ze swojego portfela lub przez operatora płatności.',
  'adminOrders.refunds.syncTitle': 'Zsynchronizuj zwrot od operatora płatności',
  'adminOrders.refunds.syncAmountLabel': 'Łączna kwota zwrócona u operatora',
  'adminOrders.refunds.providerRefundIdPlaceholder': 'ID zwrotu u operatora (opcjonalnie)',
  'adminOrders.refunds.providerRefundIdLabel': 'ID zwrotu u operatora',
  'adminOrders.refunds.syncTotal': 'Zsynchronizuj sumę',
  'adminOrders.refunds.syncHelp':
    'Używaj tylko wtedy, gdy zwrot wykonany u operatora płatności nigdy się tu nie pojawił. Wpisz<strong> łączną kwotę zwróconą dotąd</strong>, a nie tylko ostatnią kwotę.',

  // Order actions (api/admin/orders/[id].ts) — flash messages on the order page.
  'adminOrders.api.invalidInventoryException': 'Nieprawidłowa rozbieżność magazynowa.',
  'adminOrders.api.inventoryReconciled': 'Rozbieżność magazynowa oznaczona jako uzgodniona.',
  'adminOrders.api.inventoryAlreadyResolved':
    'Ta rozbieżność magazynowa została już rozwiązana lub nie dotyczy tego zamówienia.',
  'adminOrders.api.snapshotIssueResolved': 'Problem migawki oznaczony jako rozwiązany.',
  'adminOrders.api.snapshotIssueAlreadyResolved':
    'Ten problem migawki jest już rozwiązany lub nie należy do tego zamówienia.',
  'adminOrders.api.reissueNoEmail':
    'To zamówienie nie ma adresu e-mail klienta, więc nie można wysłać nowego linku. Nic nie zostało zmienione.',
  'adminOrders.api.reissueDemo':
    'Zamówienia demo nigdy nie wysyłają e-maili do klientów, więc nie można wydać dla nich nowego linku.',
  'adminOrders.api.reissueLegacy':
    'To zamówienie pochodzi sprzed wprowadzenia odwoływalnych linków dla gości i nie można wydać dla niego nowego linku.',
  'adminOrders.api.reissueEmailOff':
    'E-mail nie jest skonfigurowany, więc nie można wysłać nowego linku. Nic nie zostało zmienione.',
  'adminOrders.api.reissueUnsettled': 'Nowy link można wydać tylko dla rozliczonych zamówień z linkiem dla gościa.',
  'adminOrders.api.reissued':
    'Stare linki do zamówienia już nie działają. Nowy link jest wysyłany do klienta.',
  'adminOrders.api.refundManualExists':
    'To zamówienie ma już ręcznie zapisany zwrot środków. Pozostałą kwotę zwróć w panelu operatora płatności – zwrot zsynchronizuje się tutaj automatycznie.',
  'adminOrders.api.refundAlreadyFull': 'Za to zamówienie zwrócono już całą kwotę.',
  'adminOrders.api.refundUnsupported':
    'Ta metoda płatności nie obsługuje zwrotów – zwróć pieniądze samodzielnie, a następnie użyj opcji „Zarejestruj zwrot”.',
  'adminOrders.api.refundFailed': 'Zwrot środków nie powiódł się: {error}',
  'adminOrders.api.orderNotFound': 'Nie znaleziono zamówienia.',
  'adminOrders.api.refundAmountRequired': 'Podaj kwotę zwrotu większą od zera.',
  'adminOrders.api.refundDuplicate': 'Ten zwrot jest już zapisany – nic nie zostało zmienione.',
  'adminOrders.api.refundOverBalance':
    'To więcej niż pozostała kwota do zwrotu ({amount}).',
  'adminOrders.api.refundNotAllowed': 'Dla tego zamówienia nie można wykonać zwrotu środków.',
  'adminOrders.api.syncAmountRequired': 'Podaj łączną kwotę zwróconą dotąd.',
  'adminOrders.api.syncOverTotal': 'To więcej niż wartość zamówienia.',
  'adminOrders.api.syncNotAllowed': 'Tego zamówienia nie można uzgodnić.',
  'adminOrders.api.syncDuplicate': 'Ta suma jest już zapisana – nic nie zostało zmienione.',
  'adminOrders.api.syncConflict':
    'Zapisano, ale suma u operatora płatności wraz ze zwrotami zapisanymi tutaj przekracza teraz wartość zamówienia. Sprawdź zwroty w tym zamówieniu.',
  'adminOrders.api.invalidRefund': 'Nieprawidłowy zwrot.',
  'adminOrders.api.voidDuplicate': 'Ten wpis został już unieważniony.',
  'adminOrders.api.voidNotAllowed': 'Unieważnić można tylko ręcznie zapisane zwroty.',
  'adminOrders.api.labelDiscarded': 'Odrzucono próbę zakupu etykiety. Możesz ponownie pobrać stawki.',
  'adminOrders.api.labelNothingToDiscard':
    'Brak próby zakupu etykiety do odrzucenia – wysłany zakup trzeba zamiast tego uzgodnić z Shippo.',
  'adminOrders.api.labelForceDiscarded':
    'Wymuszono odrzucenie próby. Jeśli pierwotne żądanie jednak dotarło do Shippo, etykieta pojawi się tylko w panelu Shippo.',
  'adminOrders.api.labelNothingToForceDiscard': 'Brak wysłanej próby zakupu, którą można odrzucić.',
  'adminOrders.api.reconcileFailed': 'Nie udało się uzgodnić z Shippo: {error}',
  'adminOrders.api.reconcilePending':
    'Shippo nie ma jeszcze ostatecznej odpowiedzi – zakup może być wciąż przetwarzany lub jeszcze niewidoczny. Spróbuj ponownie za chwilę; nic nie zostało zmienione.',
  'adminOrders.api.reconcileRaced':
    'Próba zmieniła stan w trakcie uzgadniania – odśwież stronę i sprawdź ponownie.',
  'adminOrders.api.reconcileRefunded':
    'Według Shippo etykieta została zakupiona, a następnie zwrócona (transakcja {transaction}). Zapisano – możesz ponownie pobrać stawki.',
  'adminOrders.api.reconcileNoneStored':
    'Uzgodniono z Shippo: próba zakończyła się stanem ERROR bez zakupu.',
  'adminOrders.api.reconcileNone':
    'Shippo jednoznacznie zgłasza, że próba nie powiodła się i nic nie kupiono. Możesz ponownie pobrać stawki.',
  'adminOrders.api.reconcileUnfulfilled':
    'Etykietę {tracking} odzyskano z Shippo i zapisano – ale zamówienia nie można oznaczyć jako wysłanego (zwrot środków lub już wysłane). Uzgodnij przesyłkę ręcznie.',
  'adminOrders.api.reconcileFulfilled':
    'Etykietę {tracking} odzyskano z Shippo i zapisano, a zamówienie oznaczono jako wysłane.',
  'adminOrders.api.noShippingAddress': 'To zamówienie nie ma adresu dostawy.',
  'adminOrders.api.addressUnreadable': 'Nie udało się odczytać adresu dostawy tego zamówienia.',
  'adminOrders.api.addressIncomplete':
    'Adres dostawy tego zamówienia jest niekompletny – etykieta wymaga nazwy, ulicy, miasta, kodu pocztowego i kraju.',
  'adminOrders.api.shipFromIncomplete':
    'Uzupełnij pełny adres nadania (dwuliterowy kod kraju).',
  'adminOrders.api.parcelInvalid': 'Sprawdź pola paczki.',
  'adminOrders.api.quoteRefused':
    'Dla tego zamówienia nie można teraz pobrać stawek – etykieta została już zakupiona lub zamówienie nie spełnia już warunków.',
  'adminOrders.api.pickRate': 'Najpierw wybierz stawkę.',
  'adminOrders.api.noOpenQuote':
    'Brak otwartej wyceny do zakupu – najpierw pobierz stawki (albo zakup już trwa).',
  'adminOrders.api.rateGoneStored': 'Wybrana stawka nie jest już oferowana.',
  'adminOrders.api.rateGone': 'Ta stawka nie jest już oferowana. Pobierz stawki ponownie.',
  'adminOrders.api.purchaseUncertain':
    'Odpowiedź Shippo zaginęła w trakcie zakupu ({error}) – etykieta MOGŁA zostać kupiona. Użyj opcji „Uzgodnij z Shippo” w tym zamówieniu, aby to rozstrzygnąć.',
  'adminOrders.api.purchaseSuperseded':
    'Etykieta ({tracking}) została kupiona przez próbę, która była już odrzucona – nie jest tutaj zapisana. Uzgodnij ją w panelu Shippo (zamówienie {order}).',
  'adminOrders.api.purchaseUnfulfilled':
    'Etykieta {tracking} została kupiona i zapisana, ale nie udało się oznaczyć zamówienia jako wysłanego – w międzyczasie zmieniło ono stan (zwrot środków?). Nie wysłano e-maila do klienta. Uzgodnij ręcznie.',
  'adminOrders.api.purchasedEmailQueued':
    'Zakupiono etykietę ({provider} {service}). Zapisano numer przesyłki {tracking}. E-mail z numerem przesyłki czeka w kolejce do wysłania do klienta.',
  'adminOrders.api.purchasedNoEmail':
    'Zakupiono etykietę ({provider} {service}). Zapisano numer przesyłki {tracking}. Klient nie otrzyma e-maila (zamówienie demo, brak adresu lub nieskonfigurowany e-mail).',
  'adminOrders.api.fulfillBlocked':
    'Dla tego zamówienia trwa zakup etykiety lub czeka on na uzgodnienie – najpierw go dokończ albo odrzuć.',

  // Unmatched refund events (api/admin/refunds.ts) — flash messages on the list.
  'adminOrders.refundEvents.missingEvent': 'Brak zdarzenia.',
  'adminOrders.refundEvents.notWaiting': 'To zdarzenie nie czeka już na uzgodnienie.',
  'adminOrders.refundEvents.stillUnmatched':
    'Nadal żadne zamówienie nie odpowiada tej płatności. Zdarzenie pozostaje w kolejce – możesz ponowić próbę, gdy identyfikator płatności zamówienia zostanie uzupełniony.',
  'adminOrders.refundEvents.cannotDismiss':
    'Ten zwrot nie został jeszcze przypisany do zamówienia, więc nie można go odrzucić – ukryłoby to pieniądze, które faktycznie zostały przelane. Użyj opcji Ponów, gdy identyfikator płatności zamówienia będzie już dostępny.',

  // Shippo label errors (features/shipping/labels.ts).
  'adminOrders.labels.parcelDimensions':
    'Podaj długość, szerokość i wysokość paczki jako liczby dodatnie.',
  'adminOrders.labels.parcelWeight': 'Podaj wagę zapakowanej paczki jako liczbę dodatnią.',
  'adminOrders.labels.unreachable': 'Shippo jest obecnie nieosiągalne.',
  'adminOrders.labels.tokenRejected': 'Shippo odrzuciło token API.',
  'adminOrders.labels.unreadableBody': 'Shippo odpowiedziało statusem {status} z nieczytelną treścią.',
  'adminOrders.labels.httpStatus': 'Shippo odpowiedziało statusem {status}.',
  'adminOrders.labels.noRates': 'Żaden przewoźnik nie zaoferował stawki dla tej paczki i adresu.',
  'adminOrders.labels.ratesExpired': 'Ta lista stawek wygasła. Pobierz stawki ponownie.',
  'adminOrders.labels.purchaseFailed': 'Shippo nie mogło kupić tej etykiety.',
  'adminOrders.labels.unexpectedShape':
    'Shippo odpowiedziało w nieoczekiwanym formacie; wynik uzgodnienia jest nierozstrzygnięty.',
  'adminOrders.labels.incompletePurchased':
    'Shippo zgłasza zakupioną etykietę, ale jej rekord jest niekompletny; uzgodnij ją w panelu Shippo.',
  'adminOrders.labels.conflictingStates':
    'Shippo zwróciło sprzeczne stany transakcji; wynik uzgodnienia jest nierozstrzygnięty.',
  'adminOrders.labels.incompleteRefunded':
    'Shippo zgłasza zwróconą etykietę, ale jej rekord jest niekompletny; uzgodnij ją w panelu Shippo.',
  'adminOrders.labels.unknownStatus':
    'Shippo zgłosiło status transakcji, którego ta wersja nie rozpoznaje; uzgodnij ją w panelu Shippo.',

  // CSV export column headers (admin/orders/export.csv.ts). Values stay codes.
  'adminOrders.export.order': 'Zamówienie',
  'adminOrders.export.date': 'Data',
  'adminOrders.export.email': 'E-mail',
  'adminOrders.export.status': 'Status',
  'adminOrders.export.fulfillment': 'Wysyłka',
  'adminOrders.export.subtotal': 'Wartość produktów',
  'adminOrders.export.shipping': 'Dostawa',
  'adminOrders.export.discount': 'Rabat',
  'adminOrders.export.tax': 'Podatek',
  'adminOrders.export.total': 'Razem',
  'adminOrders.export.currency': 'Waluta',
  'adminOrders.export.providerRefunded': 'Zwrócono przez operatora',
  'adminOrders.export.externallyRefunded': 'Zwrócono poza systemem',
  'adminOrders.export.totalRefunded': 'Łącznie zwrócono',
  'adminOrders.export.net': 'Po zwrotach',
  'adminOrders.export.refundState': 'Status zwrotu',
  'adminOrders.export.refundReview': 'Weryfikacja zwrotu',
  'adminOrders.export.carrier': 'Przewoźnik',
  'adminOrders.export.tracking': 'Numer przesyłki',

  // Customers (admin/customers/*).
  'adminOrders.customers.title': 'Klienci',
  'adminOrders.customers.colEmail': 'E-mail',
  'adminOrders.customers.colOrders': 'Zamówienia',
  'adminOrders.customers.colLifetime': 'Łączna wartość',
  'adminOrders.customers.colLastOrder': 'Ostatnie zamówienie',
  'adminOrders.customers.empty': 'Brak klientów.',
  'adminOrders.customers.back': 'Wróć do klientów',
  'adminOrders.customers.summary': {
    one: '{count} zamówienie · łącznie {lifetime}',
    few: '{count} zamówienia · łącznie {lifetime}',
    many: '{count} zamówień · łącznie {lifetime}',
    other: '{count} zamówienia · łącznie {lifetime}',
  },
  'adminOrders.customers.colOrder': 'Zamówienie',
  'adminOrders.customers.colTotal': 'Razem',
  'adminOrders.customers.colStatus': 'Status',
  'adminOrders.customers.colWhen': 'Data',
  "adminOrders.fulfillment.collected": "Odebrane",
  "adminOrders.fulfillment.readyForCollection": "Gotowe do odbioru",
  "adminOrders.fulfillment.dispatched": "Wysłane",
  "adminOrders.fulfillment.awaitingDispatch": "Oczekuje na wysyłkę",
  "adminOrders.fulfillment.markCollected": "Oznacz jako odebrane",
  "adminOrders.fulfillment.markDispatched": "Oznacz jako wysłane",
  "adminOrders.fulfillment.markNotCollected": "Oznacz jako nieodebrane",
  "adminOrders.fulfillment.markNotDispatched": "Oznacz jako niewysłane",
  "adminOrders.delivery.collection": "Odbiór",
  "adminOrders.delivery.postage": "Wysyłka",
  "adminOrders.delivery.delivery": "Dostawa",
  "adminOrders.filter.methodSumup": "Karta (SumUp)",
  "adminOrders.detail.methodPaypal": "PayPal",
  "adminOrders.detail.methodSumup": "Karta (SumUp)",
  "adminOrders.detail.labelInternationalCustoms": "To zamówienie jest wysyłane do {to} z {from} — etykiety międzynarodowe wymagają kodów HS i kraju pochodzenia dla każdego produktu, zanim będzie można pobrać stawki.",
  "adminOrders.detail.customsGapsHelp": "Edytuj produkty, a następnie wróć tutaj. Możesz też kupić etykietę w panelu przewoźnika i wpisać numer śledzenia poniżej.",
  "adminOrders.api.labelProviderMissing": "Najpierw skonfiguruj dostawcę etykiet wysyłkowych w Ustawieniach.",
  "adminOrders.labels.customsIdMissing": "Shippo nie zwróciło identyfikatora deklaracji celnej.",
  "adminOrders.labels.tgeUnreachable": "Transglobal Express jest teraz nieosiągalny.",
  "adminOrders.labels.tgeUnreadable": "Transglobal Express odpowiedziało {status} z nieczytelną treścią.",
  "adminOrders.labels.tgeAnswered": "Transglobal Express odpowiedziało {status}.",
  "adminOrders.labels.tgeContact": "Transglobal Express wymaga adresu e-mail i numeru telefonu nadawcy — dodaj je w formularzu etykiety.",
  "adminOrders.labels.tgeConsignment": "Transglobal Express wymaga dodatniej wartości przesyłki do wyceny.",
  "adminOrders.labels.tgeCustoms": "Międzynarodowe wyceny Transglobal wymagają deklaracji celnej — ustaw kod HS i kraj pochodzenia dla każdego produktu.",
  "adminOrders.labels.tgeQuoteStatus": "Status wyceny Transglobal Express: {status}.",
  "adminOrders.labels.tgeQuoteId": "Transglobal Express nie zwróciło identyfikatora wyceny możliwej do rezerwacji — spróbuj ponownie lub sprawdź adresy.",
  "adminOrders.labels.tgeNoService": "Żadna usługa Transglobal Express nie zaoferowała stawki dla tej przesyłki.",
  "adminOrders.labels.tgeQuoteUnreadable": "Ta wycena Transglobal jest nieczytelna — pobierz stawki ponownie.",
  "adminOrders.labels.tgeServiceId": "Nieprawidłowy identyfikator usługi Transglobal.",
  "adminOrders.labels.tgeBookFailed": "Transglobal Express nie mogło zarezerwować tej przesyłki.",
  "adminOrders.labels.tgeIncomplete": "Transglobal Express zarezerwowało przesyłkę, ale zwróciło niekompletną etykietę — sprawdź panel TGE.",
  "adminOrders.labels.tgeReconcileUnsupported": "Transglobal Express nie ma API wyszukiwania zamówień do uzgadniania. Sprawdź panel TGE, czy istnieje rezerwacja z Twoim numerem zamówienia, a następnie wymuś odrzucenie tylko wtedy, gdy nic nie zarezerwowano.",


  "adminOrders.api.labelNothingToReconcile": "Nie ma nierozliczonej próby etykiety do uzgodnienia.",

  "adminOrders.detail.shipFromEmail": "E-mail",
  "adminOrders.detail.shipFromPhone": "Telefon",
  "adminOrders.detail.customsEori": "EORI eksportera (opcjonalnie)",
  "adminOrders.detail.customsVat": "Numer VAT (opcjonalnie)",
  "adminOrders.detail.customsHelp": "Dla etykiet międzynarodowych wiersze celne używają kodu HS, pochodzenia i opisu każdego produktu (ustawianych na stronie edycji produktu). EORI/VAT są zapamiętywane.",
  "adminOrders.detail.clickDropTitle": "Royal Mail Click & Drop",
  "adminOrders.detail.clickDropPushed": "Wysłano jako zamówienie C&D <span class=\"tabular-nums font-medium\">{id}</span>",
  "adminOrders.detail.clickDropPrint": "Wydrukuj etykietę pocztową w Click & Drop.",
  "adminOrders.detail.clickDropSyncNote": "; status wydruku/wysyłki synchronizujemy automatycznie (około co 5 minut) lub przyciskiem poniżej.",
  "adminOrders.detail.clickDropOpen": "Otwórz w Click & Drop",
  "adminOrders.detail.clickDropSync": "Synchronizuj status z Click & Drop",
  "adminOrders.detail.clickDropCreate": "Utwórz tę przesyłkę w Click & Drop, a następnie otwórz ją tam, aby kupić/wydrukować etykietę (programowe PDF-y wymagają konta OBA).",
  "adminOrders.detail.clickDropPush": "Wyślij do Click & Drop",
  "adminOrders.clickDrop.incompleteAddress": "Adres wysyłki tego zamówienia jest niekompletny — Click & Drop wymaga nazwy, ulicy, miasta i kraju.",
  "adminOrders.clickDrop.noWeight": "To zamówienie nie ma zapakowanej wagi. Ustaw wagę wysyłki przed wysłaniem do Click & Drop.",
  "adminOrders.clickDrop.unreachable": "Click & Drop jest teraz nieosiągalny.",
  "adminOrders.clickDrop.unreadable": "Click & Drop odpowiedział {status} z nieczytelną treścią.",
  "adminOrders.clickDrop.keyRejected": "Click & Drop odrzucił klucz API.",
  "adminOrders.clickDrop.answered": "Click & Drop odpowiedział {status}.",
  "adminOrders.clickDrop.noOrderId": "Click & Drop nie zwrócił identyfikatora zamówienia.",
  "adminOrders.clickDrop.notFound": "Nie znaleziono tego zamówienia Click & Drop.",
  "adminOrders.clickDrop.emptyPayload": "Click & Drop zwrócił pusty ładunek zamówienia.",
  "adminOrders.clickDrop.skippedNotPushed": "Zamówienie nie zostało wysłane do Click & Drop.",
  "adminOrders.clickDrop.skippedNotPaid": "Zamówienie nie jest opłacone.",
  "adminOrders.clickDrop.fulfillRace": "Nie udało się oznaczyć zamówienia jako zrealizowane — może trwać zakup etykiety. Spróbuj ponownie za chwilę.",
  "adminOrders.clickDrop.onlyPaid": "Do Click & Drop można wysłać tylko opłacone zamówienia dostawy.",
  "adminOrders.clickDrop.pushUncertain": "{error} — sprawdź w Click & Drop, czy nie ma duplikatu, przed ponowną próbą.",
  "adminOrders.clickDrop.pushedExisting": "Zamówienie Click & Drop {id} — otwórz {url}, aby wydrukować etykietę.",
  "adminOrders.clickDrop.pushed": "Wysłano do Click & Drop jako zamówienie {id}. Otwórz link w tym zamówieniu, aby wydrukować etykietę w panelu Royal Mail.",
  "adminOrders.clickDrop.apiKeyMissing": "Najpierw dodaj klucz API Click & Drop w Ustawieniach.",
  "adminOrders.clickDrop.syncedWithTracking": "Click & Drop pokazuje tę przesyłkę jako wysłaną. Numer śledzenia {tracking} zapisany, a zamówienie oznaczone jako zrealizowane.",
  "adminOrders.clickDrop.syncedWithoutTracking": "Click & Drop pokazuje tę przesyłkę jako wydrukowaną/wysłaną. Zamówienie oznaczone jako zrealizowane (brak numeru śledzenia w rekordzie C&D).",
  "adminOrders.clickDrop.syncPending": "Click & Drop nie wydrukował ani nie wysłał jeszcze tego zamówienia — wydrukuj etykietę, a następnie zsynchronizuj ponownie (lub poczekaj na automatyczne sprawdzenie).",
  "adminOrders.clickDrop.alreadyFulfilled": "To zamówienie jest już zrealizowane.",
  "adminOrders.clickDrop.syncUncertain": "{error} — spróbuj zsynchronizować ponownie za chwilę.",
  "adminOrders.clickDrop.alreadyPushed": "Już wysłano do Click & Drop (zamówienie {id}). Otwórz je z karty realizacji.",
  "adminOrders.customs.noShippable": "To zamówienie nie ma pozycji nadających się do wysyłki, które można zgłosić.",
  "adminOrders.customs.noLinkedProduct": "„{name}” nie ma powiązanego produktu — ustaw kod HS i pochodzenie na produkcie lub usuń pozycję.",
  "adminOrders.customs.missingProduct": "„{name}” (produkt #{id}) brakuje w katalogu.",
  "adminOrders.customs.needsHs": "„{name}” wymaga celnego kodu HS (Admin → produkt).",
  "adminOrders.customs.needsOrigin": "„{name}” wymaga kraju pochodzenia (Admin → produkt).",
  "adminOrders.customs.noLines": "Nie udało się zbudować żadnych wierszy celnych dla tego zamówienia.",
  "adminOrders.api.customsIncomplete": "Etykiety międzynarodowe wymagają danych celnych dla każdego produktu: {missing}",

  "adminOrders.refunds.reasonFull": "Pełny zwrot z minshop",
  "adminOrders.refunds.reasonSynced": "Zsynchronizowane ręcznie z panelu dostawcy",
  "adminOrders.refunds.reasonProviderEvent": "Zsynchronizowane ze zdarzenia zwrotu dostawcy",

  "adminOrders.filter.methodChip": "CHIP (FPX / DuitNow)",
  "adminOrders.detail.methodChip": "CHIP (FPX / DuitNow)",
  "adminOrders.filter.methodPaystack": "Paystack",
  "adminOrders.detail.methodPaystack": "Paystack",
} satisfies Catalog;
