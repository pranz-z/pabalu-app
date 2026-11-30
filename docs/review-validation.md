# Review mode validation

## Current results

The compiled `pabalu review --json` command scanned frozen source copies of all seven projects. Each kept only the exact example filenames `.env.example`, `.env.sample`, `.env.template` and `.env.dist`. Real environment files, dependencies, build artifacts, symbolic links and Git metadata were excluded. No application was executed. The reader compares variable names. The follow-up audit did not inspect example values.

| Project | write-without-auth | writes-outside-transaction | write-with-unknowns | public-variable-looks-secret | unenforced-link | variable-not-listed | ci-skips-tests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| bz-fitness-hub | 1 | 0 | 1 | 0 | 4 | 4 | 1 |
| rental-dress | 7 | 0 | 11 | 0 | 0 | 5 | 0 |
| medical-clinic-web | 0 | 0 | 0 | 0 | 0 | 3 | 0 |
| valley-portfolio | 1 | 0 | 2 | 0 | 0 | 9 | 0 |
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

The two audited projects had fewer than 15 grouped rows for each check. Every row was reviewed once. Verdicts describe the usefulness of the prompt after reading the cited code and its callers. They do not estimate recall.

| Project | Check | Before | After | Audited | Short of 15 | Useful | Fine | Noise |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| rental-dress | write-without-auth | 31 | 7 | 7 | 8 | 0 | 5 | 2 |
| rental-dress | write-with-unknowns | 43 | 11 | 11 | 4 | 5 | 0 | 6 |
| valley-portfolio | write-without-auth | 2 | 2 | 2 | 13 | 0 | 1 | 1 |
| valley-portfolio | write-with-unknowns | 2 | 2 | 2 | 13 | 0 | 0 | 2 |

**Shipping decision.** Six noise rows were observed in the complete rental-dress unresolved-write pool. That exceeds five even without filling fifteen slots. The workbench collapses this check under **Low-confidence checks** and excludes it from the default badge. MCP keeps its evidence and marks each row with `confidence: "low"`. Sign-in stays in the default list.

#### rental-dress · write-without-auth

| Entry or grouped entries | Primary evidence | Verdict | Source judgment |
| --- | --- | --- | --- |
| `src/app/(storefront)/checkout/actions.ts#placeOrderAction` | `src/lib/storefront/orders.ts:324` | fine | Guest checkout deliberately matches or creates a guest customer before opening a booking. |
| `src/app/api/stripe/webhook/route.ts#POST` | `src/app/api/stripe/webhook/route.ts:49` | fine | The Stripe webhook checks its own signature before updating payments. |
| `src/app/(storefront)/actions.ts#sendInquiryAction` | `src/lib/inquiries.ts:206` | fine | Public inquiry intake creates a guest contact when no matching email exists. |
| `src/app/(storefront)/actions.ts#subscribeAction` | `src/lib/storefront/account.ts:203` | fine | The newsletter subscription intentionally accepts guests and rate-limits submissions. |
| `src/app/api/email/inbound/route.ts#POST` | `src/lib/inquiries.ts:283` | fine | Inbound email uses a provider signature or shared credential before recording replies in production. |
| `src/app/studio/login/actions.ts#signInAction` | `src/app/studio/login/actions.ts:42` | noise | Enrollment writes the second-factor secret after password comparison and an active-staff check. |
| `src/app/(storefront)/account/actions.ts#signInAction`, `src/app/(storefront)/account/magic/route.ts#GET` | `src/lib/storefront/session.ts:60` | noise | Password sign-in and the magic-link handler validate credentials before creating the session and touching customer activity. |

#### rental-dress · write-with-unknowns

| Entry or grouped entries | Primary evidence | Verdict | Source judgment |
| --- | --- | --- | --- |
| `src/app/(storefront)/checkout/confirmation/page.tsx#default@render` | `src/lib/payments.ts:65` | useful | Checkout confirmation can synchronize a payment through the opaque Stripe client. |
| `src/app/(storefront)/account/page.tsx#default@render` | `src/app/(storefront)/account/page.tsx:28` | noise | The account page joins already recorded bookings, favorites, lists, measurements and catalog reads. Its write is the session activity touch. |
| `src/app/(storefront)/shop/page.tsx#default@render` | `src/app/(storefront)/shop/page.tsx:171` | noise | Pagination constructs page numbers. The other site joins catalog and current-customer loads already visible in the diagram. |
| `src/app/(storefront)/dress/[slug]/page.tsx#default@render` | `src/app/(storefront)/dress/[slug]/page.tsx:70` | noise | The detail page joins occupancy, accessory, related-dress and optional customer reads. The listed tables are already visible. |
| `src/app/studio/(shell)/bookings/actions.ts#confirmBookingAction`, `src/app/studio/(shell)/bookings/actions.ts#extendBookingAction` | `src/lib/dates.ts:39` | noise | Both booking actions cite in-memory date arithmetic and range overlap. Those values influence availability but the cited operations cannot access a table. |
| `src/app/studio/(shell)/bookings/page.tsx#default@render` | `src/app/studio/(shell)/bookings/page.tsx:75` | noise | The booking list counts, groups and pages bookings with customer and dress reads. Those tables are already represented and the primary count adds no hidden effect. |
| `src/app/studio/(shell)/inventory/actions.ts#createDressAction` | `src/lib/inventory.ts:173` | useful | The dress create contains a nested size creation. Check the generated size rows alongside the parent insert. |
| `src/app/(storefront)/page.tsx#default@render` | `src/app/(storefront)/page.tsx:30` | noise | The storefront joins catalog, customer and published review reads. The cited join adds no hidden data effect. |
| `src/app/studio/(shell)/page.tsx#default@render` | `src/app/studio/(shell)/page.tsx:115` | useful | The dashboard directly queries inquiries at line 101. Inquiry is missing from the recorded read list. |
| `src/app/(storefront)/checkout/actions.ts#placeOrderAction` | `src/lib/storefront/orders.ts:261` | useful | Order placement executes a raw locking query and assembles booking and payment writes. Several secondary sites only append to in-memory arrays. |
| `src/app/studio/(shell)/inventory/actions.ts#updateDressAction` | `src/lib/inventory.ts:236` | useful | The conditional size replacement can delete and recreate child rows inside the parent dress update. |

#### valley-portfolio · write-without-auth

| Entry or grouped entries | Primary evidence | Verdict | Source judgment |
| --- | --- | --- | --- |
| `app/admin/actions.ts#publishSite`, `app/admin/actions.ts#saveSite` | `lib/site/neon-http.ts:25` | noise | Both actions await requireSession. Its local HMAC and timing-safe comparison fall outside the recognized session sources. |
| `app/admin/setup/actions.ts#setUp` | `lib/site/neon-http.ts:25` | fine | First-owner setup checks owner existence before creating the initial account. |

#### valley-portfolio · write-with-unknowns

| Entry or grouped entries | Primary evidence | Verdict | Source judgment |
| --- | --- | --- | --- |
| `app/admin/actions.ts#publishSite`, `app/admin/actions.ts#saveSite` | `lib/site/schema.ts:196` | noise | Both actions validate a schema with Object.entries before writing. The secondary readVersion method belongs to a separate adapter operation. |
| `app/admin/setup/actions.ts#setUp` | `lib/auth-backend.ts:82` | noise | Setup calls the backend create method. The cited owner update belongs to a different adapter method. |

#### Misses and limits

Of the 13 previously noisy rental-dress sign-in entries, 12 no longer appear and 1 still appears: `src/app/(storefront)/account/actions.ts#signInAction`. The signed-cookie rule requires a verified identity and an exit on absence. It does not classify password comparisons or custom HMAC implementations as session helpers.

The new bz-fitness-hub sign-in prompt for the community lock also misses a membership guard through a transaction callback. The narrower unresolved-write check loses the previously useful bz-fitness-hub event-editor prompt. Generic unresolved calls, unsupported render components and analysis limits stay visible in the diagram. The reference sweep can still confuse data derived from queries with a client, or include an unused adapter method. Old saved scans need a rescan for the new evidence.

#### Main parser comparison

Scanned identical sanitized source snapshots with the pre-AI revision `84db743` and main revision `8815568`. Compared SHA-256 of the complete serialized parser feature array, including order, nodes, edges and unknowns. This measures the AI-layer change separately from the new Review evidence.

| Project | Pre-AI features | Main features | SHA-256 (identical on both) |
| --- | ---: | ---: | --- |
| bz-fitness-hub | 41 | 41 | `fcc6bc1e2d9a2b8eb9fe11351195d6d218e73225a4afdecc87f0e178c01b7882` |
| lfg-platform | 26 | 26 | `b3a453d56d62a81eba35af93e585b622c75e7ccb35ae281e94d9fbb99a1ff67f` |
| medical-clinic-web | 38 | 38 | `045f5089bb1bc09f62a69c790a3c05fffafe9bac3f43399d12e9677a0e464898` |
| medical-store | 102 | 102 | `1d420288026a65f24ef267189952142b7aeb27c2846e09f5fc2c94f9ec2a67c4` |
| rental-dress | 101 | 101 | `eead593fb49dc2239a4811d49a7074762e7ace28fbab9d4628b29b008d6dd513` |
| resort-booking | 66 | 66 | `1423c02fa2da57398a8d8fbcaca7a37e322b10be3fbd9eb3a6c9064040333f0c` |
| valley-portfolio | 22 | 22 | `0818dba7094a867b753ee67028456ccb254bb2153b1e4760d6445482fe46e197` |

Supabase public Storage/Edge Function holdout · **not run**. No retained copy of that holdout was present in the review worktree. The real stdio AI-fill regression uses its own fixture and is separate from this holdout.

Final local verification: npm run check completed with 62 test files passed, 589 tests passed, 0 failed and 3 skipped (592 total). Chrome verified the low-confidence list starts collapsed, expands with the warning, and preserves the existing evidence and acceptance workflow.

## Follow-up on traced write paths and session guards

The same seven sanitized copies were scanned with the previous build and the candidate. A data-reaching unknown returns to the default list when a directed parser path connects it to a write in either order. Both must be reachable from the entry after removing reference-sweep edges labeled `may reach`. A write on a sibling branch is insufficient. The graph can still merge paths or overstate what an external call can do.

| Project | Sign-in before | Sign-in after | Unresolved writes, default | Unresolved writes, low |
| --- | ---: | ---: | ---: | ---: |
| bz-fitness-hub | 2 | 1 | 1 | 0 |
| lfg-platform | 4 | 4 | 0 | 0 |
| medical-clinic-web | 0 | 0 | 0 | 0 |
| medical-store | 0 | 0 | 0 | 0 |
| rental-dress | 7 | 7 | 3 | 8 |
| resort-booking | 0 | 0 | 0 | 0 |
| valley-portfolio | 2 | 1 | 1 | 1 |

### Complete unresolved-write census

| Project | Primary evidence | Tier | Verdict |
| --- | --- | --- | --- |
| bz-fitness-hub | `src/auth.ts:9` | default | useful |
| rental-dress | `src/app/(storefront)/account/page.tsx:28` | low | noise |
| rental-dress | `src/app/(storefront)/dress/[slug]/page.tsx:70` | low | noise |
| rental-dress | `src/app/(storefront)/page.tsx:30` | low | noise |
| rental-dress | `src/app/(storefront)/shop/page.tsx:171` | low | noise |
| rental-dress | `src/app/studio/(shell)/bookings/page.tsx:75` | low | noise |
| rental-dress | `src/app/studio/(shell)/page.tsx:115` | low | useful |
| rental-dress | `src/lib/dates.ts:39` | low | noise |
| rental-dress | `src/lib/inventory.ts:173` | default | useful |
| rental-dress | `src/lib/inventory.ts:236` | default | useful |
| rental-dress | `src/lib/payments.ts:65` | low | useful |
| rental-dress | `src/lib/storefront/orders.ts:261` | default | useful |
| valley-portfolio | `lib/auth-backend.ts:82` | low | noise |
| valley-portfolio | `lib/site/schema.ts:196` | default | noise |

On rental-dress the default tier recovered three of the five useful prompts: the nested size insert, nested size replacement and raw locking query. All six noise rows stayed low. The payment synchronization through Stripe and the missing dashboard Inquiry read also stayed low; their source evidence comes from the reference sweep. Being an outside call alone did not establish its relationship to the write.

On bz-fitness-hub the signup credentials provider reaches a user lookup. Its prompt moved to default. The event-editor prompt remains absent: the parser traces writes inside `editEvent`, but its unknown at `src/app/staff/events/actions.ts:24` concerns merged value alternatives. Sharing a line with that helper does not establish another unresolved data operation. Valley supplied a counterexample to the confidence rule: schema validation calls `Object.entries` on a traced path, and the parser treats the argument as a possible retained client. Its default prompt is noise.

Valley now recognizes the signed-cookie payload returned after the HMAC comparison and the exit on verification failure. The remaining sign-in row is first-owner setup. In bz-fitness-hub a wrapper around the membership helper redirects or rethrows. That guard precedes the transaction callback that writes the community lock. A catch that resumes normally leaves the write flagged. Signup remains. These checks recognize source structure; they do not evaluate key quality or authorization policy.

### Public Supabase holdout retry

Fetched [Supply Flow at the pinned revision](https://github.com/moteeb-asad/supply-flow/tree/c80b55a86ae2373aef0ff9592e98cdd22dc5ba57), also the public HEAD at the time of the check. The real stdio `get_gaps` returned 116 unknown entries on one page. Source inspection found no Supabase Storage or Edge Function invocation, and the repository tree had no Edge Function directory. Zero eligible unknowns, zero fills submitted. A fill and its original unknown appearing together could not be verified on this holdout.

### Blueprint PR follow-up

Re-scanned sanitized copies of Valley and bz-fitness-hub before and after the enumeration change. Default and low are grouped write-with-unknowns rows.

| Project | Default before | Default after | Low before | Low after |
|---|---:|---:|---:|---:|
| valley-portfolio | 1 | 0 | 1 | 2 |
| bz-fitness-hub | 1 | 1 | 0 | 0 |

Valley’s `lib/site/schema.ts:196` enumerates a validation schema using the built-in `Object.entries`. Enumeration can invoke an accessor or expose a stored capability. The analyzer keeps that uncertainty visible. Its presence on a write path alone now gives a low-confidence prompt. An imported implementation of `entries` can still qualify for default.

The event editor still produces zero unresolved-write prompts. Its line 24 gap describes a limit on the number of value alternatives. The analyzer already records the Event update, conditional EventRsvp updateMany, and Event create across the save action. The source does not establish an additional opaque data operation at that call. Promoting that gap would make unrelated value merges look like unresolved writes. Signup remains the sole default row.

On the public [Supabase Storage Guide upload handler](https://github.com/devpayoub/Supabase-Storage-Guide/blob/10ec541c46a71e256b46c41a5677d3682209a357/src/app/api/storage/upload/route.ts#L40), real stdio MCP `get_gaps` returned 19 entries with zero filled. Submitted one fill using `add_ai_facts`: one accepted, zero rejected. Fresh `get_gaps` returned 19 entries with one filled. The workbench showed the original Storage unknown, the AI-read upload explanation and the line 40 citation together. The other 18 entries were left unfilled. This verifies Storage only. No Edge Function fill was attempted.
