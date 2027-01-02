# tRPC procedure validation

This reader follows the rules of the [Express and Nest.js reader](express-nest-validation.md) and the [Fastify and Koa reader](fastify-koa-validation.md): a procedure is a feature, middleware before the resolver may stop the call so a write behind it is "sometimes" (`?`), and anything Pabalu can't read is an unknown on that procedure, never a guess.

## What is read

- A tRPC instance from `initTRPC[.context<…>()][.meta<…>()].create(…)` imported from `@trpc/server`, in any file, bound by `const t = …`, imported, or destructured (`export const { router, procedure, middleware } = t`).
- `t.router({ … })` (and `createRouter`, or a name bound to it such as `createTRPCRouter`), `t.mergeRouters(a, b)` or `mergeRouters` from `@trpc/server`, routers nested as values, and plain nested objects.
- Procedures: a builder (`t.procedure`, or a name bound to one) followed by `.use`, `.input`, `.output`, `.meta`, `.concat`, then `.query`, `.mutation` or `.subscription`.
- Method and route: query is `GET`, mutation `POST`, subscription `SUBSCRIBE`. The route is the dotted path from the root router (`user.byId`). A merged router adds no segment. Routers nobody embeds are roots; a router embedded in two places gives its procedures under both paths.
- Middleware: each `.use(fn)` or `.use(t.middleware(fn))`, including middleware carried by a builder you named (`protectedProcedure = t.procedure.use(isAuthed)`), runs before the resolver, in order.
- Context: when the instance is made with `.context<typeof createContext>()`, or a type alias whose type contains `typeof createContext`, that function runs first and its result is `ctx`, so `ctx.db.user.findMany()` reads `User`. Without it, `ctx` is an open object and calls on it are unknowns.
- Context added by middleware: what `next({ ctx: { db: prisma } })` adds is part of `ctx` for the later middleware and the resolver, when the object is written out.

## What is flagged (`trpc.route`)

A procedure name that isn't a literal key, spread procedures, a merged router passed by spread, or a router Pabalu can't resolve to a `t.router({ … })` call. Every procedure under such a router gets the unknown.

## Fixtures

Both apps are small Prisma apps (`test/trpc-fixtures.ts`, `test/trpc-app.test.ts`). I wrote them and their answer keys; the reader was written by the same author, so this shows the reader does what it documents, not how real apps look.

| Fixture | Procedures | Matched key | Covers |
|---|---|---|---|
| `trpcApp` | 12 | 12 of 12 | nested routers, `mergeRouters` at the root, middleware from `.use` (one named, one inline, two levels), `.input` validators, a context function, an unreadable procedure name, an async-generator subscription, an `observable` subscription |
| `t3App` (a second layout, key fixed before the first scan) | 4 | 4 of 4 | `createTRPCRouter`, a context type alias, a timing middleware, a namespace import of a router, `ctx.db` |

For both, the key was written before the first scan. On the first scan the only mismatch was in `trpcApp`: the async-generator and `observable` subscriptions. I had guessed the read would be attributed; the walker doesn't follow an async generator or a callback handed to a package, so those two routes carry unknowns (`code.unsupported` / `call.passed-client`) and the key now says so. The reader was not changed for it. Three further tests cover a destructured instance with plain-object nesting, middleware making a write conditional, and a project that merely has the word `router`.

Update 2026-12-22: the reader has now been run on Rallly. See [real-apps-validation.md](real-apps-validation.md).

## Not validated

- No real tRPC application was scanned; none was cloned. Only the two fixtures above.
- The full suite (`npx vitest run --maxWorkers=2`) and `npm run check` are the checks run on the code.
- I did not re-run the recorded projects; the reader only runs when `@trpc/server` is a dependency or import.

## Limits

- Subscriptions that use `async function*` or `observable(…)` are unknowns: reads inside them aren't attributed.
- `.input(…)` and `.output(…)` validators are not walked (a validator that queries the database would be missed).
- Middleware that changes `ctx` through `next({ ctx })` is not applied; the resolver sees the original context.
- `createCallerFactory` / server-side callers, `appRouter.createCaller`, and `t.router` calls inside a function are not followed. A router built by a helper function is flagged.
- Adapters (Next.js handler, Express, Fastify) and the client side (`trpc.user.byId.useQuery`) are not linked to procedures.
- Only `@trpc/server` is recognized, not forks or wrappers (`@trpc/server/unstable-core-do-not-import` re-exports are not read).
