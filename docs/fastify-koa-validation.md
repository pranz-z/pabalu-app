# Fastify and Koa entry points validation

Measured 2026-12-20 on one Windows 11 machine with Node 26.13.1. `main` is a build of `8f49181`; `branch` is this branch. Builds are `tsc -p tsconfig.build.json` output. No application code was run and no dependencies of the scanned apps were installed.

This reader extends the [Express and Nest.js reader](express-nest-validation.md) and uses the same rules: a route is a feature, middleware or hooks before the handler may answer the request, so a write behind them is "sometimes" (`?`), and anything Pabalu can't read is an unknown on that route, never a guess.

## What is read

- **Fastify**: `fastify.get/post/put/patch/delete/all/head/options(path, [options], handler)` and `fastify.route({ method, url, handler, … })` (a method list gives one route per method), on an instance made by `fastify()` or by a plugin function's first parameter (`app.withTypeProvider<…>()` is the same instance). `fastify.register(plugin, { prefix })` with a literal prefix and a project function (`import`, `require`, inline, or wrapped in `fastify-plugin`). Hooks `onRequest`, `preParsing`, `preValidation` and `preHandler`, from `addHook` or from route options, run in that order before the handler, outer plugins first. `onSend`, `onResponse`, `onError`, `preSerialization`, `setErrorHandler` and `setNotFoundHandler` are not on the request's way to the handler; their code is still swept for data access.
- **Koa**: `router.get/post/put/patch/delete/del/all/head/options([name,] path, ...middleware, handler)` on `new Router()` from `@koa/router` or `koa-router`; `router.register(path, [methods], middleware)`; `new Router({ prefix })` and `router.prefix('/x')`; `router.use([path,] ...middleware)`; `router.use([path,] other.routes())` and `app.use(router.routes())` (with `koa-mount` for a path); `compose([a, b])` from `koa-compose`, written in place or kept in a variable, when the list is written out; `app.use(router())` where `router` is `combineRouters(a, b)` from `koa-combine-routers`; a function the router or app is passed to, when every call passes the same one; `router.param('id', fn)` before every route of that router whose path has `:id`. Middleware and handlers get `ctx` and `next`; `ctx.state` is shared along the chain and `ctx.request.body` and the other request fields are request data.

## What is flagged (`fastify.route`, `koa.route`)

A path, method or prefix that is not a literal; spread handlers or route options Pabalu can't read; a hook added after the route in the same file, or in another file; middleware registered in another file or at a path Pabalu can't read; a plugin or router that nobody registers where Pabalu can see (an autoloader Pabalu can't read, say; `@fastify/autoload` folders are followed, with their prefixes); a `fastify-plugin` plugin that adds hooks (they run in the registering scope); a router prefix set more than once. Hooks or middleware that are project code and can't be followed also show up through the existing unknown causes, as in Express.

## Recorded projects

The seven recorded projects give the same full facts (`factsSha`, SHA-256 of the whole result) on `main` and `branch`, scanned with `scripts/measure-scan.mjs … auto`:

| Project | Features | Features hash (first 16) | Full facts hash (first 16) |
|---|---|---|---|
| resort-booking | 66 | a840c2256d4949cf | 6406541e47593f4a |
| medical-clinic-web | 38 | 89a39f9aaa8aec2c | 2d0767fc1128c5f3 |
| medical-store | 102 | fd90d008463dba40 | e2202b8322c5ba80 |
| rental-dress | 101 | 97664791d8493dab | ccd142afa15d51a2 |
| valley-portfolio | 22 | 554f7dd9fe964a1c | 8bc2bb89fbde0720 |
| bz-fitness-hub | 41 | c5dd8c208bb6b436 | 5ff2db9ea19c6207 |
| lfg-platform | 26 | 16804052a5dc308f | c53320682ae0f89a |

## Fixtures

Each fixture is a small app on Prisma with an answer key written before the reader existed (`test/fastify-fixtures.ts`, `test/koa-fixtures.ts`). Both matched their key on the first scan, with no amendments.

| Fixture | Routes | Matched key | Covers |
|---|---|---|---|
| Fastify | 12 | 12 of 12 | plugin prefixes, an `onRequest` hook on the app, a `preHandler` option, `fastify.route` with a method list, a CommonJS plugin with a hook added mid-file, a dynamic path, a dynamic prefix, an autoloaded plugin |
| Koa | 10 | 10 of 10 | `new Router({ prefix })`, `router.prefix()`, nested `use(router.routes())` with and without a path, a named route, `router.param`, `router.use` middleware, a dynamic path and prefix |

Further tests cover: a hook order that differs from the `addHook` order, a `fastify-plugin` plugin that adds hooks, unreadable route options or a method, Koa middleware registered after the router or at a path, and a router that is never mounted. A plain Node project without `fastify` or `koa` gets no routes.

One change outside the readers: with Koa, `ctx.body = …` and `ctx.state.x = …` assignments no longer make the reference sweep link every `.body` or `.x` read in the project to them (a Koa handler sets `ctx.body` on nearly every route, so each route would otherwise be flagged for every other route's data access).

Update 2026-12-22: both readers have now been run on a real app each, and autoloaded plugins take their folder's prefix. See [real-apps-validation.md](real-apps-validation.md).

## Not validated

No real Fastify or Koa application was scanned: the measured results above are fixtures and the seven recorded projects only. The fixtures were written by the same person who wrote the reader, so they show that the reader does what it is documented to do, not how often real apps use patterns it doesn't read.

## Limits

- `fastify.decorate('prisma', …)` is followed when the project gives the name once, also as `this.prisma` in a handler or hook. A function given to `decorateRequest` or `decorateReply` is followed when called on the request or reply. A name given twice, and one set by a package (`fastify.pg`) are not followed: calls on a server decorator Pabalu can't read are unknowns. So is `request.user` set by a package.
- Koa: `router.route(name)`, a `koa-compose` or `koa-combine-routers` list built at run time is not read, and neither is a helper function called with different routers. `ctx.state` values set by code outside the chain are unknown.
- Hooks added after a route are flagged, not applied, because Pabalu can't tell whether Fastify runs them for that route.
- Hono, Hapi and other servers are not read.
