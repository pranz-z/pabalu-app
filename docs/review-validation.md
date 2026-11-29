# Review mode validation

## Current results

The compiled `pabalu review --json` command scanned frozen source copies of all seven projects. Each kept only the exact example filenames `.env.example`, `.env.sample`, `.env.template` and `.env.dist`. Real environment files, dependencies, build artifacts, symbolic links and Git metadata were excluded. No application was executed. The reader compares variable names. The follow-up audit did not inspect example values.

| Project | write-without-auth | writes-outside-transaction | write-with-unknowns | public-variable-looks-secret | unenforced-link | variable-not-listed | ci-skips-tests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| bz-fitness-hub | 1 | 0 | 2 | 0 | 4 | 4 | 1 |
| rental-dress | 31 | 0 | 43 | 0 | 0 | 5 | 0 |
| medical-clinic-web | 0 | 0 | 0 | 0 | 0 | 3 | 0 |
| valley-portfolio | 2 | 0 | 2 | 0 | 0 | 9 | 0 |
| lfg-platform | 4 | 1 | 0 | 0 | 0 | 4 | 1 |
| medical-store | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| resort-booking | 0 | 0 | 0 | 0 | 0 | 9 | 0 |

### Variable unlisted

Removing only those four example filenames from the same copies and rerunning the same CLI produced the comparison below. Retaining them makes additional code-read names visible as listed, reducing the total from 59 to **34**. This measures documentation present in the scan; it does not check the deployed environment.

| Project | Examples excluded | Examples retained | Fewer prompts |
| --- | --- | --- | --- |
| bz-fitness-hub | 6 | 4 | 2 |
| rental-dress | 23 | 5 | 18 |
| medical-clinic-web | 4 | 3 | 1 |
| valley-portfolio | 9 | 9 | 0 |
| lfg-platform | 4 | 4 | 0 |
| medical-store | 2 | 0 | 2 |
| resort-booking | 11 | 9 | 2 |
| Total | 59 | 34 | 25 |

### Rental-dress random sample

Seed: `pabalu-review-2026-11-29`. Within each check, rank the pre-grouping finding IDs by SHA-256 of UTF-8 `seed + newline + finding ID` in ascending byte order. Take the first 15 without replacement. The verdicts below are source judgments by the implementation agent. A useful prompt identifies a consequential question, fine means expected behavior worth confirming, and noise means the cited evidence gives the reviewer little to investigate.

| Check | Useful | Fine | Noise | Rows before grouping | Rows after grouping |
| --- | --- | --- | --- | --- | --- |
| write-without-auth | 0 | 2 | 13 | 51 | 31 |
| write-with-unknowns | 5 | 3 | 7 | 53 | 43 |

Both samples crossed the requested threshold. Review now groups identical primary causes within the same route area. For sign-in, a cause is the write location and model. For unknowns, it is the first unknown location and parser reason. The area is the first route segment outside route groups, with the owning App Router directory as fallback for actions. Secondary locations and their individual feature links stay accessible. The before/after numbers count report rows. The sample rates describe the original findings; a post-grouping noise rate was not measured.

| Check | Feature | Primary evidence | Verdict | Reason |
| --- | --- | --- | --- | --- |
| write-without-auth | `src/app/studio/(shell)/inventory/actions.ts#blockDatesAction` | `src/lib/auth/session.ts:73` | noise | The inventory capability gate resolves a verified staff session before the activity touch. |
| write-without-auth | `src/app/studio/(shell)/settings/actions.ts#saveHoursAction` | `src/lib/auth/session.ts:73` | noise | The settings capability gate reaches the same verified-session timestamp. |
| write-without-auth | `src/app/studio/(shell)/bookings/actions.ts#deliverBookingAction` | `src/lib/bookings.ts:292` | noise | The delivery capability is required before the booking transaction runs. |
| write-without-auth | `src/app/studio/(shell)/bookings/actions.ts#returnBookingAction` | `src/lib/auth/session.ts:73` | noise | The return capability check reaches the shared session timestamp. |
| write-without-auth | `src/app/studio/(shell)/bookings/actions.ts#shipBookingAction` | `src/lib/auth/session.ts:73` | noise | Shipping requires the shipping capability; the flagged write refreshes staff activity. |
| write-without-auth | `src/app/studio/(shell)/inquiries/actions.ts#assignInquiryAction` | `src/lib/inquiries.ts:138` | noise | The entry requires the assignment capability before updating the inquiry. |
| write-without-auth | `src/app/(storefront)/account/actions.ts#signInAction` | `src/lib/storefront/session.ts:60` | noise | Password comparison succeeds before session creation updates customer activity. |
| write-without-auth | `src/app/studio/login/actions.ts#verifyTwoFactorAction` | `src/app/studio/login/actions.ts:30` | noise | The timestamp follows completion of the two-factor sign-in flow. |
| write-without-auth | `src/app/studio/(shell)/inventory/actions.ts#removeBlockAction` | `src/lib/inventory.ts:369` | noise | The inventory capability is checked before deleting the block. |
| write-without-auth | `src/app/(storefront)/actions.ts#toggleFavoriteAction` | `src/lib/storefront/account.ts:25` | noise | The action returns before changing favorites when currentCustomer is absent. |
| write-without-auth | `src/app/studio/(shell)/schedule/actions.ts#returnFromScheduleAction` | `src/lib/auth/session.ts:73` | noise | The schedule action checks the return capability through the same session helper. |
| write-without-auth | `src/app/(storefront)/account/actions.ts#removeEventListItemAction` | `src/lib/storefront/account.ts:182` | noise | The action returns before deleting an item when the customer is absent. |
| write-without-auth | `src/app/(storefront)/checkout/actions.ts#placeOrderAction` | `src/lib/storefront/session.ts:88` | fine | Guest checkout is intentional; this particular activity write occurs only for a resolved customer. |
| write-without-auth | `src/app/studio/(shell)/bookings/actions.ts#cancelBookingAction` | `src/lib/auth/session.ts:73` | noise | Cancellation requires the cancellation capability; the cited write is the session touch. |
| write-without-auth | `src/app/api/stripe/webhook/route.ts#POST` | `src/app/api/stripe/webhook/route.ts:49` | fine | The webhook checks its signature and refuses to proceed without the configured signing secret. |
| write-with-unknowns | `src/app/studio/(shell)/customers/page.tsx#default@render` | `src/app/studio/(shell)/customers/page.tsx:40` | noise | The unknowns point to search-string normalization, icons and list rendering. |
| write-with-unknowns | `src/app/studio/(shell)/inventory/actions.ts#updateDressAction` | `src/lib/inventory.ts:236` | useful | An unresolved operation reaches the dress update in the transaction. Review the delegated changes. |
| write-with-unknowns | `src/app/(storefront)/actions.ts#sendInquiryAction` | `src/lib/rate-limit.ts:25` | useful | Inquiry acknowledgement reaches the filesystem outbox or an external mail provider. |
| write-with-unknowns | `src/app/studio/(shell)/settings/actions.ts#saveHoursAction` | `src/lib/settings.ts:128` | fine | The cited loop and prior-day lookup build the business-hours change set. |
| write-with-unknowns | `src/app/studio/(shell)/bookings/actions.ts#returnBookingAction` | `src/lib/bookings.ts:414` | useful | Returning the booking also dispatches mail. Its effects warrant reading independently. |
| write-with-unknowns | `src/app/(storefront)/page.tsx#default@render` | `src/lib/dates.ts:40` | noise | The cited date helpers, catalog maps, icons and list renders build storefront presentation. |
| write-with-unknowns | `src/app/studio/(shell)/inventory/[id]/edit/page.tsx#default@render` | `src/lib/inventory.ts:135` | noise | The cited operations format cents and draw edit-form icons. |
| write-with-unknowns | `src/app/studio/(shell)/customers/[id]/page.tsx#default@render` | `src/app/studio/(shell)/customers/[id]/page.tsx:111` | noise | Icons, initials and booking/inquiry lists account for the customer detail warnings. |
| write-with-unknowns | `src/app/studio/(shell)/inventory/actions.ts#createDressAction` | `src/lib/inventory.ts:173` | fine | The unresolved site is the create call itself; the inventory write is already visible. |
| write-with-unknowns | `src/app/(storefront)/checkout/page.tsx#default@render` | `src/lib/dates.ts:40` | noise | The warnings cover date and zone conversion, cart display and price formatting. |
| write-with-unknowns | `src/app/studio/(shell)/schedule/run-sheet/page.tsx#default@render` | `src/app/studio/(shell)/schedule/run-sheet/page.tsx:18` | useful | The run-sheet render can enter a booking transition transaction. |
| write-with-unknowns | `src/app/studio/(shell)/inventory/actions.ts#blockDatesAction` | `src/lib/inventory.ts:294` | useful | The block transaction checks booking overlap. Its unresolved branch matters for availability. |
| write-with-unknowns | `src/app/api/email/inbound/route.ts#POST` | `src/lib/rate-limit.ts:25` | noise | Each cited site manipulates in-memory rate-limit buckets. |
| write-with-unknowns | `src/app/studio/(shell)/settings/staff/page.tsx#default@render` | `src/app/studio/(shell)/settings/staff/page.tsx:47` | noise | The staff page warnings cover icons and mapping the member list. |
| write-with-unknowns | `src/app/studio/(shell)/settings/actions.ts#saveRentalRulesAction` | `src/lib/settings.ts:89` | fine | Money, percentage and property conversions build the rental rule changes. |

The secret-name positive control scans a client component. It expects findings for `NEXT_PUBLIC_WIDGET_SECRET` and `NEXT_PUBLIC_WIDGET_KEY`, and verifies that the scanned `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` produces no such finding. No real-project positive was observed in this run.

## Historical baseline before the first narrowing (all examples excluded)

| Project | write-without-auth | writes-outside-transaction | write-with-unknowns | public-variable-looks-secret | unenforced-link | variable-not-listed | ci-skips-tests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| bz-fitness-hub | 1 | 0 | 2 | 0 | 4 | 6 | 1 |
| rental-dress | 51 | 4 | 53 | 0 | 0 | 23 | 0 |
| medical-clinic-web | 0 | 0 | 0 | 0 | 0 | 4 | 0 |
| valley-portfolio | 3 | 1 | 3 | 0 | 0 | 9 | 0 |
| lfg-platform | 7 | 1 | 0 | 0 | 0 | 4 | 1 |
| medical-store | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| resort-booking | 0 | 0 | 0 | 0 | 0 | 11 | 0 |

## Original purposive source audit (all examples excluded)

Reviewed 33 individual findings across 7 projects. This is a purposive source audit by the implementation agent, not an independent human review or a population error estimate. “Useful” identifies a specific question worth checking. “Fine” means the behavior appears intentional but the question is reasonable. “Noise” adds little after reading the source. Retained counts use the same audited finding IDs after narrowing.

| Check | Initial useful / fine / noise | Retained useful / fine / noise |
| --- | --- | --- |
| write-without-auth | 1 / 3 / 4 | 1 / 3 / 2 |
| writes-outside-transaction | 1 / 0 / 4 | 1 / 0 / 0 |
| write-with-unknowns | 4 / 0 / 1 | 4 / 0 / 1 |
| public-variable-looks-secret | 0 / 0 / 0 | 0 / 0 / 0 |
| unenforced-link | 2 / 1 / 0 | 2 / 1 / 0 |
| variable-not-listed | 4 / 3 / 3 | 4 / 3 / 3 |
| ci-skips-tests | 2 / 0 / 0 | 2 / 0 / 0 |

The public-variable name check had zero occurrences across these projects. Its real-project noise rate is unmeasured. The owner chose to keep the check with positive and allow-list unit coverage. Removing every example file also removes evidence that a variable is listed. The variable audit rates the value of checking setup on the sanitized copies; it cannot establish whether an original example documented the name.

| Project | Check | Feature or symbol and audited source | Verdict | Retained | Source judgment |
| --- | --- | --- | --- | --- | --- |
| bz-fitness-hub | write-without-auth | src/app/(account)/actions.ts#signup · `src/app/(account)/actions.ts:19` | fine | yes | Account creation precedes the first sign-in by design. |
| bz-fitness-hub | write-with-unknowns | src/app/staff/events/actions.ts#saveEvent · `src/app/staff/events/actions.ts:24` | useful | yes | The event editor delegates the save after an optimistic version check. Its unresolved helper affects a real write. |
| bz-fitness-hub | write-with-unknowns | src/app/(account)/actions.ts#signup · `src/auth.ts:9` | useful | yes | Signup invokes a credentials provider with an authorization callback. Read that callback alongside the user insert. |
| bz-fitness-hub | unenforced-link | orderId · `prisma/schema.prisma:124` | fine | yes | The unique order ID can be a deliberately independent record of a settled cycle. |
| bz-fitness-hub | unenforced-link | authorId · `prisma/schema.prisma:180` | useful | yes | CommunityPost stores an author ID without a relation. Check what should survive account deletion. |
| bz-fitness-hub | unenforced-link | authorId · `prisma/schema.prisma:196` | useful | yes | CommunityReply declares its post relation but leaves its author ID loose. Check that distinction. |
| bz-fitness-hub | variable-not-listed | DATABASE_URL · `prisma/schema.prisma:8` | useful | yes | The Prisma datasource needs a connection setting. Verify onboarding instructions against the full checkout. |
| bz-fitness-hub | variable-not-listed | DEMO_SEED · `prisma/seed.ts:16` | fine | yes | The seed guard describes the required opt-in in its own error message. |
| bz-fitness-hub | variable-not-listed | STATIC_DEMO_URL · `scripts/test-cloudflare-static.mjs:10` | noise | yes | The static-demo test supplies a local file fallback. The override is optional. |
| bz-fitness-hub | ci-skips-tests | test · `package.json:11` | useful | yes | The package declares Vitest. Ask where that script runs automatically. |
| rental-dress | write-without-auth | src/app/api/stripe/webhook/route.ts#POST · `src/app/api/stripe/webhook/route.ts:49` | fine | yes | The webhook authenticates Stripe signatures and refuses to process an unconfigured request. A user session is unnecessary. |
| rental-dress | write-without-auth | src/app/studio/login/actions.ts#verifyTwoFactorAction · `src/app/studio/login/actions.ts:30` | noise | yes | The activity timestamp is updated after the two-factor flow creates the staff session. |
| rental-dress | writes-outside-transaction | src/app/studio/(shell)/bookings/page.tsx#default@render · `src/lib/auth/session.ts:73` | noise | no | Best-effort session activity and a notification audit record can commit independently on the bookings page. |
| rental-dress | writes-outside-transaction | src/app/studio/(shell)/page.tsx#default@render · `src/lib/auth/session.ts:73` | noise | no | The dashboard repeats the same activity timestamp and unrelated notification audit pair. |
| rental-dress | writes-outside-transaction | src/app/studio/(shell)/settings/actions.ts#sendTemplateTestAction · `src/lib/auth/session.ts:73` | noise | no | The shared activity timestamp need not commit with the template-test audit. |
| rental-dress | write-with-unknowns | src/app/(storefront)/account/sign-in/page.tsx#default@render · `src/app/(storefront)/account/sign-in/page.tsx:14` | noise | yes | The cited sign-in page helper merely validates a relative redirect path. |
| rental-dress | write-with-unknowns | src/app/(storefront)/checkout/confirmation/page.tsx#default@render · `src/app/(storefront)/checkout/confirmation/page.tsx:42` | useful | yes | Checkout confirmation can synchronize a payment through a dynamically imported helper. |
| medical-clinic-web | variable-not-listed | CAPTURE_BASE_URL · `demo-video/scripts/capture.ts:30` | noise | yes | The video capture script defaults to localhost. This override is outside deployment setup. |
| medical-clinic-web | variable-not-listed | PLAYWRIGHT_BASE_URL · `playwright.config.ts:3` | noise | yes | The Playwright configuration supplies a fixed local fallback for its optional base URL. |
| medical-clinic-web | variable-not-listed | NEXT_PUBLIC_SITE_URL · `src/app/robots.ts:3` | useful | yes | Robots and sitemap fall back to a loopback URL. Check production configuration. |
| lfg-platform | write-without-auth | src/app/actions/auth.ts#signInWithEmail · `src/app/actions/auth.ts:48` | noise | no | The write represents the OTP sign-in operation itself. |
| lfg-platform | write-without-auth | src/app/actions/auth.ts#signOut · `src/app/actions/auth.ts:62` | noise | no | Ending a session is represented as a virtual Auth write. |
| lfg-platform | write-without-auth | src/app/actions/posts.ts#withdrawRequest · `src/app/actions/posts.ts:170` | useful | yes | The action updates a request by ID. Inspect the access rule to confirm who may withdraw it. |
| lfg-platform | writes-outside-transaction | src/app/actions/profile.ts#updateProfile · `src/app/actions/profile.ts:137` | useful | yes | Updating a profile and deleting its contact are separate database attempts. Review partial success. |
| lfg-platform | variable-not-listed | SUPABASE_SERVICE_ROLE_KEY · `scripts/seed.mjs:26` | fine | yes | The seed tool documents its required service credential in its header. |
| lfg-platform | ci-skips-tests | test · `package.json:9` | useful | yes | Vitest is defined as a package script. Confirm the external CI arrangement. |
| valley-portfolio | write-without-auth | app/admin/actions.ts#publishSite · `lib/site/neon-http.ts:25` | noise | yes | The action calls a custom requireSession before publishing. The scanner cannot recognize that guard. |
| valley-portfolio | write-without-auth | app/admin/setup/actions.ts#setUp · `lib/site/neon-http.ts:25` | fine | yes | Setup checks whether an owner already exists before creating the initial account. |
| valley-portfolio | writes-outside-transaction | app/admin/actions.ts#publishSite · `lib/site/neon-ws.ts:22` | noise | no | The Neon WebSocket adapter explicitly begins, commits and rolls back the transaction surrounding the writes. |
| valley-portfolio | write-with-unknowns | app/admin/setup/actions.ts#setUp · `lib/auth-backend.ts:82` | useful | yes | The unresolved path includes a database backend used to update owner state. |
| resort-booking | variable-not-listed | AUTH_SECRET · `lib/auth.ts:7` | useful | yes | The session module has a demo fallback. Verify how production supplies its setting. |
| medical-store | variable-not-listed | TURSO_AUTH_TOKEN · `drizzle.config.ts:21` | fine | yes | The database setup distinguishes local files and remote deployments. The token is deployment-specific. |
| medical-store | variable-not-listed | TURSO_DATABASE_URL · `drizzle.config.ts:20` | useful | yes | The migration runner can fall back to a local database. Confirm the deployment target. |

## Changes after the audit

- Excluded Supabase's virtual Auth write from the sign-in check. A human can still review a subsequent write to an application table. A custom session guard or signed webhook remains outside recognized sign-in evidence.
- Narrowed the transaction check after the initial sample contained more than half noise. Direct SQL writes can sit inside application-managed BEGIN/COMMIT with no recorded transaction frame. Optional best-effort helper writes can be independent of the business operation. The revised check excludes PostgreSQL-marked writes and conditional non-attempt operations. Supabase attempts can still qualify when both steps share a recorded path. This deliberately trades coverage for fewer misleading prompts.
- An unread workflow makes CI coverage inconclusive. File-only evidence is explicitly labeled as a file-start link. Batch transactions with unavailable membership and path traversals exceeding the work limit carry a coverage note.
- This worktree's scanner predates the Drizzle reader. These results describe this branch's existing facts. Zero write findings cannot establish that the source has no writes.

## Product verification

The bundled workshop produced the four hand-keyed findings: three sign-in checks and a possible workshop link on WaitlistEntry. Chrome opened a finding's feature, accepted it with a note, rescanned and reloaded; the note remained in Accepted. CLI gate and JSON behavior and the real stdio MCP result are covered by integration tests.
## Guard and data-reachability audit

Preselected seed: `pabalu-review-guard-audit-2026-11-29`. Sample rental-dress and valley-portfolio without replacement, ordering grouped finding IDs by SHA-256 of UTF-8 seed, newline and ID within each check. Inspect all available rows when fewer than 15 exist.
