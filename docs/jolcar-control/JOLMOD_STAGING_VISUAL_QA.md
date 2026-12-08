# Jolmod staging visual QA

## Preview and access window — 2026-11-08

- Preview tested: `jolcar-staging-f03ks000x-otoyali.vercel.app`.
- Initial deployment tested: `dpl_7bjUyUyJFjJd1xLRaBCwfG2HhAe5` (`65d21db`).
- Fresh deployment after the responsive fix: `dpl_8ViGXTaZZGTuc1sXcEQ34u9Xkd66`
  (`c813924`).
- Staging database: `uxlenqburgxmkaadlyji`.
- A temporary staging-project-only Vercel SSO access window was used for the
  browser session; no share-link URL or token was recorded.
- The app rendered as Jolmod (not the Vercel authentication page) and showed
  the public JOLMOD-QA sale, dealer-sale, zero-km, and rent fixtures. The
  draft fixture remained absent from public results.

## Visual route and locale matrix

- Viewports exercised: 1440x900 desktop, 390x844 mobile, and 768x1024 tablet.
- Locales exercised on the home page: `ru`, `kk`, `en`, and `zh-CN`.
- Routes visually inspected: home/search/cards, QA rent detail, zero-km,
  rent results, sell entry, login (visual only; no OTP), parts, services, and
  specialty vehicles.
- The zero-km page displayed `JOLMOD-QA ZERO KM`; the rent listing detail
  displayed `JOLMOD-QA RENT`; search displayed all four public QA fixtures.

## Findings and fixes

- P1 (fixed): at the 768px breakpoint the desktop header compressed navigation
  labels into a vertical stack. The primary header now begins at `lg`, matching
  the bottom navigation breakpoint so tablet uses the coherent compact shell.
- P2 (open): catalog-origin values such as `Diğer` and `Tofaş` remain visible
  in localized make/model controls. They are catalogue data labels rather than
  an application-string fallback and require a separately scoped catalogue
  localization decision.
- P2 (fixed): the tablet compact-shell change removes the visibly collapsed
  header navigation. Mobile and tablet screenshots were captured during the
  staged browser session as QA evidence.

## Phase 5B follow-up

- Buyer Request UI state: **C**. The repository contains authenticated API
  routes and private database RPCs, but no user-facing page, component, or
  navigation entry. This is a genuine prelaunch implementation blocker, not a
  visual-QA pass.
- QA Auth: the synthetic seed creates email/password Auth users, but generates
  the password when it first creates each user and never persists it. The app's
  normal login is phone/password only. No credentials, OTP, bypass, or real
  user were used, so owner draft/edit and cross-user denial remain untested.
- Catalog: `Diğer` originates from the historic Turkey catalog's generic
  `diger` rows. Active home/search/brand display surfaces now render that slug
  as `Другое`, `Басқа`, `Other`, or `其他`; no database migration is required.
  `Tofaş` is retained as a legitimate proper-name make with dedicated models.

## Validation and safety boundary

- `npm run typecheck`: pass.
- `npm run lint`: pass with the existing `SafeImage` `<img>` advisory only.
- `npm run build`: pass.
- `git diff --check`: pass.
- No phone authentication, registration OTP, password login, or reset OTP was
  run.
- Original Vercel protection was restored after QA: SSO is enabled for
  `all_except_custom_domains`; password and trusted-IP protection remain
  disabled. A clean unauthenticated navigation to the fresh Preview redirected
  to the expected Vercel login layer.
- No production Vercel project or environment, canonical Supabase project,
  database schema, migration, or remote database data was changed.

## Focused Draft P1 follow-up — 2026-12-08

- Confirmed P1 root cause: `SellWizard` loaded the owned draft successfully,
  then rendered the new-listing profile-completion branch whenever the profile
  was incomplete. This hid the editor even though the owner RPC had already
  proven authorization.
- Minimal runtime fixes: owned edit mode bypasses that new-listing gate;
  resubmission remains blocked until publication prerequisites are met; an
  active verified seller contact satisfies the seller-phone requirement.
- Fixture convergence fixes: the idempotent QA seed restores the seller city
  and gasoline engine displacement required by the existing editor validation.
- Runtime commits: `ef719d4`, `307d518`; fixture commit: `a18bf6b`.
- Fresh Preview exercised: `jolcar-staging-29z66mw50-otoyali.vercel.app`.
  A temporary protected-deployment share link was used only for the browser
  session; its URL and secret were not recorded.
- Owner Draft verification passed: form render, RPC hydration, desktop/mobile/
  tablet layout, no-op save, and preservation of `draft` / `draft` lifecycle.
  Buyer access to the owner Draft remained denied. Normal `/sell` and invalid
  edit-ID behavior also passed.
- Remaining blocker: the synthetic `Jolmod QA Motors` account has no
  dealer-domain owner/staff membership. Both the dealer identity and unrelated
  buyer correctly receive the private CRM denial, so dealer owner/private QA
  cannot be certified without a separately scoped dealer fixture.

## Dealer CRM authorized-empty P1 fix — 2026-12-09

- The earlier membership assumption was corrected: a direct dealer owner is
  authorized by matching `public.profiles.id` to `auth.uid()` with
  `seller_type = 'dealer'`. A self-membership row is both unnecessary and
  forbidden by the membership constraint.
- The CRM analytics RPC is intentionally data-shaped and returns no rows for
  a valid dealer with zero leads. The UI had incorrectly treated that data
  result as an authorization denial.
- The CRM client now uses the existing dealer-scoped cross-channel analytics
  RPC solely as an independent authorization signal. An authorized zero-lead
  dealer receives the normal CRM shell with zero metrics and “No CRM leads
  yet”; an unrelated user still receives the access-denied state.
- No fixture data, membership, RLS policy, database function, migration, or
  production configuration was changed. The focused local security matrix
  covers direct-owner-with-data, direct-owner-with-zero-leads, staff, outsider,
  and anonymous execution paths.
- Runtime verification used fresh Preview deployment
  `jolcar-staging-87hl4jkno-otoyali.vercel.app` from commit `fcd8e59`.
  A temporary protected-deployment share link was used for the browser session;
  its URL and secret were not recorded.
- Staging acceptance passed with the real zero-lead fixture: direct owner
  authorization control, authorized-empty CRM shell, unrelated-user denial,
  anonymous private-surface separation, and public dealer-profile regression.
- Synthetic browser sessions were globally signed out and their temporary
  passwords rotated after verification. No QA credential was persisted.
