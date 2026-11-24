import { parseDocument } from 'yaml'
import type { Pipeline, PipelineJob, PipelineSchedule, PipelineScript, PipelineStep, PipelineTrigger, PipelineWorkflow } from '../../shared/index.js'
import { cronLabel, invokedScripts, redacted, schedulesFromConfig, secretNames } from './helpers.js'

const workflowFile = /^\.github\/workflows\/[^/]+\.ya?ml$/i
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const strings = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === 'string')
const lineOf = (text: string, needle: string) => {
  const index = text.split('\n').findIndex(line => line.includes(needle))
  return index < 0 ? 1 : index + 1
}

function triggersOf(text: string, on: unknown, schedules: PipelineSchedule[], file: string): PipelineTrigger[] {
  const events: [string, unknown][] = typeof on === 'string' ? [[on, null]] : Array.isArray(on) ? strings(on).map(name => [name, null]) : record(on) ? Object.entries(on) : []
  const triggers: PipelineTrigger[] = []
  for (const [name, value] of events) {
    const line = lineOf(text, name)
    const options = record(value) ? value : {}
    if (name === 'push') {
      const where = [...strings(options.branches), ...strings(options.tags).map(tag => 'tag ' + tag)]
      triggers.push({ kind: 'push', label: 'push' + (where.length ? ' to ' + where.join(', ') : ''), ...(where.length && { detail: where.join(', ') }), line })
    } else if (name === 'pull_request' || name === 'pull_request_target') triggers.push({ kind: 'pull_request', label: 'pull request', line })
    else if (name === 'workflow_dispatch') triggers.push({ kind: 'manual', label: 'run by hand', line })
    else if (name === 'release') triggers.push({ kind: 'release', label: 'release', line })
    else if (name === 'schedule') {
      for (const item of Array.isArray(value) ? value : []) {
        const cron = record(item) && typeof item.cron === 'string' ? item.cron : undefined
        if (!cron) continue
        const cronLine = lineOf(text, cron)
        triggers.push({ kind: 'schedule', label: cronLabel(cron), detail: redacted(cron, 80), line: cronLine })
        schedules.push({ source: 'workflow', file, cron: redacted(cron, 80), label: cronLabel(cron), line: cronLine })
      }
    } else triggers.push({ kind: 'other', label: redacted(name, 60), line })
  }
  return triggers
}

function stepOf(text: string, step: unknown, known: ReadonlySet<string>): PipelineStep {
  const item = record(step) ? step : {}
  const run = typeof item.run === 'string' ? item.run : undefined
  const anchor = run ? run.split(/\r?\n/)[0].trim() : typeof item.uses === 'string' ? item.uses : typeof item.name === 'string' ? item.name : ''
  return {
    ...(typeof item.name === 'string' && { name: redacted(item.name, 120) }), ...(typeof item.uses === 'string' && { uses: redacted(item.uses, 120) }),
    ...(run !== undefined && { run: redacted(run) }), line: anchor ? lineOf(text, anchor) : 1,
    scripts: run ? invokedScripts(run, known) : [], secrets: secretNames(JSON.stringify(item)),
  }
}

function jobOf(text: string, id: string, value: unknown, known: ReadonlySet<string>): PipelineJob {
  const job = record(value) ? value : {}
  const runs = strings(job['runs-on'])
  return {
    id, name: typeof job.name === 'string' ? redacted(job.name, 120) : id,
    runsOn: runs.length && runs.length === (Array.isArray(job['runs-on']) ? job['runs-on'].length : 1) && !runs.some(item => item.includes('${{')) ? runs : job['runs-on'] === undefined ? [] : ['(expression)'],
    ...(typeof job['timeout-minutes'] === 'number' && { timeoutMinutes: job['timeout-minutes'] }),
    needs: strings(job.needs), matrix: record(job.strategy) && record(job.strategy.matrix),
    steps: (Array.isArray(job.steps) ? job.steps : []).map(step => stepOf(text, step, known)), line: lineOf(text, id + ':'),
  }
}

/** What workflow files, package scripts and schedule settings say. A file that cannot be read is listed, never taken as empty. */
export function readPipeline(sources: ReadonlyMap<string, string>, config: ReadonlyMap<string, string>): Pipeline {
  let commands: Record<string, unknown> = {}
  try {
    const json = JSON.parse(sources.get('package.json') ?? '{}') as { scripts?: unknown }
    if (record(json.scripts)) commands = json.scripts
  } catch { /* no readable package.json */ }
  const known = new Set(Object.keys(commands))

  const schedules: PipelineSchedule[] = []
  const unreadFiles: string[] = []
  const workflows: PipelineWorkflow[] = []
  for (const [file, text] of [...config].filter(([path]) => workflowFile.test(path)).sort(([a], [b]) => a.localeCompare(b))) {
    const fallback = file.slice(file.lastIndexOf('/') + 1)
    try {
      const parsed = parseDocument(text, { logLevel: 'silent' })
      // The silent level stops yaml from throwing, so any error means the file was not read.
      if (parsed.errors.length) throw new Error('not valid YAML')
      const document = parsed.toJS() as unknown
      if (!record(document)) throw new Error('not a workflow')
      const jobs = record(document.jobs) ? Object.entries(document.jobs).map(([id, value]) => jobOf(text, id, value, known)) : []
      workflows.push({ file, name: typeof document.name === 'string' ? redacted(document.name, 120) : fallback, triggers: triggersOf(text, document.on ?? document['true'], schedules, file), jobs, readable: true })
    } catch {
      workflows.push({ file, name: fallback, triggers: [], jobs: [], readable: false })
      unreadFiles.push(file)
    }
  }
  const fromConfig = schedulesFromConfig(config)
  const scripts: PipelineScript[] = Object.entries(commands).map(([name, command]) => ({
    name, command: typeof command === 'string' ? redacted(command) : '',
    runBy: workflows.flatMap(workflow => workflow.jobs.flatMap(job => job.steps.flatMap((step, index) => step.scripts.includes(name) ? [{ file: workflow.file, job: job.id, step: index }] : []))),
  }))
  return { workflows, scripts, schedules: [...schedules, ...fromConfig.schedules], unreadFiles: [...unreadFiles, ...fromConfig.unread].sort() }
}
