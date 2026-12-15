# Private desktop preview audit

Distribution is pending the owner's decision on including Pabalu's private implementation. The self-sample contains readable source and its fact records. The desktop runtime also contains compiled JavaScript in the unpacked Electron resources. Changing the sample alone would remove the TypeScript source snapshot, but recipients could still inspect the runtime.

## Previous 0.20.0 trial

The build ran on `feat/blueprint-first-run` in the `pabalu-drizzle` worktree, at HEAD `744fdaa` with pending sample changes subsequently committed as `8815d227050033ae36959c671a3a57951fd8df36`. The installer predates that commit and contains no embedded Git SHA. All 163 files in the self-sample extracted from the NSIS payload matched that commit after CRLF/LF normalization, including the curated fact batch. This comparison establishes sample content, not a byte-reproducible Electron build. The installer inside the trial ZIP matched the standalone installer byte for byte.

| Audited file | SHA-256 |
|---|---|
| Pabalu-Setup-0.20.0.exe | `ad5e7b2d49081977e1c23c32e6901fbf876cd19ac473f308608bdc86bf966f31` |
| Pabalu-0.20.0-Windows-trial.zip | `9e314d35fb76eb86324f03246e31b1f1804c16bc032b2ec8e396c8d1592daeee` |

Remote main was `81b58818e761edb2cc93996f74ab5fc0f502adaf`, the Drizzle merge. The subsequent local changes were Blueprint appearance (`3e24a4a`), the self-sample (`5271361`), integrated desktop chrome and feature tracing (`744fdaa`), and the MCP explanations and saved scan (`8815d22`). The replacement desktop package uses version `0.21.0-preview` and records the branch, commit, and tracked modification flag in `resources/app/package.json`. The core package and MCP implementation keep their original version.

## Offline evidence

The installed source root is `resources/app/dist/examples/Pabalu/`. The cited files underneath it are:

- `desktop/main.js`
- `src/mcp/index.ts`
- `src/engine/project/syntax.ts`
- `web/graphs.ts`
- `src/engine/pipeline/index.ts`
- `src/server/scan.ts`
- `src/store/files.ts`

The sibling `pabalu-scan.json` supplies parser facts. On first open and saved reopen, the server calls `attachAiFacts` on the sample root. It reads `.pabalu/ai-facts/`, checks targets against the parser and checks citation ranges against files on disk. Matching quotes and line hashes give a checked state. A changed range with a still-matching quote becomes outdated. Missing files or mismatched quotes become broken. The parser can also retire a fill that it has superseded. Source snippets in the saved scan are for display. They do not substitute for reading citation files. A cached GitHub project lacks its temporary checkout and does not take the self-sample path.

35 AI-read facts, cited and checked for existence, not reviewed. See [the owner review sheet](sample-ai-facts-review.md).
