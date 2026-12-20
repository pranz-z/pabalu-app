import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // spike/ is an ignored prototype with its own tests, and .work/ holds scratch copies.
    // Nested agent worktrees run their suites from their own checkout.
    globalSetup: ['test/global-build.ts'],
    exclude: [...configDefaults.exclude, 'spike/**', '.work/**', '.claude/worktrees/**'],
    // A full run scans many projects at once, so a scan can pass 5 s under load.
    testTimeout: 20_000,
    // Every file starts the TypeScript compiler. Running all at once starved the slow ones.
    maxWorkers: '50%',
  },
})
