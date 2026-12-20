# Monorepo workspace packages (roadmap: follow imports across packages)

## Goal

An app in a monorepo imports its data layer from another package of the same repository (`import { db } from '@acme/db'`). Until now that package was not read when the app was opened alone, and when the whole repository was opened its name did not resolve, so the calls became unknowns. The Knex/Kysely validation had to scan the forum app as a flattened copy.

## Detecting a monorepo

`src/engine/project/workspaces.ts`, `findMonorepo(opened)`:

- Workspace globs come from `package.json` `workspaces` (an array, or `{ packages }`) and `pnpm-workspace.yaml` `packages` (with `!` exclusions). `*`, `?` and `**` are supported; matches must be folders with a `package.json` that has a `name`.
- `turbo.json` and `nx.json` are hints only. When neither of the lists above exists, a root `turbo.json` (one without `extends`, which is a package's own file) or an `nx.json` next to a `package.json` makes `apps/*`, `packages/*` and `libs/*` the candidate folders. They add no packages by themselves.
- The opened folder is checked first. If it holds no workspace list, up to 6 parents are tried. A parent counts only when its package list contains the opened folder, so nothing outside a real monorepo is read.
- Limits: 300 packages, manifests of at most 256 KB, no symbolic links.

## Two modes

**Opened at the root.** Every package is already part of the folder walk. Only what the walk skips is added: each package's `package.json` and `tsconfig.json`. Nothing else about the scan changes.

**Opened at one app** (`base` is the app's folder inside the monorepo). The packages the app depends on, in any dependency section, and the packages those depend on, are read from the monorepo root with the same folder walk and the same ignore rules, and placed in the scan under `_workspace/<folder of the package in the monorepo>/`. Only source files, `.prisma` files and the package's two manifests are kept, at most 2000 files, with a diagnostic past that. The files of the opened app keep their paths relative to the opened folder. Packages the app does not depend on are not read. A folder that is not in any workspace list is scanned as before.

## Resolution

`workspacePaths(files)` makes TypeScript `paths` entries from the manifests that are in the scan:

- `name` → `exports["."]` (conditions tried in this order: `types`, `source`, `import`, `module`, `default`, `require`, `node`, `browser`), then `types`, `typings`, `module`, `main`, then `src/index`, `index`, `lib/index`.
- Deep imports: each `exports` subpath (`./schema`, and wildcard subpaths), or, when the package has no `exports`, `name/*` → the package folder and its `src` folder.
- A target that points at compiled output (`./dist/index.js`, `.d.ts`) is mapped to its source (`src/index.ts`) when that file is in the scan.
- The project's own `paths` win over a workspace entry with the same pattern.

Each package's own tsconfig `paths` and `baseUrl` apply only to the files inside that package (`@/*` usually means a different folder in each app). That uses ts-morph's resolution host and a per-file lookup in `modulePaths`, and is switched on only when a workspace package has such a tsconfig; a project without one resolves exactly as before. `extends` in a package tsconfig is not followed.

## Entries and stack

- A Next.js `app/` folder inside a workspace package (a folder whose `package.json` is in the scan) gives page and route entries, as the project's own `app/` does.
- Stack detection reads the dependencies of every manifest in the scan, so `drizzle-orm`, `@prisma/client` or `knex` declared only in `packages/db/package.json` turns its reader on. The React Native and Expo check still looks at the project's own manifest only.
- Prisma schema files are found in the folder of each workspace package (`prisma/schema.prisma`, `schema.prisma`, `prisma/schema/*.prisma`).

## Unchanged

Scan size and time limits are unchanged. A package that is not in the workspace stays a package the sweep flags (`sweep.package:name`) at the import, with its file and line. Reading files outside the opened folder happens only for a package the app declares as a dependency, inside a monorepo whose workspace list names the app.

## Not in v1

- Tsconfig `extends`, project references, Yarn Plug'n'Play, Nx `project.json` projects without a `package.json`, `catalog:` or `link:` dependencies to folders outside the workspace list.
- AI-read facts cannot cite a file under `_workspace/` (they are read from the opened folder only).
- tRPC procedures, whose data calls hang off a context object, are not followed any more than before; that is why `create-t3-turbo` shows models but no edges.
