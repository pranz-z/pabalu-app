export interface Repository { owner: string; repo: string; ref?: string }
export type GitHubFetch = typeof fetch

export class GitHubError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}
export const tooLarge = () => new GitHubError('This GitHub archive is too large. Choose a smaller repository or ref.', 413)

export function parseRepository(input: string): Repository {
  const bad = () => new GitHubError('Use a GitHub repository URL such as github.com/owner/repo or github.com/owner/repo/tree/main.')
  const value = input.trim()
  if (value.length > 4096 || /[\u0000-\u0020\u007f\\?#]/.test(value)) throw bad()
  const match = /^(?:https:\/\/)?github\.com\/([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)\/([a-z\d_.-]{1,104})(?:\/tree\/(.+))?$/i.exec(value)
  if (!match) throw bad()
  const [, owner, path, rawRef] = match
  const repo = path.replace(/\.git$/i, '')
  if (!repo || repo.length > 100 || repo === '.' || repo === '..') throw bad()
  if (!rawRef) return { owner, repo }
  let ref: string
  try { ref = decodeURIComponent(rawRef) } catch { throw bad() }
  if (!ref || ref.length > 1024 || /[\u0000-\u0020\u007f~^:?*\[\\%#]/.test(ref) ||
      ref.includes('..') || ref.includes('@{') || ref === '@' || ref.endsWith('.') ||
      ref.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) throw bad()
  return { owner, repo, ref }
}

export const repoPath = ({ owner, repo, ref }: Repository) =>
  '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/tarball' + (ref ? '/' + encodeURIComponent(ref) : '')

const apiHost = 'api.github.com'
const apiArchive = /^\/(?:repos\/[^/]+\/[^/]+|repositories\/\d+)\/tarball(?:\/[^/]+)?$/
const codeloadArchive = /^\/[^/]+\/[^/]+\/(?:legacy\.)?tar\.gz(?:\/.+)?$/
const oauthPaths = new Set(['/login/device/code', '/login/oauth/access_token'])
const redirects = new Set([301, 302, 303, 307, 308])

export class GitHubNetwork {
  constructor(private readonly fetcher: GitHubFetch) {}

  async request(url: URL, kind: 'oauth' | 'api' | 'archive', options: { signal?: AbortSignal; token?: string; body?: URLSearchParams } = {}) {
    const deadline = AbortSignal.timeout(kind === 'archive' ? 90_000 : 12_000)
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
    const offline = () => new GitHubError('Could not reach GitHub. Check your internet connection and try again.', 503)
    const refused = () => new GitHubError('GitHub returned a download address that cannot be used safely.', 502)
    for (let hop = 0; hop <= 4; hop++) {
      options.signal?.throwIfAborted()
      if (signal.aborted) throw offline()
      const decoded = safeDecode(url.href)
      const allowed = url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
        (!hop || !options.token || (!url.href.includes(options.token) && !decoded?.includes(options.token))) &&
        (kind === 'oauth' ? url.hostname === 'github.com' && oauthPaths.has(url.pathname) && !url.search
          : kind === 'api' ? url.hostname === apiHost
          : url.hostname === apiHost ? apiArchive.test(url.pathname) && !url.search
          : hop > 0 && url.hostname === 'codeload.github.com' && codeloadArchive.test(url.pathname))
      if (!allowed) throw refused()
      const headers = new Headers({ Accept: kind === 'oauth' ? 'application/json' : 'application/vnd.github+json' })
      if (url.hostname === apiHost) {
        headers.set('X-GitHub-Api-Version', '2022-11-28')
        if (!hop && options.token) headers.set('Authorization', 'Bearer ' + options.token)
      }
      let response: Response
      try {
        response = await this.fetcher(url.href, {
          headers, method: options.body ? 'POST' : 'GET', body: options.body, redirect: 'manual', signal,
        })
      } catch {
        options.signal?.throwIfAborted()
        throw offline()
      }
      if (signal.aborted) {
        await discard(response)
        options.signal?.throwIfAborted()
        throw offline()
      }
      if (redirects.has(response.status)) {
        const location = response.headers.get('location')
        await discard(response)
        if (kind !== 'archive' || !location || /[\\\u0000-\u0020\u007f]/.test(location)) throw refused()
        try { url = new URL(location, url) } catch { throw refused() }
        continue
      }
      if (response.status === 429 || (response.status === 403 &&
          (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after') ||
          (kind !== 'oauth' && await rateLimitMessage(response, signal))))) {
        await discard(response)
        throw new GitHubError('GitHub is limiting requests. Wait a while and try again.', 429)
      }
      if (!response.ok && !(kind === 'oauth' && [400, 401, 403, 404, 422].includes(response.status))) {
        await discard(response)
        if (response.status === 404) throw new GitHubError('GitHub could not find that repository or ref. It may be private. Check the URL or sign in with access.', 404)
        if (response.status === 413) throw tooLarge()
        if (response.status === 401 || response.status === 403) throw new GitHubError('GitHub denied access. Sign in again or check the app’s repository access.', response.status)
        if (response.status === 409 && kind === 'archive') throw new GitHubError('This repository has no downloadable commits.', 409)
        throw new GitHubError('GitHub could not complete the request. Try again later.', 502)
      }
      return { response, signal }
    }
    throw refused()
  }

  async json(url: URL, options: { token?: string; body?: URLSearchParams; signal?: AbortSignal }) {
    const { response, signal } = await this.request(url, options.body ? 'oauth' : 'api', options)
    try {
      const chunks: Uint8Array[] = []
      let bytes = 0
      for await (const chunk of responseChunks(response, signal)) {
        bytes += chunk.length
        if (bytes > 4_000_000) throw new Error()
        chunks.push(chunk)
      }
      return { data: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown, link: response.headers.get('link') }
    } catch {
      options.signal?.throwIfAborted()
      throw new GitHubError('GitHub returned an unreadable response. Try again.', 502)
    }
  }
}

async function rateLimitMessage(response: Response, signal: AbortSignal) {
  const decoder = new TextDecoder()
  let text = ''
  try {
    for await (const chunk of responseChunks(response, signal)) {
      text += decoder.decode(chunk.subarray(0, 4096 - text.length), { stream: true })
      if (text.length >= 4096 || chunk.length > 4096) break
    }
    return /\brate limit\b/i.test(text)
  } catch { return false }
}

function safeDecode(value: string) {
  try { return decodeURIComponent(value) } catch { return undefined }
}

export async function discard(response: Response) {
  await response.body?.cancel().catch(() => {})
}

export async function* responseChunks(response: Response, signal: AbortSignal) {
  if (!response.body) return
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const result = await reader.read()
      signal.throwIfAborted()
      if (result.done) break
      yield result.value
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
