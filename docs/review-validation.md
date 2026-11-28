# Review mode validation

All seven local projects were scanned with the compiled `pabalu review --json` command. Each pair of runs used one frozen temporary copy containing source and configuration. Dependencies, build output, Git metadata, symlinks and every `.env*` file were excluded. A second walk checked each copy before scanning. No application was run. The large resort-booking project completed.

## Findings after audit

| Project | write-without-auth | writes-outside-transaction | write-with-unknowns | public-variable-looks-secret | unenforced-link | variable-not-listed | ci-skips-tests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| bz-fitness-hub | 1 | 0 | 2 | 0 | 4 | 6 | 1 |
| rental-dress | 51 | 0 | 53 | 0 | 0 | 23 | 0 |
| medical-clinic-web | 0 | 0 | 0 | 0 | 0 | 4 | 0 |
| valley-portfolio | 3 | 0 | 3 | 0 | 0 | 9 | 0 |
| lfg-platform | 4 | 1 | 0 | 0 | 0 | 4 | 1 |
| medical-store | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| resort-booking | 0 | 0 | 0 | 0 | 0 | 11 | 0 |

## Findings before narrowing

| Project | write-without-auth | writes-outside-transaction | write-with-unknowns | public-variable-looks-secret | unenforced-link | variable-not-listed | ci-skips-tests |
| --- | --- | --- | --- | --- | --- | --- | --- |
| bz-fitness-hub | 1 | 0 | 2 | 0 | 4 | 6 | 1 |
| rental-dress | 51 | 4 | 53 | 0 | 0 | 23 | 0 |
| medical-clinic-web | 0 | 0 | 0 | 0 | 0 | 4 | 0 |
| valley-portfolio | 3 | 1 | 3 | 0 | 0 | 9 | 0 |
| lfg-platform | 7 | 1 | 0 | 0 | 0 | 4 | 1 |
| medical-store | 0 | 0 | 0 | 0 | 0 | 2 | 0 |
| resort-booking | 0 | 0 | 0 | 0 | 0 | 11 | 0 |

## Source audit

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
