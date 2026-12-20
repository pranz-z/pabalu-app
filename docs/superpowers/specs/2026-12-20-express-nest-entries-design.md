# Express and Nest.js route entries (v1)

## Problem

Pabalu makes features from Next.js App Router entries, Laravel routes and mobile screens. An app whose data layer sits behind an Express or Nest.js server gets its tables but no features (the Knex holdout in [knex-kysely-validation.md](../../knex-kysely-validation.md) was a Nest server). The data readers already follow calls from any TypeScript or JavaScript function, so what is missing is the entry: where a request starts and which code runs for it.

## Detection

`express` and `@nestjs/core` join the stack like the other readers: a dependency in `package.json` or a non-type import. Nest apps list `express` too (through `@nestjs/platform-express`), so the two readers look for different things and can both run: Express needs a traced `express()` or `Router()`; Nest needs `@Controller` classes. With either id on, the "Unsupported framework used through express / @nestjs/core" diagnostic stops for that module.

## Express

Handles are traced before the walk, from `express()`, `express.Router()` and `Router()` on the `express` import (ESM or `require`), through `const` bindings, imports, re-exports, `module.exports =` and `export default`. Nothing else is trusted as an app or router: a parameter typed `Router` is not.

On a handle:

- `get/post/put/patch/delete/all(path, ...handlers)` registers a route. `route(path).get(...).post(...)` chains are read too.
- `use(path?, ...items)` mounts a traced router under the path, or adds middleware that runs before the routes registered after it on that handle (and in routers mounted after it).

The path must be a string literal (or a template without substitutions). A full route is the mount prefixes joined with the route path, once per place the router is mounted. A router that is never mounted keeps its own paths.

Each route is one feature, `METHOD /full/path`. Its id is `file#METHOD /full/path@line`; its name is the handler's function name when it has one, else the method. Its steps run the chain in order: `use` middleware of every handle above it, the route's own middleware, then the handler, each called with request, response and `next`. Array arguments are flattened. Wrappers like `catchAsync(fn)` are just calls the walker follows.

A middleware can end the request without calling `next` (an auth check sending 401), and Pabalu does not track `next`. So after each middleware the walk keeps both paths: one that stops there and one that continues. A write in a handler behind middleware is therefore "sometimes". That is the honest reading; it costs no unknown.

Unknowns, each at the place it comes from, on the route it concerns:

- a path or mount prefix that isn't a literal: the route is still listed, with the part Pabalu could read, and an `express.route` unknown;
- a route whose handle is mounted from another file in an order Pabalu can't compare with the `use` middleware (`express.route`);
- spread handler arguments (`...handlers`) (`express.route`).

A `use` whose argument is neither a traced router nor something callable is followed like middleware; anything the walker can't resolve is an ordinary `call.unresolved` unknown.

## Nest.js

A class decorated with `@Controller` (imported from `@nestjs/common`) is a controller. Its prefix is a string literal argument, `{ path: '...' }`, or nothing. Methods decorated with `@Get/@Post/@Put/@Patch/@Delete/@All` (path literal or nothing) are routes, `METHOD /prefix/path`, named after the method. A non-literal path is a `nest.route` unknown, with the route listed under the part that was read.

The walk builds the controller the way Nest's injector would, then calls the method on it:

- A constructor parameter whose type is a class in the project is constructed, its own parameters resolved the same way (cycles and depth over 6 stop with an unknown).
- A class that `extends PrismaClient` from `@prisma/client` is a Prisma client (the common `PrismaService`).
- `@InjectRepository(Entity)` from `@nestjs/typeorm`, when the TypeORM reader is on, is that entity's repository.
- Anything else (an `@Inject` token, an interface, an abstract class, a type from a package) is an open object: every call on it is an unknown at the call, as `call.unresolved`. A parameter typed with a class from a package already listed as data-free stays a plain value, so its calls are external steps.

Guards, interceptors, pipes and filters can run code around the handler. `@UseGuards`, `@UseInterceptors`, `@UsePipes` and `@UseFilters` on the method or class add a `nest.framework` unknown at the decorator, unless every argument comes from `@nestjs/common`. So do global ones registered with `useGlobal*` or `APP_*` providers whose class is in the project. Parameter pipes that are project classes count too.

Modules (`@Module`) are not read: a provider is resolved by its type, not by the module that lists it. If two modules provide different classes for one token, that is an `@Inject` token, which is already unknown.

## What changes in the engine

- `src/engine/server/` holds the discovery for both frameworks and returns `Entry` objects with a `server` field: the ordered chain (Express) or the controller and method (Nest), and notes for unknowns found while discovering.
- `Walker.walk` hands an entry with `server` to a small sequential walk. Everything after that is the existing walker and sweep. The sweep starts from every chain element (and, for Nest, the controller class and the method).
- `src/engine/index.ts` adds the entries when either stack id is on (two lines) and reports the notes.
- `detectStack` learns `express` and `nestjs`; `detectUnsupported` stops naming them when they are on.
- A few packages that can't touch an app's data on their own are added to the data-free list so that every route doesn't carry the same unknowns: `express`, `@nestjs/common`, `@nestjs/config`, `@nestjs/jwt`, `@nestjs/swagger`, `http-status`, `http-status-codes`, `cors`, `helmet`, `compression`, `morgan`, `cookie-parser`, `body-parser`, `joi`, `class-validator`, `class-transformer`. Each is checked against what it does: none opens a database connection. Not listed: `passport` and `@nestjs/passport` (they run strategies that read users), `express-session` (stores), `@nestjs/typeorm`, `@nestjs/mongoose`.

## Added during validation

- CommonJS: `require` of a project file, of `@prisma/client` and of a data-free package is followed like an import (`module.exports`, `exports.x`). Other packages stay unknown.
- `routes.forEach(row => router.use(row.path, row.route))` over a constant array of object literals mounts each row.
- One request object per route chain: what a middleware stores on `req` is what later handlers read. Express's own request fields are data; any other member is unknown, so a call on it (passport's `req.user`, say) is an unknown at that line, not a silent step.
- `router.param(name, fn)` runs `fn` before every route of that router whose own path has `:name`. A param handler whose name can't be read is an `express.route` unknown on that router's routes with parameters.

## Not in v1

Fastify, Koa, Hono; Nest GraphQL resolvers, microservices and gateways; `@Module` wiring; request-scoped providers; CQRS buses (`QueryBus`/`CommandBus` calls are unknowns, their handlers aren't followed); `app.route` on the app's settings; middleware configured in a Nest module's `configure(consumer)` (each such consumer call is an unknown on every route, as `nest.framework`). Project folders without a schema the app's readers understand stay unsupported, as before.
