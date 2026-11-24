import type { Pipeline } from '../src/shared/index.js'
import type { Selection } from './graphs.js'

/** What the files say about the selected trigger, job, script or schedule. Secrets are names only. */
export function PipelineDetails({ pipeline, selection }: { pipeline: Pipeline; selection?: Selection }) {
  const id = selection?.kind === 'pipeline' ? selection.id : ''
  const job = id.startsWith('job:') ? pipeline.workflows.flatMap(workflow => workflow.jobs.map(item => ({ workflow, job: item }))).find(item => 'job:' + item.workflow.file + '#' + item.job.id === id) : undefined
  const script = id.startsWith('script:') ? pipeline.scripts.find(item => 'script:' + item.name === id) : undefined
  const trigger = id.startsWith('trigger:') ? pipeline.workflows.flatMap(workflow => workflow.triggers.map((item, index) => ({ workflow, trigger: item, id: 'trigger:' + workflow.file + ':' + index }))).find(item => item.id === id) : undefined
  const schedule = id.startsWith('schedule:') ? pipeline.schedules.filter(item => item.source !== 'workflow')[Number(id.slice('schedule:'.length))] : undefined
  return <>
    {!selection && <p className="muted">Choose a box to see its steps, command or schedule. This is what the files say, not whether a run passed.</p>}
    {job && <section className="reading-block">
      <h2>{job.job.name}</h2>
      <p className="location">{job.workflow.file}:{job.job.line}</p>
      <ol>{job.job.steps.map((step, index) => <li key={index}>
        {step.name ?? step.uses ?? step.run ?? 'step'}{step.name && step.run ? <> <code>{step.run}</code></> : null}
        {step.secrets.length > 0 && <span className="muted"> uses secrets {step.secrets.join(', ')} (names only)</span>}
      </li>)}</ol>
    </section>}
    {script && <section className="reading-block">
      <h2>{script.name}</h2>
      <p><code>{script.command}</code></p>
      {script.runBy.length ? <ul>{script.runBy.map(item => <li key={item.file + item.job + item.step}>{item.file}, job {item.job}, step {item.step + 1}</li>)}</ul> : <p>No CI step runs this script.</p>}
    </section>}
    {trigger && <section className="reading-block">
      <h2>{trigger.trigger.label}</h2>
      <p className="location">{trigger.workflow.file}:{trigger.trigger.line}</p>
      {trigger.trigger.detail && <p>{trigger.trigger.detail}</p>}
    </section>}
    {schedule && <section className="reading-block">
      <h2>{schedule.label}</h2>
      <p className="location">{schedule.file}:{schedule.line}</p>
      <p>{schedule.source}{schedule.target ? ' \u00b7 ' + schedule.target : ''}</p>
    </section>}
    {pipeline.unreadFiles.length > 0 && <section className="reading-block"><h2>Not read</h2>
      <ul>{pipeline.unreadFiles.map(file => <li key={file} className="location">{file}</li>)}</ul></section>}
  </>
}
