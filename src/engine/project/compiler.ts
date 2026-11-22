import { posix } from 'node:path'
import { Project, ts, type Node } from 'ts-morph'
import type { Diagnostic } from '../../shared/index.js'
import { sourceExtension } from './files.js'

export const virtualRoot = '/project'
export function location(node: Node) {
  return { file: node.getSourceFile().getFilePath().slice(virtualRoot.length + 1), line: node.getStartLineNumber() }
}

export function projectPath(base: string, target: string) {
  if (/^(?:[a-z]:|[/\\])/i.test(target)) return
  const normalized = posix.normalize(posix.join(base, target.replaceAll('\\', '/')))
  if (normalized === virtualRoot || normalized.startsWith(virtualRoot + '/')) return normalized
}

export function modulePaths(site: Node, specifier: string) {
  const options = site.getProject().getCompilerOptions()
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
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
      baseUrl: base ?? virtualRoot, paths, types: [], allowJs: true,
      target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve,
    },
  })
  if (files.has('package.json')) project.getFileSystem().writeFileSync(virtualRoot + '/package.json', files.get('package.json')!)
  for (const [file, content] of files) {
    if (!sourceExtension.test(file)) continue
    try {
      project.createSourceFile(virtualRoot + '/' + file, content)
    } catch {
      diagnostics.push({ file, line: 1, message: 'Unable to parse source file' })
    }
  }
  const program = project.getProgram().compilerObject
  for (const source of project.getSourceFiles()) {
    for (const problem of program.getSyntacticDiagnostics(source.compilerNode)) {
      const line = source.getLineAndColumnAtPos(problem.start ?? 0).line
      diagnostics.push({ file: location(source).file, line, message: ts.flattenDiagnosticMessageText(problem.messageText, ' ') })
    }
  }
  return project
}
