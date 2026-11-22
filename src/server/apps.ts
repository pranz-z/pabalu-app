import { posix } from 'node:path'
import type { FolderInfo } from '../shared/local.js'

const appRouter = /^(?:(.+?)\/)??(?:src\/)?app\/(?:.*\/)?(?:page|route|layout)\.(?:[cm]?[jt]s|[jt]sx)$/
const schemaFile = /^(?:(.+)\/)?(?:prisma\/(?:schema\.prisma|schema\/.+\.prisma)|supabase\/(?:migrations\/[^/]+|schemas\/.+)\.sql)$/
const maxApps = 30

/**
 * The scanner reads one app: a schema and an App Router at the root of the folder. A repo that only
 * contains apps in subfolders would otherwise scan as features with no tables, all marked unknown.
 */
export function inspectFolder(files: Iterable<string>, schemaFiles: readonly string[] = []): FolderInfo {
  const apps = new Set<string>()
  let supported = schemaFiles.length > 0
  for (const file of files) {
    const match = appRouter.exec(file) ?? schemaFile.exec(file)
    if (!match) continue
    if (match[1]) apps.add(posix.normalize(match[1]))
    else supported = true
  }
  return { supported, apps: [...apps].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b)).slice(0, maxApps) }
}
