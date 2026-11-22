# Implementation plan

Read `SPEC.md` first. For UI work also read `DESIGN.md`. Work only on the phase you were given.

## Constraints

- Node 22.12+, strict TypeScript, ESM. Dependencies are installed and pinned. Don't add or change any.
- `ts-morph` brings its own compiler. `typescript` 5.9 is only for type-checking and building this repo: never import it.
- `@mrleebo/prisma-ast` must be loaded through its ESM bundle and can't parse block comments by itself.
- Test first. Never skip, weaken or delete a test to get green.
- Fixtures are synthetic and generic (shop, library, blog).
- Files have one responsibility. Aim under 400 lines each. Split the walker by concern.
- Every phase ends with `npm run check` green (typecheck, tests, build).

## Layout

| Path | Responsibility |
|---|---|
| `src/shared/` | Types shared with the web app. No Node imports |
| `src/engine/project/` | Safe file discovery, ignore rules, compiler options |
| `src/engine/schema/` | Prisma reader, possible links |
| `src/engine/entries/` | Features and triggers |
| `src/engine/analysis/` | Handles, resolution, precise walk, control flow |
| `src/engine/sweep/` | Independent safety sweep |
| `src/engine/index.ts` | `scanProject(root): Promise<ProjectFacts>` |
| `src/explain/` | Templates and glossary, pure functions of facts |
| `src/store/` | `.explainer/` records, per-user state, hashes |
| `src/changes/` | Change operations and structural verification |
| `src/github/` | Device flow, keychain, archive fetch |
| `src/server/` | Local HTTP server |
| `src/mcp/` | MCP server |
| `src/cli/` | Commands |
| `web/` | React app and the single-file export |
| `test/` | Unit and integration tests |
| `sample/` | Small synthetic Next.js + Prisma app, data only |

## Phases

### 1. Engine
Everything under SPEC "Engine", plus safe discovery from "Safety". `spike/` is reference material from a throwaway spike: reuse what is good, but it failed open and was not general.

Done when tests prove:
- every entry form is found, with triggers;
- clients are followed through each listed form with no node_modules;
- these give the effect or an unknown, never a clean empty result: `.call`, `.apply`, `.bind`, dispatch tables, arrays of functions, getters, setters, classes, constructors, callbacks nested in options, Promise executors, reassigned functions, dynamic import, wrapped exports, higher-order functions, tagged templates, iterators;
- the sometimes rules, one test per clause;
- a property test: at least 200 generated programs combining call shapes and control flow around a known effect, each yielding the effect or an unknown;
- ordinary code with cookies, crypto, path, string, date and package builder calls resolves with zero unknowns;
- ordered flows with branches and caught errors;
- block comments, multi-file schemas, possible links, CRLF, BOM, paths with `()`, `[]` and spaces;
- `.env*`, ignored files and links outside the root are never read;
- one broken file or very deep or cyclic code gives a diagnostic or unknown, never a crash or hang. 300 source files scan in under 20 seconds.

### 2. Understand (v0.1)
Explanations, sample app, CLI, local server, web app with first launch as guest, presets, three diagrams, guess first, export.

Done when: a new user reaches an explained feature without help, every preference persists across restarts and ports, the export works from `file://` with the network off, and the server rejects bad token, Host and Origin.

### 3. GitHub (v0.1.1)
Public URLs as guest, device login, refresh, logout, repo list, private repos.

Done when: tests with a fake GitHub cover every device-flow state, refresh, redirect token stripping and hostile archives, and a sentinel token appears in no log, response, export or MCP output.

### 4. Learn (v0.2)
Store, hashes, decisions and labels, unexplained list, human write and confirm, MCP read tools and `record_decision`, `init`.

Done when: a real stdio client records a decision, editing the code makes it outdated, and forged labels, confirmations, secrets and missing symbols are refused.

### 5. Design (v0.3)
Schema editing by canvas and by form, change states, approvals, `propose_change`, `list_changes`, `check_changes`.

Done when: every schema operation has pending, matches and conflict tests, agents can't approve, edited records lose approval, and a table edit goes from page to MCP to "matches code".

### 6. Design flows (v0.4)
Flow editing, notes, human check, layout saving.

Done when: no logic change or note can reach "matches code", and layout moves create no change.

### 7. Release readiness
README (what works, limits, the external-call assumption, security model, GitHub App setup), CONTRIBUTING, SECURITY, CI on Windows and Linux, package contents verified with `npm pack --dry-run`. No claims that weren't tested.
