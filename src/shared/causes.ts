// Why Pabalu could not trace something. Every unknown carries one of these codes, so the same blind spot reads as one cause.
// A code is the reader and what stopped it. A group with a subject (a package name) is written `code:subject`.
import type { Unknown } from './index.js'

export interface CauseInfo { title: string; beginner: string; senior: string }

const cause = (title: string, beginner: string, senior: string): CauseInfo => ({ title, beginner, senior })

export const causes = {
  'call.passed-client': cause('A database client is handed to other code',
    'Your database connection is given to code Pabalu can\'t follow. That code might read or write your data.',
    'A client capability reaches an external or retained call, so its effects are not traced.'),
  'call.unresolved': cause('A call Pabalu can\'t match to a function',
    'Pabalu can\'t tell which function runs here, so it doesn\'t know what that function does to your data.',
    'Dynamic dispatch, an unavailable or recursive callee, or an unresolved Promise executor.'),
  'call.client-boundary': cause('A server render calls into a client component',
    'Server code calls a function that belongs to the browser side. Pabalu doesn\'t follow it.',
    'Calls across a "use client" boundary during server render are not walked.'),
  'render.server-component': cause('A server component Pabalu can\'t render through',
    'Part of this page is built by a component Pabalu couldn\'t follow all the way, so it may use data you don\'t see here.',
    'Unresolved server component, wrapper children, spread props or render recursion limit.'),
  'assign.property': cause('A value is stored somewhere Pabalu can\'t follow',
    'Something is saved onto an object, and later code could use it to reach your data.',
    'Unresolved property assignment may store a client or call a setter.'),
  'assign.dynamic': cause('An assignment with a name decided at run time',
    'The code decides while running where a value goes, so Pabalu can\'t follow it.',
    'Dynamic or unresolved assignment targets, including array writes.'),
  'value.hidden': cause('Values decided while the app runs',
    'A list or object holds things Pabalu can\'t know without running your app.',
    'Spread, array, Map, collection, iterable or branch alternatives widen beyond what is tracked.'),
  'code.unsupported': cause('Code Pabalu doesn\'t read yet',
    'This way of writing code isn\'t supported yet, so what it does is unknown.',
    'Unsupported syntax, class initialisation or inheritance, dynamic import or recursive binding.'),
  'scan.limit': cause('The scan reached its limit',
    'This part of the app is too large or too tangled to follow completely.',
    'Analysis node, recursion, loop or reference-sweep limits were hit.'),
  'client.escapes': cause('A database client leaves the code being read',
    'Your database connection ends up somewhere Pabalu can\'t watch.',
    'A client capability is returned from an entry, or passed into another client or constructor.'),
  'auth.nextauth': cause('Sign-in settings Pabalu can\'t read',
    'Part of the sign-in setup couldn\'t be read, so Pabalu doesn\'t know what signing in does to your data.',
    'Unresolved NextAuth callbacks, events or providers.'),
  'sweep.reference': cause('The client is mentioned where no traced step uses it',
    'Pabalu found your database connection in code it didn\'t trace. It might be used there.',
    'The safety sweep saw a client reference outside the walked paths.'),
  'sweep.callback': cause('A function that may run later',
    'A function is handed off to run at some later time. Pabalu can\'t tell when, or what it does.',
    'Escaped or assigned callbacks that may reach a database effect.'),
  'sweep.package': cause('Code Pabalu can\'t see inside',
    'Your app uses an outside package or built file here. It might read or write your data, and Pabalu can\'t look inside it.',
    'An opaque package or unread module at a data boundary.'),
  'sweep.outside': cause('Work outside the database that Pabalu doesn\'t follow',
    'The code uses files or the internet here, and Pabalu doesn\'t follow what happens there.',
    'File system and fetch effects are not traced.'),
  'sweep.raw-sql': cause('SQL run directly',
    'The code sends a database command as text that Pabalu can\'t read.',
    'Raw SQL outside a supported reader.'),
  'nav.dynamic': cause('A screen chosen while the app runs',
    'The code decides while running which screen to open, so Pabalu can\'t draw that arrow.',
    'Navigation target held in a variable, ambiguous between navigators, or not a registered screen.'),
  'query.sent': cause('A query Pabalu didn\'t see being sent',
    'A database question is prepared here, but Pabalu can\'t confirm where it actually runs.',
    'Lazy queries (Neon HTTP, Drizzle, Supabase) with no observed execution.'),
  'schema.none': cause('No database schema was found',
    'Pabalu didn\'t find a file describing your database, so it can\'t say which data changes.',
    'No supported schema or migrations were found for this project.'),
  'prisma.query': cause('A Prisma query Pabalu can\'t resolve',
    'A database call here is built in a way that hides which table or fields it touches.',
    'Unresolved model, operation, options, relations, transaction body or extension.'),
  'drizzle.query': cause('A Drizzle query Pabalu can\'t resolve',
    'A database call here is built in a way that hides which table it touches.',
    'Unresolved table, builder, relations, batch, transaction callback or method.'),
  'drizzle.raw-sql': cause('Drizzle raw SQL',
    'The code sends a database command as text through Drizzle. Pabalu doesn\'t read it.',
    'Drizzle raw SQL is not followed.'),
  'firestore.target': cause('A Firestore collection or callback that can\'t be pinned down',
    'Pabalu can\'t tell which set of documents this code uses.',
    'Unresolved collection path or transaction callback, or a collection seen only while tracing.'),
  'firestore.call': cause('A Firestore method Pabalu doesn\'t follow',
    'This Firestore feature isn\'t supported yet.',
    'Unknown or deliberately unfollowed Firestore methods.'),
  'mongo.target': cause('A MongoDB model or collection that can\'t be pinned down',
    'Pabalu can\'t tell which set of records this code uses.',
    'Unresolved Mongoose model, collection handle, bulk operations or transaction callback.'),
  'mongo.call': cause('A MongoDB operation Pabalu doesn\'t follow',
    'This MongoDB feature isn\'t supported, or it hides part of what it reads or writes.',
    'Unknown methods, admin calls, change streams, middleware hooks and unreadable query stages.'),
  'sql.text': cause('SQL text built while the app runs',
    'The database command is put together while the app runs, so Pabalu can\'t read it.',
    'The SQL string is not a resolvable literal.'),
  'sql.statement': cause('A SQL statement only partly read',
    'Pabalu read this database command but couldn\'t understand all of it.',
    'Parser problems in a literal SQL statement, or tables missing from the migrations.'),
  'sql.call': cause('A SQL client feature Pabalu doesn\'t follow',
    'This part of your database library isn\'t supported yet.',
    'Unresolved client or statement method, client options or callbacks.'),
  'sql.no-migrations': cause('No SQL migrations were found',
    'Pabalu didn\'t find the files that create your tables, so it can\'t check what changes.',
    'No .sql migrations to resolve table effects against.'),
  'postgres.query': cause('A PostgreSQL query Pabalu can\'t resolve',
    'A database call here hides what it does.',
    'Unresolved SQL text, client method, options or callbacks.'),
  'supabase.query': cause('A Supabase call Pabalu can\'t resolve',
    'A Supabase call here hides which table or action it uses.',
    'Unresolved table, columns, embeds, client or auth method.'),
  'supabase.schema': cause('Database rules in your SQL files that can\'t be fully read',
    'A table or database function has behaviour Pabalu couldn\'t read from your SQL files.',
    'Triggers, functions or definitions the SQL catalog could not resolve.'),
  'typeorm.entity': cause('A TypeORM entity Pabalu can\'t resolve',
    'Pabalu can\'t tell which table this database call uses. Often the connection comes from a helper it can\'t follow.',
    'The repository, manager or query builder does not resolve to an entity.'),
  'typeorm.call': cause('A TypeORM method Pabalu doesn\'t follow',
    'This part of TypeORM isn\'t supported yet.',
    'Unresolved method, options, relations or transaction body.'),
  'typeorm.callbacks': cause('TypeORM callbacks',
    'A function you give to TypeORM runs later, and Pabalu doesn\'t follow it.',
    'Callbacks passed to TypeORM may run more effects.'),
  'typeorm.cascade': cause('A cascade that may change related tables',
    'Saving or deleting here can also change linked tables automatically.',
    'A relation has cascade set.'),
  'typeorm.no-entities': cause('No TypeORM entities were found',
    'Pabalu didn\'t find the classes that describe your tables, so it can\'t check what changes.',
    'No TypeORM entity classes to resolve table effects against.'),
  'typeorm.raw-sql': cause('TypeORM raw SQL',
    'The code sends a database command as text through TypeORM. Pabalu doesn\'t read it.',
    'TypeORM raw SQL is not followed.'),
  'sequelize.model': cause('A Sequelize model Pabalu can\'t resolve',
    'Pabalu can\'t tell which table this database call uses. Often the model is picked while the app runs.',
    'The receiver does not resolve to a model read from define, Model.init or a sequelize-typescript class.'),
  'sequelize.call': cause('A Sequelize method or option Pabalu doesn\'t follow',
    'This part of Sequelize isn\'t supported yet.',
    'Unresolved method, include, scope, accessor or schema call.'),
  'sequelize.hooks': cause('Sequelize hooks',
    'This model runs extra code of yours when it is saved or deleted, and Pabalu doesn\'t follow that code.',
    'A write on a model with hooks may run more effects.'),
  'sequelize.no-models': cause('No Sequelize models were found',
    'Pabalu didn\'t find the code that describes your tables, so it can\'t check what changes.',
    'No Sequelize models to resolve table effects against.'),
  'sequelize.raw-sql': cause('Sequelize raw SQL',
    'The code sends a database command as text through Sequelize. Pabalu doesn\'t read it.',
    'sequelize.query() and literal() are not followed.'),
  'knex.table': cause('A Knex table Pabalu can\'t resolve',
    'Pabalu can\'t tell which table this database call uses, or the table isn\'t in your migrations.',
    'The table name is not a string, is not in the migrations, or a schema change to it was not read.'),
  'knex.call': cause('A Knex method Pabalu doesn\'t follow',
    'This part of Knex isn\'t supported yet, so this call may do more than shown.',
    'Unresolved Knex method, callback, CTE or in-place builder change.'),
  'knex.raw': cause('Knex raw SQL',
    'The code sends a database command as text through Knex. Pabalu doesn\'t read it.',
    'knex.raw and raw fragments that may name tables are not followed.'),
  'knex.schema': cause('Knex schema changes run by the app',
    'The app changes tables or runs migrations while it runs. Pabalu doesn\'t follow that.',
    'knex.schema, knex.migrate and knex.seed calls reached from a feature.'),
  'kysely.table': cause('A Kysely table Pabalu can\'t resolve',
    'Pabalu can\'t tell which table this database call uses, or the table isn\'t in your migrations or DB type.',
    'The table name is not a string, is not in the catalog, or a schema change to it was not read.'),
  'kysely.call': cause('A Kysely method Pabalu doesn\'t follow',
    'This part of Kysely isn\'t supported yet, so this call may do more than shown.',
    'Unresolved Kysely method, callback, CTE or transaction body.'),
  'kysely.raw': cause('Kysely raw SQL',
    'The code sends a database command as text through Kysely\'s sql template. Pabalu doesn\'t read it.',
    'sql`` queries and fragments that may name tables are not followed.'),
  'kysely.schema': cause('Kysely schema changes run by the app',
    'The app changes tables while it runs. Pabalu doesn\'t follow that.',
    'db.schema builders executed from a feature.'),
  'querybuilder.no-schema': cause('No Knex or Kysely tables were found',
    'Pabalu didn\'t find the migrations or types that describe your tables, so it can\'t check what changes.',
    'No schema.createTable calls or Kysely DB type to resolve table effects against.'),
  'flutter.state': cause('A state layer Pabalu doesn\'t follow',
    'This tap calls into your app\'s state code (bloc, provider or riverpod), which can read or save data. Pabalu doesn\'t look inside it.',
    'A call through context.read/watch, Provider, a ref, a service locator or a Bloc, Cubit or ChangeNotifier class is not followed.'),
  'flutter.call': cause('A call on an object Pabalu can\'t read',
    'Pabalu can\'t tell what object this code talks to, so it can\'t tell whether it opens a screen or touches your data.',
    'A navigation or data method is called on a receiver that does not resolve to a known type.'),
  'swift.state': cause('A state layer Pabalu doesn\'t follow',
    'This tap calls into your app\'s state code (a store, or an injected or environment object), which can read or save data. Pabalu doesn\'t look inside it.',
    'A call through a store, @EnvironmentObject, @Dependency or an injected object, or on a protocol with several adopters, is not followed.'),
  'swift.call': cause('A call on an object Pabalu can\'t read',
    'Pabalu can\'t tell what object this code talks to, so it can\'t tell whether it touches your data.',
    'A data method is called on a receiver that does not resolve to a known type.'),
  'express.route': cause('An Express route Pabalu can\'t fully read',
    'Part of how this route is set up is decided while the app runs, so its address or the code around it may be different.',
    'A path or mount prefix that is not a literal, spread handlers, or middleware registered in another file.'),
  'fastify.route': cause('A Fastify route Pabalu can\'t fully read',
    'Part of how this route is set up is decided while the app runs, so its address or the hooks around it may be different.',
    'A path, method or plugin prefix that is not a literal, route options Pabalu can\'t read, hooks added after the route or in another file, or a plugin registered where Pabalu can\'t see.'),
  'koa.route': cause('A Koa route Pabalu can\'t fully read',
    'Part of how this route is set up is decided while the app runs, so its address or the middleware around it may be different.',
    'A path or router prefix that is not a literal, middleware registered in another file or at a path Pabalu can\'t read, or a router mounted where Pabalu can\'t see.'),
  'trpc.route': cause('A tRPC procedure Pabalu can\'t fully read',
    'Part of how this procedure is set up is decided while the app runs, so its name or the middleware around it may be different.',
    'A procedure name that is not a literal, spread procedures, or a router or merged router that Pabalu can\'t resolve to a `t.router({ … })` call.'),
  'nest.route': cause('A Nest.js route path Pabalu can\'t read',
    'The address of this route is decided while the app runs, so Pabalu shows only the part it could read.',
    'A controller prefix, route path or global prefix that is not a literal.'),
  'nest.framework': cause('Nest.js may run more code around the handler',
    'Guards, interceptors, pipes or middleware from your project can run before this handler. Pabalu doesn\'t follow them.',
    'Project guards, interceptors, pipes, filters or module middleware, local or global.'),
  'nest.provider': cause('An injected Nest.js provider Pabalu can\'t build',
    'This code gets a service from Nest.js that Pabalu couldn\'t work out, so calls on it are unknown.',
    'Provider cycles or chains deeper than Pabalu follows.'),
  'laravel.controller': cause('Laravel controller code Pabalu can\'t resolve',
    'Part of this PHP code couldn\'t be read, so what it does is unknown.',
    'Unresolved controller method or statement.'),
  'laravel.framework': cause('Laravel may run more code around the controller',
    'Laravel can run extra steps before your code, and those might touch data.',
    'Middleware, construction, model binding and dependency injection are not followed.'),
  'laravel.table': cause('A table missing from your migrations',
    'This code uses a table Pabalu didn\'t find in your database setup files.',
    'The table is not in the migration catalog.'),
} satisfies Record<string, CauseInfo>

export type CauseCode = keyof typeof causes
/** A code, optionally with its subject, such as a package name. */
export type Cause = CauseCode | `${CauseCode}:${string}`

export interface CauseItem { feature: string; unknown: Unknown }
export interface CausePlace { file: string; line: number; items: CauseItem[] }
export interface CauseGroup {
  cause: string
  title: string
  why?: { beginner: string; senior: string }
  unknowns: number
  places: CausePlace[]
}

export function groupUnknowns(features: { id: string; unknowns: Unknown[] }[]): CauseGroup[] {
  const groups = new Map<string, { group: CauseGroup; places: Map<string, CausePlace> }>()
  for (const { id, unknowns } of features) for (const unknown of unknowns) {
    // Facts without a code, such as an older scan, still group when they say the same thing.
    const key = unknown.cause ?? 'reason:' + unknown.reason
    let entry = groups.get(key)
    if (!entry) {
      const [code, ...subject] = (unknown.cause ?? '').split(':')
      const info = Object.hasOwn(causes, code!) ? causes[code as CauseCode] : undefined
      groups.set(key, entry = { places: new Map(), group: {
        cause: key,
        title: info ? info.title + (subject.length ? ': ' + subject.join(':') : '') : unknown.reason,
        ...(info && { why: { beginner: info.beginner, senior: info.senior } }),
        unknowns: 0, places: [],
      } })
    }
    const at = unknown.file + ':' + unknown.line
    let place = entry.places.get(at)
    if (!place) {
      entry.places.set(at, place = { file: unknown.file, line: unknown.line, items: [] })
      entry.group.places.push(place)
    }
    place.items.push({ feature: id, unknown })
    entry.group.unknowns++
  }
  return [...groups.values()].map(entry => entry.group)
    .sort((a, b) => b.places.length - a.places.length || b.unknowns - a.unknowns || a.title.localeCompare(b.title))
}

/** The title a cause code reads as, with its package or other subject. A fact without a code reads as its reason text. */
export function causeTitle(key: string): string {
  const [code, ...subject] = key.split(':')
  if (key.startsWith('reason:')) return key.slice(7)
  const info = Object.hasOwn(causes, code!) ? causes[code as CauseCode] : undefined
  return info ? info.title + (subject.length ? ': ' + subject.join(':') : '') : key
}
