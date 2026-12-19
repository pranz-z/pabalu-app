import { posix } from 'node:path'

export interface RulesCollection { path: string; file: string; line: number }
export interface IndexField { collectionId: string; field: string; line: number }

/** Collection paths from the document paths a rules `match` names, under `/databases/{database}/documents`. */
function collectionsOf(segments: string[]): string[] {
  if (segments.length < 3 || segments[0] !== 'databases' || !/^\{[^}=]+\}$/.test(segments[1]) || segments[2] !== 'documents') return []
  const rest = segments.slice(3), paths: string[] = []
  for (let index = 0; index < rest.length; index += 2) {
    const name = rest[index]
    // A wildcard collection name, or a recursive wildcard, says nothing about which collection it is.
    if (name.startsWith('{')) break
    paths.push(rest.slice(0, index + 1).map((part, at) => at % 2 ? '{id}' : part).join('/'))
    if (rest[index + 1]?.includes('=**')) break
  }
  return paths
}

/** The collection paths in a `firestore.rules` file. Conditions are not read. */
export function readRules(text: string, file: string): { collections: RulesCollection[]; problem?: string } {
  const collections: RulesCollection[] = []
  const frames: { segments: string[]; depth: number }[] = []
  let depth = 0, line = 1, pending: { segments: string[]; line: number } | undefined
  for (let at = 0; at < text.length; at++) {
    const char = text[at]
    if (char === '\n') { line++; continue }
    if (char === '/' && text[at + 1] === '/') { while (at < text.length && text[at + 1] !== '\n') at++; continue }
    if (char === '/' && text[at + 1] === '*') {
      const end = text.indexOf('*/', at + 2)
      const skipped = text.slice(at, end < 0 ? text.length : end + 2)
      line += skipped.split('\n').length - 1
      at += skipped.length - 1
      continue
    }
    if (char === '"' || char === "'") {
      let end = at + 1
      while (end < text.length && text[end] !== char && text[end] !== '\n') end += text[end] === '\\' ? 2 : 1
      at = end
      continue
    }
    if (char === '{') {
      depth++
      if (pending) {
        const parent = frames.at(-1)?.segments ?? []
        const segments = [...parent, ...pending.segments]
        frames.push({ segments, depth })
        for (const path of collectionsOf(segments)) if (!collections.some(item => item.path === path)) collections.push({ path, file, line: pending.line })
        pending = undefined
      }
      continue
    }
    if (char === '}') {
      if (frames.at(-1)?.depth === depth) frames.pop()
      depth--
      if (depth < 0) return { collections: [], problem: 'Unbalanced braces in the Firestore rules' }
      continue
    }
    if (/[A-Za-z_]/.test(char) && (at === 0 || !/[\w.]/.test(text[at - 1]))) {
      const word = /^[A-Za-z_]\w*/.exec(text.slice(at))![0]
      if (word === 'match') {
        const path = /^\s+(\/[^\s{]*(?:\{[^}]*\}[^\s{]*)*)/.exec(text.slice(at + word.length))
        if (path) {
          pending = { segments: path[1].split('/').filter(Boolean), line }
          at += word.length + path[0].length - 1
          continue
        }
      }
      at += word.length - 1
    }
  }
  if (depth !== 0) return { collections: [], problem: 'Unbalanced braces in the Firestore rules' }
  return { collections }
}

/** Field names per collection ID from `firestore.indexes.json`. */
export function readIndexes(text: string, file: string): { fields: IndexField[]; problem?: string } {
  let parsed: { indexes?: { collectionGroup?: unknown; fields?: { fieldPath?: unknown }[] }[]; fieldOverrides?: { collectionGroup?: unknown; fieldPath?: unknown }[] }
  try {
    parsed = JSON.parse(text)
  } catch {
    return { fields: [], problem: `Unable to read ${file}` }
  }
  const fields: IndexField[] = []
  let from = 0
  const lineOf = () => {
    const at = text.indexOf('"fieldPath"', from)
    if (at < 0) return 1
    from = at + 1
    return text.slice(0, at).split('\n').length
  }
  const add = (collectionId: unknown, field: unknown) => {
    // Only an entry that has a `fieldPath` key takes one from the text, so one without it can't shift the lines after it.
    if (field === undefined) return
    const line = lineOf()
    if (typeof collectionId === 'string' && typeof field === 'string' && field) fields.push({ collectionId, field, line })
  }
  for (const index of Array.isArray(parsed?.indexes) ? parsed.indexes : []) {
    for (const item of Array.isArray(index?.fields) ? index.fields : []) add(index.collectionGroup, item?.fieldPath)
  }
  for (const item of Array.isArray(parsed?.fieldOverrides) ? parsed.fieldOverrides : []) add(item?.collectionGroup, item?.fieldPath)
  return { fields }
}

/** Where the rules and index files are: the paths a `firebase.json` names, else the defaults at the root. */
export function firebasePaths(files: ReadonlyMap<string, string>): { rules?: string; indexes?: string } {
  const result: { rules?: string; indexes?: string } = {}
  const config = [...files.keys()].filter(path => path === 'firebase.json' || path.endsWith('/firebase.json')).sort((a, b) => a.length - b.length || a.localeCompare(b))[0]
  if (config) {
    try {
      const firestore = JSON.parse(files.get(config)!)?.firestore
      const folder = posix.dirname(config) === '.' ? '' : posix.dirname(config) + '/'
      for (const key of ['rules', 'indexes'] as const) {
        const path = typeof firestore?.[key] === 'string' ? posix.normalize(folder + firestore[key]) : undefined
        if (path && files.has(path)) result[key] = path
      }
    } catch {
      // An unreadable firebase.json leaves the defaults.
    }
  }
  if (!result.rules && files.has('firestore.rules')) result.rules = 'firestore.rules'
  if (!result.indexes && files.has('firestore.indexes.json')) result.indexes = 'firestore.indexes.json'
  return result
}
