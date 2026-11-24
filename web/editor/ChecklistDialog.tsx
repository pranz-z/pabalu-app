import { useState } from 'react'
import type { Change } from '../../src/changes/operations.js'
import { checklist } from './checklist.js'

/** The planned changes as a to-do list, to copy or download. */
export function ChecklistDialog({ changes, onClose }: { changes: Change[]; onClose(): void }) {
  const text = checklist(changes)
  const [copied, setCopied] = useState('')
  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied('Copied.') } catch { setCopied('Select the text and copy it.') }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'pabalu-checklist.md'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <div className="editor-dialog-backdrop" role="presentation" onKeyDown={event => { if (event.key === 'Escape') onClose() }}>
    <div className="editor-dialog" role="dialog" aria-modal="true" aria-label="Checklist of planned changes">
      <h2>Checklist</h2>
      <p className="muted">Planned changes as a to-do list. It ticks itself as the code matches, and says so when a change you marked done is not in the code.</p>
      <textarea readOnly value={text} rows={14} aria-label="Checklist text" />
      <div className="button-row">
        <button type="button" className="primary" onClick={() => void copy()}>Copy</button>
        <button type="button" onClick={download}>Download</button>
        <button type="button" onClick={onClose}>Close</button>
      </div>
      <p role="status">{copied}</p>
    </div>
  </div>
}
