import { readdir, readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { Plugin } from 'vite'

// Packages whose npm tarball has no license file, and the package that carries the same license from the same repository.
const sharedLicense = new Map([['react-compiler-runtime', 'react']])
const licenseFile = /^(?:licen[cs]e|copying|notice)(?:[.-]|$)/i

function packageRoot(id: string) {
  const path = id.replace(/\0/g, '').split('?')[0].split(sep).join('/')
  const marker = path.lastIndexOf('node_modules/')
  if (marker === -1) return
  const start = marker + 'node_modules/'.length
  const [first, second] = path.slice(start).split('/')
  return { modules: path.slice(0, start), name: first.startsWith('@') ? first + '/' + second : first }
}

async function licenseText(modules: string, name: string) {
  const files = (await readdir(join(modules, name))).filter(file => licenseFile.test(file)).sort()
  const texts = await Promise.all(files.map(file => readFile(join(modules, name, file), 'utf8')))
  return texts.map(text => text.replace(/\r\n?/g, '\n').trim()).join('\n\n')
}

/** The bundle is inlined into every export, so it must ship the license of each package inside it. */
export function thirdPartyNotices(): Plugin {
  return {
    name: 'third-party-notices',
    async generateBundle() {
      const packages = new Map<string, string>()
      for (const id of this.getModuleIds()) {
        const found = packageRoot(id)
        if (found) packages.set(found.name, found.modules)
      }
      const sections: string[] = []
      for (const [name, modules] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
        const manifest = JSON.parse(await readFile(join(modules, name, 'package.json'), 'utf8'))
        let text = await licenseText(modules, name)
        const shared = sharedLicense.get(name)
        if (!text && shared) text = await licenseText(modules, shared)
        if (!text) this.error('No license text found for bundled package ' + name + '.')
        sections.push(`${name} ${manifest.version} (${manifest.license})\n\n${text}`)
      }
      this.emitFile({
        type: 'asset',
        fileName: 'THIRD_PARTY_NOTICES.txt',
        source: 'Third-party software bundled in Codebase Explainer\n\n' + sections.join('\n\n' + '-'.repeat(72) + '\n\n') + '\n',
      })
    },
  }
}
