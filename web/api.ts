import type { Bootstrap } from '../src/shared/local.js'

export const bootstrap: Bootstrap = JSON.parse(document.getElementById('pabalu-data')!.textContent!)
const sessionKey = 'pabalu-token'

function sessionToken() {
  if (bootstrap.mode !== 'local') return ''
  const fragment = new URLSearchParams(location.hash.slice(1)).get('token')
  if (fragment) {
    history.replaceState(history.state, '', location.pathname + location.search)
    if (/^[a-f0-9]{64}$/.test(fragment)) {
      try { sessionStorage.setItem(sessionKey, fragment) } catch { /* private storage may be disabled */ }
      return fragment
    }
  }
  try { return sessionStorage.getItem(sessionKey) ?? '' } catch { return '' }
}

const token = sessionToken()
export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}
async function request(path: string, body?: unknown, signal?: AbortSignal, workspace?: string) {
  if (!token) throw new Error('Open the URL printed by the CLI to unlock this session.')
  let response: Response
  try {
    response = await fetch('/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + token, ...(workspace && { 'X-Pabalu-Workspace': workspace }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store', signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error('The local server is offline. Keep the CLI running and reopen its URL.')
  }
  if (!response.ok) {
    const data = await response.json()
    throw new ApiError(response.status, data.message ?? 'The request could not be completed.')
  }
  return response
}

export async function api<T>(path: string, body?: unknown, signal?: AbortSignal, workspace?: string): Promise<T> {
  return (await request(path, body, signal, workspace)).json() as Promise<T>
}

/** Holds a connection while this page is open, so the app can quit when its window closes. */
export function stayConnected(signal: AbortSignal) {
  void (async () => {
    while (!signal.aborted) {
      try {
        const reader = (await request('alive', undefined, signal)).body!.getReader()
        while (!(await reader.read()).done) { /* heartbeat */ }
      } catch { /* the server restarted or stopped */ }
      if (!signal.aborted) await new Promise(resolve => setTimeout(resolve, 2000))
    }
  })()
}

export async function downloadExport() {
  const url = URL.createObjectURL(await (await request('export')).blob())
  const link = document.createElement('a')
  link.href = url
  link.download = 'pabalu.html'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
