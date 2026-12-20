import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext {
    /** Directory holding one tsc build of src/, shared by every test that runs the built app. */
    testBuild: string
  }
}

// Eleven test files used to compile the whole app themselves. Run together that was eleven
// concurrent tsc processes, which starved the tests and made two of them time out.
export default async function setup(project: TestProject) {
  await mkdir(resolve('.work'), { recursive: true })
  const build = await mkdtemp(resolve('.work/test-build-'))
  await promisify(execFile)(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--outDir', build])
  project.provide('testBuild', build)
  return () => rm(build, { recursive: true, force: true })
}
