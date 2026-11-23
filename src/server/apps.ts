import { posix } from 'node:path'
import type { FolderInfo } from '../shared/local.js'

const appRouter = /^(?:(.+?)\/)??(?:src\/)?app\/(?:.*\/)?(?:page|route|layout)\.(?:[cm]?[jt]s|[jt]sx)$/
const schemaFile = /^(?:(.+)\/)?(?:prisma\/(?:schema\.prisma|schema\/.+\.prisma)|supabase\/(?:migrations\/[^/]+|schemas\/.+)\.sql)$/
const maxApps = 30

/**
 * Looks for backend structure at the selected root and suggests known Next.js app subfolders.
 */
export function inspectFolder(files: Iterable<string>, schemaFiles: readonly string[] = [], laravel = false): FolderInfo {
  const apps = new Set<string>()
  let supported = laravel || schemaFiles.length > 0
  for (const file of files) {
    const match = appRouter.exec(file) ?? schemaFile.exec(file)
    if (!match) continue
    if (match[1]) apps.add(posix.normalize(match[1]))
    else supported = true
  }
  return { supported, apps: [...apps].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)).slice(0, maxApps) }
}
