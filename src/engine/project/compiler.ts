import { posix } from 'node:path'
import { Project, ts, type Node } from 'ts-morph'
import type { Diagnostic } from '../../shared/index.js'
import { sourceExtension } from './files.js'
import { workspacePaths } from './workspaces.js'

export const virtualRoot = '/project'
export function location(node: Node) {
  return { file: node.getSourceFile().getFilePath().slice(virtualRoot.length + 1), line: node.getStartLineNumber() }
}

export function projectPath(base: string, target: string) {
  if (/^(?:[a-z]:|[/\\])/i.test(target)) return
  const normalized = posix.normalize(posix.join(base, target.replaceAll('\\', '/')))
  if (normalized === virtualRoot || normalized.startsWith(virtualRoot + '/')) return normalized
}

/** The `paths` and `baseUrl` of a workspace package's own tsconfig, for the files inside its folder. */
interface Scope { dir: string; baseUrl: string; paths: Record<string, string[]> }
const scopes = new WeakMap<Project, Scope[]>()

/** The module options that apply to a file: its workspace package's own tsconfig paths over the project's. */
export function optionsFor(project: Project, file: string): { baseUrl?: string; paths?: Record<string, string[]> } {
  const options = project.getCompilerOptions()
  const scope = scopes.get(project)?.find(item => file.startsWith(item.dir + '/'))
  return scope ? { baseUrl: scope.baseUrl, paths: scope.paths } : { baseUrl: options.baseUrl, paths: options.paths }
}

export function modulePaths(site: Node, specifier: string) {
  const options = optionsFor(site.getProject(), site.getSourceFile().getFilePath())
  if (specifier.startsWith('.')) {
    const path = projectPath(posix.dirname(site.getSourceFile().getFilePath()), specifier)
    return path ? [path] : []
  }
  const candidates: string[] = []
  for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
    const wildcard = pattern.indexOf('*')
    if (wildcard < 0) {
      if (specifier === pattern) candidates.push(...targets)
    } else {
      const prefix = pattern.slice(0, wildcard), suffix = pattern.slice(wildcard + 1)
      if (specifier.startsWith(prefix) && specifier.endsWith(suffix) && specifier.length >= prefix.length + suffix.length) {
        const part = specifier.slice(prefix.length, specifier.length - suffix.length)
        for (const target of targets) candidates.push(target.replace('*', part))
      }
    }
  }
  const fallback = projectPath(options.baseUrl ?? virtualRoot, specifier)
  if (fallback) candidates.push(fallback)
  return candidates
}

export function compiler(files: Map<string, string>, diagnostics: Diagnostic[]) {
  const configFile = files.has('tsconfig.json') ? 'tsconfig.json' : 'jsconfig.json'
  const config = ts.parseConfigFileTextToJson(configFile, files.get(configFile) ?? '{}')
  if (config.error) diagnostics.push({ file: configFile, line: 1, message: ts.flattenDiagnosticMessageText(config.error.messageText, ' ') })
  const options = config.config?.compilerOptions
  const base = typeof options?.baseUrl === 'string' ? projectPath(virtualRoot, options.baseUrl) : virtualRoot
  const paths: Record<string, string[]> = Object.create(null)
  if (options?.paths && typeof options.paths === 'object') {
    for (const [pattern, targets] of Object.entries(options.paths)) {
      if (Array.isArray(targets)) paths[pattern] = targets.flatMap(target => {
        const path = base && typeof target === 'string' ? projectPath(base, target) : undefined
        return path ? [path] : []
      })
    }
  }
  // Packages of a monorepo are found by name; the project's own `paths` come first.
  for (const [pattern, targets] of Object.entries(workspacePaths(files, virtualRoot))) if (!(pattern in paths)) paths[pattern] = targets
  // Each workspace package of a monorepo may carry its own aliases (`@/*` is usually one of them).
  const scoped: Scope[] = []
  for (const [file, content] of files) {
    if (!file.endsWith('/tsconfig.json')) continue
    const own = ts.parseConfigFileTextToJson(file, content).config?.compilerOptions
    if (!own || (typeof own.baseUrl !== 'string' && !own.paths)) continue
    const dir = virtualRoot + '/' + file.slice(0, -'/tsconfig.json'.length)
    const baseUrl = projectPath(dir, typeof own.baseUrl === 'string' ? own.baseUrl : '.')
    if (!baseUrl) continue
    const merged: Record<string, string[]> = Object.assign(Object.create(null), paths)
    if (own.paths && typeof own.paths === 'object') {
      for (const [pattern, targets] of Object.entries(own.paths)) {
        if (Array.isArray(targets)) merged[pattern] = targets.flatMap(target => {
          const path = typeof target === 'string' ? projectPath(baseUrl, target) : undefined
          return path ? [path] : []
        })
      }
    }
    scoped.push({ dir, baseUrl, paths: merged })
  }
  scoped.sort((a, b) => b.dir.length - a.dir.length)
  const project = new Project({
    useInMemoryFileSystem: true,
    ...(scoped.length && { resolutionHost: (host, getOptions) => ({
      resolveModuleNames: (names, containingFile, _reused, redirected, options) => names.map(name => {
        const own = scoped.find(item => containingFile.startsWith(item.dir + '/'))
        return ts.resolveModuleName(name, containingFile, own ? { ...options, ...getOptions(), baseUrl: own.baseUrl, paths: own.paths } : options, host, undefined, redirected).resolvedModule
      }),
    }) }),
    compilerOptions: {
      baseUrl: base ?? virtualRoot, paths, types: [], allowJs: true,
      target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve,
    },
  })
  if (files.has('package.json')) project.getFileSystem().writeFileSync(virtualRoot + '/package.json', files.get('package.json')!)
  // The manifests of workspace packages: they mark the folders of a monorepo's apps.
  for (const [file, content] of files) if (file.endsWith('/package.json')) project.getFileSystem().writeFileSync(virtualRoot + '/' + file, content)
  for (const [file, content] of files) {
    if (!sourceExtension.test(file)) continue
    try {
      project.createSourceFile(virtualRoot + '/' + file, content)
    } catch {
      diagnostics.push({ file, line: 1, message: 'Unable to parse source file' })
    }
  }
  if (scoped.length) scopes.set(project, scoped)
  const program = project.getProgram().compilerObject
  for (const source of project.getSourceFiles()) {
    for (const problem of program.getSyntacticDiagnostics(source.compilerNode)) {
      const line = source.getLineAndColumnAtPos(problem.start ?? 0).line
      diagnostics.push({ file: location(source).file, line, message: ts.flattenDiagnosticMessageText(problem.messageText, ' ') })
    }
  }
  return project
}
