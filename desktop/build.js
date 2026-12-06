// Packages the built core plus this shell. Run `npm run desktop` from the repo root.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Arch, build, Platform } from 'electron-builder'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const stage = join(here, 'stage')
const require = createRequire(import.meta.url)

if (!existsSync(join(root, 'dist/cli/index.js'))) throw new Error('Build the core first: npm run build')

rmSync(stage, { recursive: true, force: true })
mkdirSync(join(stage, 'desktop'), { recursive: true })
for (const item of ['dist', 'sample', 'LICENSE', 'NOTICE', 'licenses', 'package.json', 'package-lock.json']) cpSync(join(root, item), join(stage, item), { recursive: true })
for (const item of ['main.js', 'preload.cjs', 'icon.png', 'blueprint.ico']) cpSync(join(here, item), join(stage, 'desktop', item))

// The same pinned production dependencies as the core, from the same lockfile.
const npm = process.env.npm_execpath
if (!npm) throw new Error('Run this through npm: npm run desktop')
execFileSync(process.execPath, [npm, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: stage, stdio: 'inherit' })

const manifest = JSON.parse(readFileSync(join(stage, 'package.json'), 'utf8'))
const preview = process.argv.includes('--preview')
const outAt = process.argv.indexOf('--out')
const outFolder = outAt > 0 ? process.argv[outAt + 1] : undefined
if (outAt > 0 && !/^[\w.-]+$/.test(outFolder ?? '')) throw new Error('--out takes a folder name under desktop/release')
if (preview) {
  manifest.version = '0.21.0-preview'
  manifest.pabaluBuild = {
    branch: execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8' }).trim(),
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    trackedChanges: Boolean(execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8' }).trim()),
  }
}
// A trial build can carry its own version, such as 0.22.1-glow, so it installs over a release as an upgrade.
const versionOverride = process.env.PABALU_BUILD_VERSION
if (versionOverride) {
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(versionOverride)) throw new Error('PABALU_BUILD_VERSION must look like 0.22.1 or 0.22.1-glow')
  manifest.version = versionOverride
}
delete manifest.scripts
delete manifest.devDependencies
delete manifest.bin
delete manifest.files
Object.assign(manifest, { main: 'desktop/main.js', author: 'Franz Michael Cayanan (pranz-z)' })
writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2))

const electronPackage = require.resolve('electron/package.json')
const artifacts = await build({
  projectDir: stage,
  targets: Platform.WINDOWS.createTarget(process.argv.includes('--dir') ? 'dir' : 'nsis', Arch.x64),
  publish: 'never',
  config: {
    appId: 'io.github.pranz-z.pabalu',
    productName: 'Pabalu',
    copyright: 'Copyright 2026 Franz Michael Cayanan (pranz-z)',
    // `--out <folder under release>` keeps a trial build beside earlier ones instead of replacing them.
    directories: { output: join(here, 'release', outFolder ?? (preview ? manifest.version : '')), buildResources: join(here, 'resources') },
    electronVersion: JSON.parse(readFileSync(electronPackage, 'utf8')).version,
    // Already downloaded and checksum-verified at install time.
    electronDist: join(dirname(electronPackage), 'dist'),
    npmRebuild: false, // the only native module uses Node-API
    // The scanner's safety checks (realpath, inode comparison, worker threads) need real files.
    asar: false,
    files: ['**/*', '!package-lock.json'],
    // electron-builder normally strips .github; the sample needs its real CI workflow.
    afterPack: ({ appOutDir }) => cpSync(join(stage, 'dist/examples/Pabalu'),
      join(appOutDir, 'resources/app/dist/examples/Pabalu'), { recursive: true }),
    electronLanguages: ['en-US'],
    electronFuses: {
      runAsNode: true, // the MCP server runs on the bundled Node, so people don't need to install Node
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
    },
    toolsets: { winCodeSign: '1.1.0' }, // the legacy bundle needs admin rights to extract
    win: { icon: join(here, 'blueprint.ico') },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: 'Pabalu',
      artifactName: 'Pabalu-Setup-${version}.${ext}',
    },
  },
})
console.log(artifacts.join('\n'))
