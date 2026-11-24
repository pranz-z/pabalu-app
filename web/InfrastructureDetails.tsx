import { variablesFor } from '../src/engine/infrastructure/index.js'
import type { InfraEvidence, Infrastructure } from '../src/shared/index.js'
import type { Selection } from './graphs.js'

const flags = (variable: { listed: boolean; read: boolean; public: boolean }) =>
  [variable.listed && variable.read ? 'listed and read' : variable.listed ? 'listed, not read' : 'read, not listed', ...(variable.public ? ['reaches the browser'] : [])].join(', ')

/** What the config says about the selected box, and the names of its variables. Values are never read. */
export function InfrastructureDetails({ infra, selection }: { infra: Infrastructure; selection?: Selection }) {
  const id = selection?.kind === 'infra' ? selection.id : ''
  const item = [...infra.hosting.map(entry => ({ ...entry, id: 'hosting:' + entry.id })), ...infra.database.map(entry => ({ ...entry, id: 'database:' + entry.id })),
    ...infra.services.map(entry => ({ ...entry, id: 'service:' + entry.id }))].find(entry => entry.id === id)
  const evidence: InfraEvidence[] = id === 'app' && infra.middleware ? [{ file: infra.middleware.file, line: infra.middleware.line }] : item?.evidence ?? []
  const variables = id ? variablesFor(infra, id) : []
  const missing = id.endsWith(':none')
  return <>
    {!selection && <p className="muted">Choose a box to see which files it was read from and its variable names. This is what the files say, not what is running.</p>}
    {id && <section className="reading-block">
      <h2>{item?.label ?? (id === 'app' ? 'App' : id === 'browser' ? 'Browser' : id.startsWith('hosting') ? 'Hosting' : id.startsWith('database') ? 'Database' : id)}</h2>
      {missing && <p>No config file in this project says so. Pabalu can only report what the files say.</p>}
      {evidence.length > 0 && <ul>{evidence.map(entry => <li className="location" key={entry.file + entry.line}>{entry.file}:{entry.line}</li>)}</ul>}
      {variables.length > 0 && <><h3>Variable names</h3>
        <ul>{variables.map(variable => <li key={variable.name}><code>{variable.name}</code>: {flags(variable)}</li>)}</ul>
        <p className="muted">Pabalu never reads a value.</p></>}
    </section>}
  </>
}
