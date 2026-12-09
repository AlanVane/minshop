# Review risk map: 282 commits

Date: 2026-12-09
Base: `d8c7b7a`, plus the staged multi-package fulfillment changes.
Purpose: decide what to review. This is not a claim that every commit has been reviewed.

## Method

- Read the full history with `git log --reverse --name-only` over 282 commits.
- Triage each commit by the paths it touches: high (money, auth, migrations, deployment, secrets), medium (orders, shipping, catalog, admin UI), low (docs, tests, themes, i18n, styles).
- Collapse the high-area commits into review clusters. 153 commits touch at least one high-risk path, but they are 8 review units, not 153.

## Summary

| Bucket         | Commits | Action                           |
| -------------- | ------: | -------------------------------- |
| High-risk path |     153 | 8 clusters, deep review          |
| Medium only    |      72 | automated gates plus spot checks |
| Low only       |      57 | skip deep review                 |

The high count is inflated by the initial commit and by commits that touch `wrangler.jsonc` or an admin page while mostly changing copy. Use the clusters below.

## High-risk clusters

## 1. Foundation and deployment

Representative commits: `8c78d0c`, `af503a5`, `985b4bc`, `2ae5043`, `f243b8e`, `727c2bf`, `ade394e`, `8113a49`, `053b9e4`, `3a9c113`, `0260aae`.

Why: initial schema, bindings, secret guards, one-click deploy, CI, wizard.

Review focus: current HEAD only. Check deploy ordering, D1 binding resolution, secret placeholders, CI gates, and the setup wizard's bootstrap window. Do not review the initial commit line by line; later commits supersede most of it.

## 2. Refund ledger and money

Representative commits: `c10003a`, `96f595e`, `9257724`, `3bceed3`, `a1165ee`, `24fd613`, `3a9bd59`, `a76d10f`.

Why: refund components, ledger, guarded batches, Stripe webhook, admin and customer display.

Review focus: full. This is the highest money risk in the history. Check idempotency, absolute versus additive totals, over-refund review, voiding, provider sync, and the invariant that net revenue never goes negative.

## 3. Outbox, public IDs, cache purge

Representative commits: `b32231b`, `32af0dd`, `739c85c`, `62dd6d7`, `217a425`, `79f75aa`, `c1dfcc0`, `748d7db`.

Why: transactional email state machine, prefixed public IDs, signed deploy cache purge.

Review focus: full for the outbox and public-ID boundary. Check claim exclusivity, retry/skip/dead transitions, idempotency keys, and the rule that a row ID never crosses an application boundary. Cache purge can be spot-checked.

## 4. Shipping label state machine

Representative commits: `88fc286`, `43d6f11`, `436d269`, `231bb5e`, `5b98acf`, `621ffc4`, `1a90407`.

Why: Shippo purchase, claim fencing, attempt history, refunds during purchase, manual fulfillment.

Review focus: full. This is the second money-risk cluster. Check one active label per package, conditional claims, late success, uncertain outcomes, force discard, and the rule that a paid label stays visible.

## 5. Shipping adapters and fulfillment

Representative commits: `e912f9b`, `236e546`, `07f1435`, `9cd50c2`, `7141e57`, `89fb06a`, `65dc20a`, `941b352`, `0dadec0`, `45adf4d`.

Why: TGE, customs and international labels, Royal Mail Click & Drop, SumUp, pickup labels, member access.

Review focus: full for label adapters and customs. Check provider-specific payloads, missing customs fields, C&D push/sync, and pickup's order-level path. Member access can be spot-checked.

## 6. Payments expansion and webhook hardening

Representative commits: `08633cd`, `08cf7e3`, `9736361`, `276c320`, `8871c00`, `84743e6`, `0bfcf4f`, `d8c7b7a`, `657032c`.

Why: PayPal, CHIP, Paystack, webhook body cap, originless callbacks, OpenNode release paths.

Review focus: full per adapter. Check signature verification, origin rules, idempotency, abandoned checkout sweeps, failed/underpaid/expired charges, and refund guards.

## 7. Auth and customer identity

Representative commits: `2ae5043`, `8113a49`, `600ee2e`, `eafa31d`, `fd4a3e5`, `660641b`, `8159856`, `0dadec0`, `62e4257`.

Why: admin password and recovery codes, customer magic links, customer sessions, member access expiry.

Review focus: full. Check single-use tokens, generation fencing, cookie scope, rate limits, fail-closed admin gate, and the recovery window.

## 8. Multi-package fulfillment (staged, not committed)

The staged diff was reviewed in this session. P0 and P1 were fixed, P2 cancel/re-pack was added, and `npm run verify` is green. No second deep review before commit; use the test evidence and the fixed findings.

## Medium-only areas

These 72 commits touch no high-risk path but still deserve automated gates and a spot check.

| Area                 | Commits | Action                                           |
| -------------------- | ------: | ------------------------------------------------ |
| Dependencies         |      23 | `npm audit`, lockfile diff, no model deep review |
| Admin UI             |      22 | auth gate, destructive actions, money formatting |
| Storefront pages     |      23 | baselines, cache headers, checkout/cart          |
| Catalog and products |      21 | media deletion guards, partial updates, stock    |
| Shipping and orders  |       5 | review only when they touch label or stock paths |

## Low-only ranges

57 commits touch only docs, tests, themes, i18n, or styles. Skip deep review. Examples: `43b3854..1cac38b` (CONTRIBUTING/SECURITY), `7c11fc6..182fcce` (theme sets), `4accf70..48d8b08` (review docs).

Tests inside a high-risk cluster are not low-only: review their assertions with the cluster, because a green test can hide a broken invariant.

## Recommended order

1. Current HEAD high-risk audit: payments, auth, migrations, refunds, label state machine. Use a strong model, not the implementing model.
2. Refund ledger and label state machine diffs.
3. Auth and customer identity.
4. Deployment and cron.
5. Medium spot checks.
6. Skip low-only ranges.

## What not to do

- Do not review the initial commit line by line. Audit the current code instead.
- Do not spend model time on docs, tests, themes, or dependency bumps beyond automated gates.
- Do not treat a green `npm run verify` as proof for money and concurrency paths. The multi-package review found a P0 that passed the suite.
