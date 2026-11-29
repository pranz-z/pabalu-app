# Drizzle reader validation

Compared baseline `84db743` and reader `d71e62f` on the same temporary source snapshots. Both builds used the locked dependencies. Scans used one worker, excluded dependencies, build artifacts and all `.env*` files, and did not execute application code. Counts sum the entries in each feature's reads, writes and unknowns. A shared helper can therefore contribute to multiple features.

## Recorded projects

| Project | Features before → after | Reads | Writes | Unknowns | Full feature comparison |
|---|---:|---:|---:|---:|---|
| medical-store | 102 → 102 | 0 → 34 | 0 → 22 | 1186 → 1720 | changed |
| medical-clinic-web | 38 → 38 | 0 → 0 | 0 → 0 | 2266 → 2266 | identical |
| valley-portfolio | 22 → 22 | 24 → 24 | 11 → 11 | 114 → 114 | identical |
| lfg-platform | 26 → 26 | 24 → 24 | 19 → 19 | 8 → 8 | identical |
| rental-dress | 101 → 101 | 303 → 303 | 220 → 220 | 591 → 591 | identical |
| bz-fitness-hub | 41 → 41 | 136 → 136 | 49 → 49 | 27 → 27 | identical |
| resort-booking | 66 → 66 | 0 → 0 | 0 → 0 | 11230 → 11230 | identical |

All six comparison projects were run. rental-dress (`D:\webprac\rental-webs\rental-dress`), bz-fitness-hub and resort-booking were compared later, on 2026-11-28, against the packaged 0.18.0 app engine (same commit 84db743) because the baseline build had been removed; the original seven projects were never recorded by name, so this set was chosen as the closest match. For projects marked identical, SHA-256 over the full serialized feature array matched. Local per-feature measurements are in `.work/drizzle-regression/{before,after}/`.

## Medical-store source audit

Scope is the observable database operations in local source. A provider warning points to database client construction in `src/db/client.ts:21`. It warns that database access is possible but does not identify the missing query at its use site. The application also issues SQL through the underlying libSQL driver. Those calls fall outside the Drizzle builder reader.

| Feature | Checked evidence and outcome |
|---|---|
| updateUserRoleAction | Correct. Users read and update at `src/app/(app)/users/actions.ts:45,58`. Audit insert via line 59 and `src/lib/audit.ts:47`. |
| setUserActiveAction | Correct. Users read/update, session delete and audit insert via `src/app/(app)/users/actions.ts:84,97,100,102`. |
| users page render | Correct. Reads users at `src/app/(app)/users/page.tsx:41`. |
| verifyPinAction | Correct. Reads users at `src/lib/step-up.ts:49`. Rate limit read, upsert and delete in `src/lib/rate-limit.ts:134,142,150,124`. |
| signInAction | Correct for local effects. Rate limit read, upsert and delete via `src/lib/auth/actions.ts:43,54,65`. The external auth package's internal behavior was outside the audit. |
| requestApprovalAction | Correct rate limit operations and audit insert. Missing users read at `src/lib/approvals.ts:100–101` (provider warning only) and approval_tokens insert at lines 143–144 (call-site warning). |
| requestSelfApprovalAction | Correct rate limit operations and audit insert. Missing users read and approval_tokens insert at `src/lib/approvals.ts:211–212,243–244`. Both have call-site warnings. |
| createDiscountTypeAction | Missing discount_types read and insert at `src/lib/discount-types.ts:109–110,116–117` (provider warning only). Missing audit_log insert via lines 135–136 and `src/lib/audit.ts:71` (call-site warning). |
| updateDiscountTypeAction | Missing discount_types read at `src/lib/discount-types.ts:158–159,167–168` and update at lines 174–175 (provider warning only). Missing audit_log insert via lines 195–196 and `src/lib/audit.ts:71` (call-site warning). |
| discounts page render | Missing discount_types read at `src/lib/discount-types.ts:91–93` (provider warning only). |

Five of ten audited features matched. Across the ten there were zero wrong and eleven missing feature/table/operation edges. Five missing edges had a warning at the call and six had only a provider warning. Unknowns increased overall. The reader now recognizes the database capability, including where it escapes precise tracing. This audit does not establish accuracy on the other features.

## Blind holdout

Used the eight server actions exported by [nextjs/saas-starter at 6e33e58](https://github.com/nextjs/saas-starter/blob/6e33e58b1e553a41fe22e6b941a7229a002de361/app/%28login%29/actions.ts). The expected feature/table/operation sets were recorded by reading the actions and their local helpers before the first scan. Exact means an equal set of read models and write model/operation pairs. Unknowns about unrelated calls do not affect that score.

| Action | Expected reads | Expected writes | First blind scan | After fixes |
|---|---|---|---|---|
| signIn | users, teams, teamMembers | activityLogs.create | exact | exact |
| signUp | users, invitations, teams | users.create, invitations.update, teams.create, activityLogs.create, teamMembers.create | missing teamMembers.create at line 210 (warning 209) | exact |
| signOut | users, teamMembers | activityLogs.create | exact | exact |
| updatePassword | users, teamMembers | users.update, activityLogs.create | missing users.update at line 279 (warning 277) | exact |
| deleteAccount | users, teamMembers | users.update, teamMembers.delete, activityLogs.create | exact | exact |
| updateAccount | users, teamMembers | users.update, activityLogs.create | missing users.update at line 353 (warning 352) | exact |
| removeTeamMember | users, teamMembers | teamMembers.delete, activityLogs.create | exact | exact |
| inviteTeamMember | users, teamMembers, invitations | invitations.create, activityLogs.create | exact | exact |

First scan scored 5/8 exact, zero wrong edges, three missing. Each miss had an unknown at the enclosing `Promise.all` in `app/(login)/actions.ts`. Tests reproduced query consumption and preservation of branch alternatives. Rescanning the same commit and key after those fixes scored 8/8, zero wrong, zero missing. This second run is a regression measurement.

## Fixture and browser

The workshop fixture matched the six hand-keyed actions, four models and two declared relations. The deliberate raw SQL call appeared as unknown. A Chrome smoke run opened the Database view, selected all models and verified bookings, events, people and rooms. It opened reserveSeat and verified both transaction writes in the flowchart.

## Medical-store changed features

102 features changed in their reads, writes or unknown details. Both scans returned the same feature IDs. Baseline reads and writes were empty for every feature. A row can change solely because a diagnostic reason or location changed.

| Feature ID | Final reads | Final writes | Unknowns before → after |
|---|---|---|---:|
| `src/app/(app)/adjustments/actions.ts#adjustStockAction` | settings | — | 14 → 40 |
| `src/app/(app)/adjustments/page.tsx#default@render` | settings | — | 8 → 12 |
| `src/app/(app)/alerts/actions.ts#dismissAlertAction` | — | — | 11 → 13 |
| `src/app/(app)/alerts/actions.ts#runCronNowAction` | — | — | 14 → 14 |
| `src/app/(app)/alerts/page.tsx#default@render` | — | — | 7 → 12 |
| `src/app/(app)/audit/page.tsx#default@render` | — | — | 7 → 11 |
| `src/app/(app)/controlled-register/page.tsx#default@render` | — | — | 9 → 18 |
| `src/app/(app)/counts/[id]/page.tsx#default@render` | — | — | 7 → 18 |
| `src/app/(app)/counts/actions.ts#approveCountAction` | — | — | 12 → 21 |
| `src/app/(app)/counts/actions.ts#cancelCountAction` | — | — | 11 → 13 |
| `src/app/(app)/counts/actions.ts#createCountAction` | — | — | 10 → 18 |
| `src/app/(app)/counts/actions.ts#enterCountsAction` | — | — | 10 → 12 |
| `src/app/(app)/counts/actions.ts#submitForReviewAction` | — | — | 10 → 12 |
| `src/app/(app)/counts/new/page.tsx#default@render` | — | — | 7 → 11 |
| `src/app/(app)/counts/page.tsx#default@render` | — | — | 7 → 12 |
| `src/app/(app)/customers/[id]/page.tsx#default@render` | — | — | 7 → 12 |
| `src/app/(app)/customers/actions.ts#createCustomerAction` | — | — | 10 → 12 |
| `src/app/(app)/customers/actions.ts#searchCustomersAction` | — | — | 9 → 9 |
| `src/app/(app)/customers/actions.ts#updateCustomerAction` | — | — | 10 → 12 |
| `src/app/(app)/customers/page.tsx#default@render` | — | — | 8 → 10 |
| `src/app/(app)/discounts/actions.ts#createDiscountTypeAction` | — | — | 11 → 12 |
| `src/app/(app)/discounts/actions.ts#updateDiscountTypeAction` | — | — | 11 → 12 |
| `src/app/(app)/discounts/page.tsx#default@render` | — | — | 7 → 9 |
| `src/app/(app)/inventory/movements/page.tsx#default@render` | — | — | 7 → 14 |
| `src/app/(app)/inventory/page.tsx#default@render` | — | — | 7 → 28 |
| `src/app/(app)/layout.tsx#default@layout` | — | — | 8 → 9 |
| `src/app/(app)/page.tsx#default@render` | products, batches | — | 8 → 10 |
| `src/app/(app)/pos/actions.ts#closeShiftAction` | — | — | 11 → 15 |
| `src/app/(app)/pos/actions.ts#openShiftAction` | — | — | 11 → 14 |
| `src/app/(app)/pos/actions.ts#reprintSaleAction` | — | auditLog.create | 10 → 29 |
| `src/app/(app)/pos/page.tsx#default@render` | settings | — | 8 → 16 |
| `src/app/(app)/prescriptions/[id]/page.tsx#default@render` | — | — | 7 → 8 |
| `src/app/(app)/prescriptions/actions.ts#createPrescriptionAction` | — | — | 10 → 12 |
| `src/app/(app)/prescriptions/actions.ts#updatePrescriptionAction` | — | — | 12 → 13 |
| `src/app/(app)/prescriptions/actions.ts#uploadPrescriptionImageAction` | — | — | 10 → 9 |
| `src/app/(app)/prescriptions/new/page.tsx#default@render` | — | — | 7 → 8 |
| `src/app/(app)/prescriptions/page.tsx#default@render` | — | — | 11 → 12 |
| `src/app/(app)/products/[id]/page.tsx#default@render` | products, categories, taxClasses, productUnits, productPrices, productBarcodes | — | 8 → 17 |
| `src/app/(app)/products/actions.ts#addBarcodeAction` | — | — | 10 → 12 |
| `src/app/(app)/products/actions.ts#addProductUnitAction` | — | — | 10 → 12 |
| `src/app/(app)/products/actions.ts#createCategoryAction` | — | — | 10 → 12 |
| `src/app/(app)/products/actions.ts#createProductAction` | — | — | 11 → 12 |
| `src/app/(app)/products/actions.ts#removeBarcodeAction` | — | — | 10 → 12 |
| `src/app/(app)/products/actions.ts#setDefaultUnitAction` | — | — | 10 → 12 |
| `src/app/(app)/products/actions.ts#setProductActiveAction` | — | — | 10 → 12 |
| `src/app/(app)/products/actions.ts#setProductPriceAction` | — | — | 10 → 12 |
| `src/app/(app)/products/actions.ts#updateProductAction` | — | — | 19 → 20 |
| `src/app/(app)/products/import/actions.ts#commitImportAction` | — | — | 37 → 38 |
| `src/app/(app)/products/import/actions.ts#dryRunImportAction` | — | — | 33 → 29 |
| `src/app/(app)/products/import/page.tsx#default@render` | — | — | 7 → 8 |
| `src/app/(app)/products/new/page.tsx#default@render` | categories, taxClasses | — | 7 → 8 |
| `src/app/(app)/products/page.tsx#default@render` | — | — | 10 → 17 |
| `src/app/(app)/purchasing/[id]/page.tsx#default@render` | settings | — | 8 → 21 |
| `src/app/(app)/purchasing/actions.ts#cancelPoAction` | — | — | 10 → 13 |
| `src/app/(app)/purchasing/actions.ts#createInvoiceAction` | — | — | 10 → 12 |
| `src/app/(app)/purchasing/actions.ts#createPoAction` | — | — | 13 → 16 |
| `src/app/(app)/purchasing/actions.ts#draftPoForSupplierAction` | settings | — | 18 → 31 |
| `src/app/(app)/purchasing/actions.ts#markInvoicePaidAction` | — | — | 11 → 12 |
| `src/app/(app)/purchasing/actions.ts#receivePoAction` | settings | — | 46 → 67 |
| `src/app/(app)/purchasing/actions.ts#sendPoAction` | — | — | 10 → 13 |
| `src/app/(app)/purchasing/new/page.tsx#default@render` | — | — | 7 → 9 |
| `src/app/(app)/purchasing/page.tsx#default@render` | — | — | 9 → 17 |
| `src/app/(app)/purchasing/payables/page.tsx#default@render` | — | — | 7 → 11 |
| `src/app/(app)/purchasing/reorder/page.tsx#default@render` | settings | — | 11 → 16 |
| `src/app/(app)/receiving/actions.ts#receiveStockAction` | settings | — | 33 → 47 |
| `src/app/(app)/receiving/page.tsx#default@render` | settings, suppliers | — | 8 → 11 |
| `src/app/(app)/reports/page.tsx#default@render` | settings | — | 18 → 47 |
| `src/app/(app)/sales/[id]/page.tsx#default@render` | — | — | 8 → 31 |
| `src/app/(app)/sales/page.tsx#default@render` | — | — | 8 → 20 |
| `src/app/(app)/shifts/page.tsx#default@render` | — | — | 7 → 17 |
| `src/app/(app)/suppliers/actions.ts#createSupplierAction` | — | — | 10 → 12 |
| `src/app/(app)/suppliers/actions.ts#updateSupplierAction` | — | — | 10 → 12 |
| `src/app/(app)/suppliers/page.tsx#default@render` | — | — | 7 → 10 |
| `src/app/(app)/users/actions.ts#setUserActiveAction` | users | users.update, sessions.delete, auditLog.create | 9 → 10 |
| `src/app/(app)/users/actions.ts#updateUserRoleAction` | users | users.update, auditLog.create | 9 → 10 |
| `src/app/(app)/users/page.tsx#default@render` | users | — | 8 → 10 |
| `src/app/(auth)/login/page.tsx#default@render` | — | — | 7 → 7 |
| `src/app/api/auth/[...all]/route.ts#GET` | — | — | 9 → 8 |
| `src/app/api/auth/[...all]/route.ts#POST` | — | — | 9 → 8 |
| `src/app/api/controlled-register/route.ts#GET` | — | auditLog.create | 9 → 21 |
| `src/app/api/cron/backup/route.ts#GET` | settings | auditLog.create | 10 → 16 |
| `src/app/api/cron/expiry/route.ts#GET` | — | auditLog.create | 9 → 9 |
| `src/app/api/cron/low-stock/route.ts#GET` | — | auditLog.create | 9 → 9 |
| `src/app/api/cron/report-rollup/route.ts#GET` | — | auditLog.create | 9 → 9 |
| `src/app/api/health/route.ts#GET` | — | — | 4 → 2 |
| `src/app/api/prescriptions/[id]/image/route.ts#GET` | — | — | 10 → 11 |
| `src/app/api/prescriptions/[id]/route.ts#GET` | — | — | 9 → 10 |
| `src/app/api/prescriptions/route.ts#GET` | — | — | 9 → 12 |
| `src/app/api/prescriptions/route.ts#POST` | — | — | 11 → 17 |
| `src/app/api/products/[id]/batches/route.ts#GET` | — | — | 9 → 13 |
| `src/app/api/products/[id]/route.ts#GET` | — | — | 9 → 14 |
| `src/app/api/products/import-template/route.ts#GET` | — | — | 9 → 9 |
| `src/app/api/products/search/route.ts#GET` | — | — | 9 → 16 |
| `src/app/api/reports/[report]/route.ts#GET` | settings | auditLog.create | 17 → 44 |
| `src/app/api/sales/[id]/refund/route.ts#POST` | settings | — | 17 → 42 |
| `src/app/api/sales/[id]/void/route.ts#POST` | settings | — | 14 → 38 |
| `src/app/api/sales/route.ts#POST` | settings | — | 86 → 111 |
| `src/lib/approval-actions.ts#requestApprovalAction` | rateLimits | rateLimits.upsert, rateLimits.delete, auditLog.create | 13 → 18 |
| `src/lib/approval-actions.ts#requestSelfApprovalAction` | rateLimits | rateLimits.upsert, rateLimits.delete, auditLog.create | 12 → 20 |
| `src/lib/auth/actions.ts#signInAction` | rateLimits | rateLimits.upsert, rateLimits.delete | 14 → 10 |
| `src/lib/auth/actions.ts#signOutAction` | — | — | 12 → 7 |
| `src/lib/step-up-actions.ts#verifyPinAction` | rateLimits, users | rateLimits.upsert, rateLimits.delete | 10 → 9 |

## Integration with Review mode

Rebased onto main at `da46228`. On a fresh medical-store copy, the Review-only build and integrated reader both found 102 features. Reads went from 0 to 34, writes from 0 to 22, and unknowns from 1,186 to 1,720. These counts sum per-feature entries. The pinned saas-starter regression matched the recorded read and write sets on all eight actions, with zero wrong and zero missing edges. Unknowns remained.

The combined regression exercises a known Drizzle write followed by unresolved raw SQL. Review links the SQL gap to the write on its traced path. The complete local check passed with 611 tests passed and three skipped.
