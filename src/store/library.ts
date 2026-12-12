import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { parseRepository } from '../github/network.js'
import type { ProjectResume, ProjectSource, SavedProject } from '../shared/local.js'
import { singleSelectionKinds } from '../shared/local.js'
import { layoutNameLimit, panelPlaces, toolDockPlaces, toolDockWidths, workspaceTools } from '../shared/appearance.js'
import { savedScanSchema, scanCacheLimit, scanCacheVersion, type SavedScan } from './scan-cache.js'
import { canonical, hash, jsonFiles, readJson, removeRecord, writeJson } from './files.js'

const idPattern = /^[a-f0-9]{64}$/
// A workspace can retain selections, paths and zoom for sixteen open documents.
export const resumeLimit = 512 * 1024
const projectRecordLimit = resumeLimit + 64 * 1024
const sourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('folder'), path: z.string().max(4096).refine(path => isAbsolute(path) && !path.includes('\0') && !/^[\\/]{2}/.test(path)) }),
  z.strictObject({ kind: z.literal('sample'), edition: z.literal('pabalu').optional() }),
  z.strictObject({ kind: z.literal('github'), owner: z.string().max(40), repo: z.string().max(100), ref: z.string().max(1024).optional(), signIn: z.boolean() }),
])

const documentId = z.string().min(1).max(4096)
const documentSchema = z.strictObject({
  view: z.enum(['feature', 'map', 'database', 'structure', 'infrastructure', 'pipeline', 'review']),
  featureId: z.string().max(4096).optional(),
  state: z.strictObject({
    selection: z.union([
      z.strictObject({ kind: z.literal('step'), ids: z.array(documentId).min(1).max(32) }),
      z.strictObject({ kind: z.enum(singleSelectionKinds), id: documentId }),
    ]).optional(),
    supportingId: documentId.optional(), expanded: z.array(documentId).max(32).optional(),
    sequenceIndex: z.number().int().nonnegative().optional(), presentation: z.enum(['steps', 'sequence', 'list']).optional(),
    group: documentId.optional(), flowFile: documentId.optional(), folder: documentId.optional(), model: documentId.optional(),
  }).optional(),
})

export const resumeSchema = z.strictObject({
  view: z.enum(['feature', 'map', 'database', 'unknowns', 'structure', 'infrastructure', 'pipeline', 'review']),
  mode: z.enum(['learn', 'design']),
  title: z.string().max(1024).optional(),
  featureId: z.string().max(4096).optional(),
  group: z.string().max(4096).optional(),
  model: z.string().max(4096).optional(),
  flowFile: z.string().max(4096).optional(),
  folder: z.string().max(4096).optional(),
  documents: z.array(documentSchema).max(16).optional(),
  comparison: documentSchema.optional(),
  layoutName: z.string().min(1).max(layoutNameLimit).optional(),
  viewports: z.array(z.strictObject({
    key: z.string().min(1).max(4200),
    x: z.number().min(-10000000).max(10000000), y: z.number().min(-10000000).max(10000000),
    zoom: z.number().min(0.25).max(2),
  })).max(12).optional(),
  inspector: z.strictObject({
    side: z.enum(['left', 'right', 'bottom']), width: z.number().int().min(22).max(55).optional(),
    height: z.number().int().min(104).max(520).optional(),
    floating: z.boolean().optional(), hidden: z.boolean().optional(),
  }).optional(),
  tools: z.strictObject({
    place: z.enum(toolDockPlaces),
    inspectorGrouped: z.boolean().optional(),
    panels: z.partialRecord(z.enum(workspaceTools), z.strictObject({ place: z.enum(panelPlaces), back: z.enum(panelPlaces).optional() })).optional(),
    height: z.number().int().min(104).max(520).optional(),
    width: z.number().int().min(toolDockWidths[0]).max(toolDockWidths[1]).optional(),
    hidden: z.boolean().optional(),
    lastDock: z.enum(['left', 'right', 'bottom']).optional(),
  }).optional(),
  step: z.string().max(4096).optional(),
  presentation: z.enum(['steps', 'sequence', 'list']).optional(),
})

const recordSchema = z.strictObject({
  id: z.string().regex(idPattern), name: z.string().min(1).max(1024), source: sourceSchema,
  openedAt: z.iso.datetime(), scannedAt: z.iso.datetime().optional(), resume: resumeSchema.optional(),
})

function validatedSource(input: ProjectSource): ProjectSource {
  const source = sourceSchema.parse(input)
  if (source.kind !== 'github') return source
  const url = 'github.com/' + source.owner + '/' + source.repo + (source.ref ? '/tree/' + encodeURIComponent(source.ref) : '')
  const repo = parseRepository(url)
  if (repo.owner !== source.owner || repo.repo !== source.repo || repo.ref !== source.ref) throw new Error('Invalid project repository.')
  return { kind: 'github', ...repo, signIn: source.signIn }
}

function projectId(source: ProjectSource) {
  if (source.kind === 'folder') return hash([source.kind, process.platform === 'win32' ? source.path.toLowerCase() : source.path])
  if (source.kind === 'github') return hash([source.kind, source.owner.toLowerCase(), source.repo.toLowerCase(), source.ref])
  return hash(source.edition ? [source.kind, source.edition] : [source.kind])
}

export function projectLibrary(preferencesFile: string) {
  const directory = () => canonical(join(dirname(resolve(preferencesFile)), 'library'))
  const file = async (id: string) => join(await directory(), id + '.json')
  const scanFile = async (id: string) => join(await canonical(dirname(resolve(preferencesFile))), 'scan-cache', id + '.json')
  let queue = Promise.resolve()
  function mutate<T>(work: () => Promise<T>) {
    const result = queue.then(work)
    queue = result.then(() => {}, () => {})
    return result
  }

  async function get(id: string): Promise<SavedProject | undefined> {
    if (!idPattern.test(id)) return
    const raw = await readJson(await file(id), projectRecordLimit)
    const parsed = recordSchema.safeParse(raw?.value)
    if (!parsed.success || parsed.data.id !== id) return
    try {
      return projectId(validatedSource(parsed.data.source)) === id ? parsed.data : undefined
    } catch { return undefined }
  }

  return {
    get,
    find: (source: ProjectSource) => get(projectId(validatedSource(source))),
    async loadScan(id: string): Promise<SavedScan | undefined> {
      if (!idPattern.test(id)) return
      const result = savedScanSchema.safeParse((await readJson(await scanFile(id), scanCacheLimit))?.value)
      return result.success && result.data.id === id ? result.data : undefined
    },
    saveScan(id: string, scan: Omit<SavedScan, 'id' | 'version'>) {
      return mutate(async () => {
        const project = await get(id)
        if (!project) return
        await writeJson(await scanFile(id), { ...scan, version: scanCacheVersion, id }, scanCacheLimit)
        await writeJson(await file(id), { ...project, scannedAt: scan.scannedAt }, projectRecordLimit)
      })
    },
    flush: () => queue,
    async list() {
      await queue
      const files = await jsonFiles(await directory())
      const snapshots = new Set(await jsonFiles(dirname(await scanFile('index'))))
      const projects: SavedProject[] = []
      for (const name of files) {
        const project = await get(name.slice(0, -5))
        if (project) projects.push({ ...project, hasSavedScan: snapshots.has(name) })
      }
      return projects.sort((a, b) => b.openedAt.localeCompare(a.openedAt) || a.name.localeCompare(b.name))
    },
    remember(name: string, input: ProjectSource) {
      return mutate(async () => {
        const source = validatedSource(input)
        const id = projectId(source)
        const prior = await get(id)
        const project = recordSchema.parse({
          id, name, source, openedAt: new Date().toISOString(), scannedAt: prior?.scannedAt, resume: prior?.resume,
        })
        await writeJson(await file(id), project, projectRecordLimit)
        return project
      })
    },
    saveResume(id: string, resume: ProjectResume) {
      return mutate(async () => {
        const project = await get(id)
        if (!project) return false
        await writeJson(await file(id), { ...project, resume: resumeSchema.parse(resume) }, projectRecordLimit)
        return true
      })
    },
    remove(id: string) {
      return mutate(async () => {
        if (!idPattern.test(id)) return
        await removeRecord(await scanFile(id))
        await removeRecord((await scanFile(id)).replace(/\.json$/, '.digest.json'))
        await removeRecord(await file(id))
      })
    },
  }
}
