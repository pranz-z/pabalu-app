# Express and Nest.js entry points validation

Measured 2026-12-20 on one Windows 11 machine with Node 26.13.1. `main` is a build of `4339680`. `branch` is this branch at `f73278e`. Builds are `tsc -p tsconfig.build.json` output. Scans ran on source snapshots without `node_modules` or `.git`. No application code was run, and no dependencies of the scanned apps were installed.

A route is found when the scan lists it as a feature with the right method and path. Wrong means a drawn read or write the app does not have. Missing means an edge the app has that the scan does not show. Flagged means an unknown names the place of the miss (the call, or the line that leads to it). A silent miss is missing and not flagged. A `?` on a write means "sometimes": it is not on every successful path (for Express, any middleware before the handler may answer without calling `next`).

## Recorded projects

The seven recorded projects scan to the same features hash on `main` and `branch`:

| Project | Features | Features hash (first 16) |
|---|---|---|
| resort-booking | 66 | a840c2256d4949cf |
| medical-clinic-web | 38 | 89a39f9aaa8aec2c |
| medical-store | 102 | fd90d008463dba40 |
| rental-dress | 101 | 97664791d8493dab |
| valley-portfolio | 22 | 554f7dd9fe964a1c |
| bz-fitness-hub | 41 | c5dd8c208bb6b436 |
| lfg-platform | 26 | 16804052a5dc308f |

## Fixtures (first scan)

`test/express-fixtures.ts` is a small Express + Prisma app (9 routes, nested routers, a mount prefix, middleware before and after routes, a dynamic prefix, an error handler). The answer key was written before the scanner. The first scan differed from the key on two routes: `POST /api/users` and `POST /api/posts` also carry a `prisma.query` unknown, because the Prisma reader already flags `data: req.body`. That is the reader's existing rule, so the key was amended, with a comment in the file.

`test/nest-fixtures.ts` is a Nest + Prisma app (9 routes: a `PrismaService extends PrismaClient`, services injected through constructors, an `@Inject('MAILER')` token, a project guard, a guard from `@nestjs/passport`, a dynamic `@Get(ROUTES.feed)`, a global prefix and a global pipe). It matched its key on the first scan.

Further tests cover an error handler that reaches data, a plain Node project without `express`, a CommonJS app with a route table, a TypeORM `@InjectRepository` controller, and a `router.param` loader that stores a Mongoose document on `req.locals`.

## Development apps

Read freely while building. Each was downloaded at a fixed commit (MIT). On `main` all four give 0 features; the Nest apps also get an "Unsupported framework used through @nestjs/core" diagnostic.

| App | Data | Routes found | With a read | With a write | With an unknown |
|---|---|---|---|---|---|
| hagopj13/node-express-boilerplate @179ae84 | Mongoose, CommonJS | 14 | 9 | 9 | 14 |
| antonio-lazaro/prisma-express-typescript-boilerplate @346d60f | Prisma | 14 | 12 | 11 | 14 |
| ahmetuysal/nest-hackathon-starter @83f2fb9 | Prisma | 14 | 8 | 9 | 14 |
| v-checha/nestjs-template @d5d7bd9 | Prisma, CQRS | 47 | 0 | 0 | 47 |

The nest-hackathon-starter edges were checked by hand against the source: for example `POST /auth/signup` writes `User.create`, `POST /auth/change-email` reads `User` and writes `EmailChange.create` and `EmailChange.deleteMany`, and `GET /auth/verify` reads `EmailVerification` and writes `User.update`. Every route carries an unknown because its global `APP_GUARD` is a project class. v-checha/nestjs-template sends every query and command through `@nestjs/cqrs` buses, which v1 does not follow, so each of its 47 routes is an unknown at the bus call and none draws an edge.

## Holdouts (blind)

Both were chosen from GitHub metadata before any of their source was read, and each answer key was written from the source before its first scan (kept in the session's notes).

### Express: danielfsousa/express-rest-boilerplate @b8bed6d (MIT, Mongoose, CommonJS)

`main`: 0 features. The key has 15 routes and 3 models.

Run 1 (blind, `a162b14`):

- Routes: 15 of 15, with the right methods and paths.
- Drawn edges: `register` writes `User.create?`; `refresh-token` writes `RefreshToken.delete?`; `send-password-reset` reads `User`; `reset-password` reads `User` and writes `PasswordResetToken.delete?` and `User.update?`; `POST /v1/users` writes `User.create?`; `PUT /v1/users/:userId` reads `User`. Wrong: 0.
- Mongoose statics (`list`, `generate`, `findAndGenerateToken`, `checkDuplicateEmail`) and the passport routes were flagged at the call.
- Silent misses: 4. `PUT /v1/users/:userId` writes through `user.updateOne()` and `DELETE /v1/users/:userId` through `user.remove()`, on a document the `router.param` loader stored on `req.locals`; both showed nothing. `findOneAndRemove` in `refresh-token` and `reset-password` draws the delete but not the read.

Fix after run 1: the route chain shares one request object, so what a middleware stores on `req` is what the handler reads, and members Express doesn't set are unknown (calls on them are unknowns). `router.param` handlers run before the routes whose path names the parameter.

Run 2 (not blind, `f73278e`): same 15 routes and drawn edges, wrong 0. The `router.param` loader now runs for every `/:userId` route, and its static `User.get` is flagged; `updateOne` and `remove` are flagged at their lines. Silent misses: 2 (the two `findOneAndRemove` reads).

### Nest.js: Saluki/nestjs-template @d10b460 (MIT, Prisma, Fastify adapter)

`main`: 0 features and the unsupported-framework diagnostic. Blind run 1 (`f73278e`):

- Routes: 3 of 3 (`GET …/passengers`, `POST …/passengers`, `GET …/health`). The global prefix comes from an environment variable, so each path carries an unread part and a `nest.route` unknown.
- Drawn edges: `GET` reads `Passenger`; `POST` writes `Passenger.create` (on every successful path). Wrong: 0. Missing: 0.
- Flagged as the key asked: the global interceptor on all routes, the project guards on `POST` and `health`, the project pipe on `POST`'s body, and `HealthCheckService.check` from `@nestjs/terminus` (which pings the database) on `health`. Silent misses: 0.

## Limits

- Fastify, Koa, Hono and other servers are not read. Nest GraphQL resolvers, microservices, `@Module` wiring and request-scoped providers are not read.
- CQRS buses are unknowns at the bus call; their handlers are not followed.
- Mongoose statics and model methods defined on the schema are unknowns (the MongoDB reader's existing rule).
- Express routes typically carry many unknowns: the safety sweep counts every function of a service object a route reaches, and packages that aren't on the data-free list (passport, winston, nodemailer, dotenv and so on) each add one.
- Routes added inside a function the app or router is passed to (`require('./routes')(app)`) are read when every call passes the same one; a function called with different routers is not read.
- Middleware registered in another file than the route is an unknown on the route, not followed. Path patterns are matched by literal prefix only.
- `require` follows project files, `@prisma/client` and data-free packages; other packages stay unknown.
- Project folders without a schema the readers understand stay unsupported in the app, as before.
