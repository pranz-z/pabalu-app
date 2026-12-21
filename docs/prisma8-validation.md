# Prisma 7/8 client style: what was checked

Scope: fixtures only. No real repository was cloned or scanned. Everything below is what the tests in
`test/prisma8.test.ts` (fixtures in `test/prisma8-fixtures.ts`) show, and nothing more.

## What already worked before this change

Run against the fixtures before any code change, these passed:

- `generator client { provider = "prisma-client", output = "../generated/prisma" }`, with the client imported
  from `../generated/prisma/client`. Pabalu already took the generator `output` as the generated-client root.
- The same import through a tsconfig `paths` alias (`@db/client` mapped to `generated/prisma/*`).
- `new PrismaClient({ adapter })` with `PrismaPg` from `@prisma/adapter-pg`. The constructor arguments are
  ignored, so the adapter is not a factor.
- `prisma.$transaction([...])` (array) and `prisma.$transaction(async tx => ...)` (callback): the reads and writes
  inside both were found, and `onDelete: Cascade` was followed.

## What was broken and is fixed

- `prisma.config.ts` was not read. A schema at a non-default path (for example `db/main.prisma`) gave zero
  models and no diagnostic. Now `schema` in the config is read (`src/engine/schema/config.ts`) and wins over
  `package.json` `prisma.schema` and the default locations.
  - Forms read: string, template without substitutions, an identifier bound to one of those in the same file,
    and `path.join` / `path.resolve` of such strings (a leading `__dirname` or `import.meta.dirname` is the
    config's own folder). Config forms: `export default defineConfig({...})`, `export default config`, and
    `module.exports = ...`.
  - A folder works as the multi-file schema (`schema: path.join('db', 'schema')`); every `.prisma` file under it is read,
    and the generator `output` is resolved from the file that declares it.
  - Configs in workspace package folders are read relative to their own folder.
  - A configured path that matches no scanned `.prisma` file gives a diagnostic and no models, rather than
    quietly falling back to a default location.

## What is reported as unknown, on purpose

- `$extends` with a `query`, `client` or `model` extension reports "Prisma extension may reach custom client or query
  effects", because such an extension can run any code. Chained `$extends({ result: ... })` and `$extends({})` do not.
  This was already the behaviour; the fixture pins it.

## Not checked

- A computed `schema` setting (environment variable, a function call, an imported constant) is not evaluated: it is
  treated as not set, so the default locations are used.
- Adapters other than `@prisma/adapter-pg` were not given their own fixtures. The reader does not look at
  the constructor arguments, so adapter choice should not matter, but only `adapter-pg` is tested.
- Real Prisma 7/8 projects were not scanned. Prisma versions were not installed; the fixtures are written by hand
  from the documented shapes.
- `prisma.config.ts` fields other than `schema` (datasource, migrations, views) are ignored.
