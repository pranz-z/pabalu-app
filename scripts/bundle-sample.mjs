// Ship the production sources used by this build, without local state or test projects.
import { cp, lstat, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const target = join(root, 'dist', 'examples', 'Pabalu')
await rm(target, { recursive: true, force: true })
await mkdir(target, { recursive: true })
for (const file of ['package.json', 'tsconfig.json', 'tsconfig.build.json', 'desktop/main.js',
  'desktop/preload.cjs', 'desktop/build.js', 'desktop/package.json', 'scripts/bundle-sample.mjs']) {
  await cp(join(root, file), join(target, file))
}
for (const [dir, allowed] of [['src', /\.ts$/], ['web', /\.(tsx?|css)$/], ['.github/workflows', /\.ya?ml$/]]) {
  await cp(join(root, dir), join(target, dir), {
    recursive: true,
    filter: async (path) => {
      const info = await lstat(path)
      return info.isDirectory() || (info.isFile() && allowed.test(path))
    },
  })
}
