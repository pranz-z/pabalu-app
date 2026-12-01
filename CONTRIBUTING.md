# Contributing

Use Node.js 22.12 or newer. From the project root, run `npm ci` and `npm run check`. The check runs type checking, Vitest and the production build. Use small synthetic projects under OS temporary directories for tests. Use fake GitHub responses and credentials for authentication and archive tests. The standard check requires no browser, account, keychain or internet after dependencies are present.

To run the browser regressions locally, build first, set `CHROME_PATH` to an installed Chromium executable, then run the following commands.

```sh
node --experimental-strip-types test/release-browser.mjs arrows
node --experimental-strip-types test/release-browser.mjs order
node --experimental-strip-types test/release-browser.mjs scan-error
node --experimental-strip-types test/release-browser.mjs large
node --experimental-strip-types test/release-browser.mjs connect-agent
```

## License of contributions

Contributions are licensed under [Apache-2.0](LICENSE), as section 5 of that license describes. Don't copy code from GPL, AGPL or noncommercial projects, including through an AI assistant. Code from MIT, BSD, ISC or Apache-2.0 projects needs its notice kept.

## Add a reader or rule

- Start with [the specification](docs/SPEC.md). Put source discovery and config parsing in `src/engine/project/`, schema readers in `src/engine/schema/`, and entry discovery in `src/engine/entries/`. Route file reads through safe discovery so ignored paths, environment files, and links outside the root stay excluded. Return parsed facts and diagnostics with source locations. A reader must never execute project code or load its config as a module.
- Put call and effect rules in `src/engine/analysis/`. Keep the independent reference sweep in `src/engine/sweep/`. The sweep must make its own decisions about reachability and possible client access. A rule in the precise walker must preserve that independence.
- Apply the fail-closed rule. When the scanner cannot prove that it accounted for a possible database effect, report an unknown with a file, line and reason. You can emit an effect when you can establish it, or omit a path when you can prove it unreachable. Avoid reporting effects from guesses about names alone.
- Packages are unknown unless listed in `src/engine/sweep/foreign.ts`. To list one, say in the pull request why it can't read or write an app's data by itself, including its subpaths and adapters. When in doubt, leave it out.
- Write a failing regression for the new case before changing the implementation. Cover the proven case, nearby unresolved input, and ordinary supported code that should stay free of unknowns. Keep output stable for the UI and MCP, and document any intentional format change.
