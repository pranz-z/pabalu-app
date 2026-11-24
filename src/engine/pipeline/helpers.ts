import type { PipelineSchedule } from '../../shared/index.js'
import { safeText } from '../../store/records.js'

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const clock = (hour: string, minute: string) => hour.padStart(2, '0') + ':' + minute.padStart(2, '0')

/** Plain words only for `M H * * *` and `M H * * D`; every other cron stays as written. GitHub cron times are UTC. */
export function cronLabel(cron: string) {
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6])$/.exec(cron.trim())
  if (!match || Number(match[1]) > 59 || Number(match[2]) > 23) return 'cron ' + cron.trim()
  return (match[3] === '*' ? 'every day' : 'every ' + weekdays[Number(match[3])]) + ' at ' + clock(match[2], match[1]) + ' UTC'
}

/** The package scripts a command line runs. Quoted text and other commands are not parsed. */
export function invokedScripts(run: string, known: ReadonlySet<string>) {
  const found: string[] = []
  const add = (name: string) => { if (!found.includes(name)) found.push(name) }
  for (const part of run.split(/\r?\n|&&|\|\||;/)) {
    const text = part.trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '')
    const explicit = /^(?:npm\s+(?:run|run-script)|pnpm\s+run|yarn\s+run|bun\s+run)\s+([\w:.-]+)/.exec(text)
    if (explicit) { add(explicit[1]); continue }
    const builtin = /^npm\s+(test|start|stop|restart)\b/.exec(text)
    if (builtin) { add(builtin[1]); continue }
    const bare = /^(?:pnpm|yarn)\s+([\w:.-]+)/.exec(text)
    if (bare && (known.has(bare[1]) || bare[1] === 'test' || bare[1] === 'start')) add(bare[1])
  }
  return found
}

export function secretNames(text: string) {
  return [...new Set([...text.matchAll(/\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g)].map(match => match[1]))].sort()
}

/** The first line, cut short, or `[redacted]` when it looks like it holds a secret. */
export function redacted(text: string, limit = 200) {
  const line = (text.split(/\r?\n/)[0] ?? '').trim().slice(0, limit)
  return safeText(line) ? line : '[redacted]'
}

const lineOf = (text: string, needle: string) => {
  const index = text.split('\n').findIndex(line => line.includes(needle))
  return index < 0 ? 1 : index + 1
}

function withoutComments(text: string) {
  let out = '', inString = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index], next = text[index + 1]
    if (inString) {
      out += char
      if (char === '\\') { out += next ?? ''; index++ } else if (char === '"') inString = false
    } else if (char === '"') { inString = true; out += char }
    else if (char === '/' && next === '/') { while (index < text.length && text[index] !== '\n') index++; out += '\n' }
    else if (char === '/' && next === '*') { index += 2; while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index++; index++ }
    else out += char
  }
  return out
}

/** Schedules declared in `vercel.json` and in the wrangler files. A file that cannot be read is listed instead. */
export function schedulesFromConfig(config: ReadonlyMap<string, string>) {
  const schedules: PipelineSchedule[] = []
  const unread: string[] = []
  const add = (source: PipelineSchedule['source'], file: string, text: string, cron: string, target?: string) => {
    schedules.push({ source, file, cron: redacted(cron, 80), label: cronLabel(cron), ...(target !== undefined && { target }), line: lineOf(text, cron) })
  }
  for (const [file, text] of [...config].sort(([a], [b]) => a.localeCompare(b))) {
    const name = file.slice(file.lastIndexOf('/') + 1).toLowerCase()
    try {
      if (name === 'vercel.json') {
        const crons = (JSON.parse(text) as { crons?: { path?: unknown; schedule?: unknown }[] }).crons ?? []
        for (const item of crons) if (typeof item.schedule === 'string') add('vercel', file, text, item.schedule, typeof item.path === 'string' ? item.path : undefined)
      } else if (name === 'wrangler.jsonc' || name === 'wrangler.json') {
        const clean = withoutComments(text)
        let json: { triggers?: { crons?: unknown } }
        try { json = JSON.parse(clean) } catch { json = JSON.parse(clean.replace(/,(\s*[}\]])/g, '$1')) }
        const crons = json.triggers?.crons
        if (Array.isArray(crons)) for (const cron of crons) if (typeof cron === 'string') add('wrangler', file, text, cron)
      } else if (name === 'wrangler.toml') {
        const list = /\[triggers\][^\[]*?crons\s*=\s*\[([^\]]*)\]/s.exec(text)?.[1]
        for (const match of list?.matchAll(/"([^"]*)"|'([^']*)'/g) ?? []) add('wrangler', file, text, match[1] ?? match[2])
      }
    } catch {
      unread.push(file)
    }
  }
  return { schedules, unread }
}
