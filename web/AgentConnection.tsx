import { useState } from 'react'
import { Plug } from 'lucide-react'
import { desktop } from './desktop.js'

export function AgentConnection({ projectId }: { projectId?: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const connectAgent = desktop?.connectAgent
  if (!connectAgent) return null
  const connect = async () => {
    setBusy(true)
    setError('')
    try { await connectAgent(projectId) }
    catch { setError('Could not open MCP setup. Try again.') }
    finally { setBusy(false) }
  }
  return <section className="full-panel agent-connection" aria-label="Agent connections">
    <h2>Connections</h2>
    <p>Give your AI agent access to Pabalu’s diagrams and planned changes for a local project.</p>
    <button type="button" onClick={connect} disabled={busy}><Plug aria-hidden /> Connect MCP server</button>
    {error && <p role="alert" className="warning">{error}</p>}
  </section>
}
