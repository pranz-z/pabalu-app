import { useEffect, useRef, useState } from 'react'
import type { McpStatus } from '../src/shared/local.js'
import { api } from './api.js'

const pollMs = 3000
const folderName = (path: string) => path.split(String.fromCharCode(92)).join('/').split('/').filter(Boolean).pop() ?? path

/** Pabalu can only see a running MCP connection, never what the agent does with it. */
export function ConnectAgent({ onClose }: { onClose(): void }) {
  const [status, setStatus] = useState<McpStatus>()
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    let stopped = false
    const check = () => api<McpStatus>('mcp').then(next => { if (!stopped) { setStatus(next); setError('') } },
      failure => { if (!stopped) setError((failure as Error).message) })
    void check()
    const timer = setInterval(() => void check(), pollMs)
    close.current?.focus()
    // The focused control can disappear when the status changes, so Escape is heard on the whole page.
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', escape)
    return () => { stopped = true; clearInterval(timer); window.removeEventListener('keydown', escape) }
  }, [])

  const snippet = status && JSON.stringify({ mcpServers: { pabalu: status.config } }, null, 2)
  async function copy() {
    if (!snippet) return
    try { await navigator.clipboard.writeText(snippet); setCopied('Copied. Paste it into your agent\u2019s MCP settings.') }
    catch { setCopied('Select the text and copy it.') }
  }
  const panel = snippet && <>
    <p className="muted">Paste this into your agent&rsquo;s MCP settings, for example the <code>mcpServers</code> section of <code>claude_desktop_config.json</code> or a project <code>.mcp.json</code>, then reload the agent.
      {status.pinned ? ' It reads the project that is open now.' : ' It reads the folder your agent is started in. Open a local project first to pin it to that project.'} It is specific to this computer.</p>
    <textarea readOnly rows={Math.min(14, snippet.split('\n').length + 1)} value={snippet} aria-label="MCP configuration" spellCheck={false} />
    <div className="button-row"><button type="button" className="primary" onClick={() => void copy()}>Copy</button></div>
    <p role="status">{copied}</p>
  </>

  return <div className="editor-dialog-backdrop" role="presentation">
    <div className="editor-dialog connect-agent" role="dialog" aria-modal="true" aria-label="Connect an AI agent">
      <h2>Connect an AI agent</h2>
      {error && <p className="warning" role="alert">Pabalu could not check for a connection. {error}</p>}
      {!status && !error && <p role="status">Checking for a connected agent…</p>}
      {status && (status.connected.length ? <>
        <h3>Connected</h3>
        <ul className="connected-agents">{status.connected.map(agent => <li key={agent.client + agent.root + agent.since}>
          <strong>{agent.client}</strong>{agent.version && ' ' + agent.version}
          <small> reads <span title={agent.root}>{folderName(agent.root)}</span> · since {new Date(agent.since).toLocaleTimeString()}</small></li>)}</ul>
        <p className="muted">Pabalu sees that this agent started its connection and shows the name it gave. It cannot see what the agent is doing.</p>
        <details><summary>Connect another agent</summary>{panel}</details>
      </> : <>
        <h3>No agent connected</h3>
        <p>Pabalu does not see an agent connected right now. This stays accurate only while the page is open and an agent has Pabalu running.</p>
        {panel}
      </>)}
      <div className="button-row"><button type="button" ref={close} onClick={onClose}>Close</button></div>
    </div>
  </div>
}
