import { ScanConstellation } from './ScanConstellation.js'
import type { ScanStatus } from '../src/shared/local.js'

/** The scanner's own phases, in order. The message the server reports says which one is running. */
const stages = [
  { id: 'files', label: 'Find project files', match: /^(Opening|Downloading|Finding)/ },
  { id: 'trace', label: 'Trace features and database effects', match: /^Tracing/ },
] as const

export function ScanScreen({ scan, busy, onCancel, onPick, retry }: {
  scan: Extract<ScanStatus, { phase: 'scanning' }>; busy: boolean; onCancel: () => void; onPick: () => void; retry?: () => void
}) {
  const current = Math.max(0, stages.findIndex(stage => stage.match.test(scan.message)))
  const known = scan.progress && scan.progress.total > 0 ? scan.progress : undefined
  return <main className="setup scanning scan-screen">
    <ScanConstellation traced={scan.progress?.traced} total={scan.progress?.total} />
    <h1>{scan.message === 'Opening project...' ? 'Opening project' : 'Mapping your project'}</h1>
    <p role="status" aria-live="polite">{scan.message}{known && <strong> · {known.traced} of {known.total} features traced</strong>}</p>
    <ol className="scan-stages" aria-label="Scan stages">
      {stages.map((stage, index) => <li key={stage.id} data-state={index < current ? 'done' : index === current ? 'current' : 'next'}
        aria-current={index === current ? 'step' : undefined}><span aria-hidden="true" />{stage.label}</li>)}
    </ol>
    <div className="button-row">
      <button className="explain" disabled={busy} onClick={onCancel}>Cancel scan</button>
      <button onClick={onPick}>Open a different project</button>
    </div>
    <p className="muted scan-note">Each star is a feature Pabalu finds in your code. When the scan ends, the stars settle into the Pabalu mark.</p>
    {retry && <button onClick={retry}>Retry connection</button>}
  </main>
}
