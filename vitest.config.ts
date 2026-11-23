import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // spike/ is an ignored prototype with its own tests, and .work/ holds scratch copies.
    exclude: [...configDefaults.exclude, 'spike/**', '.work/**'],
    // A full run scans many projects at once, so a scan can pass 5 s under load.
    testTimeout: 20_000,
    // Every file starts the TypeScript compiler. Running all at once starved the slow ones.
    maxWorkers: '50%',
  },
})
