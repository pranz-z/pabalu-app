import type { GitHubRepository } from '../shared/github.js'
import { withExtractedArchive } from './archive.js'
import { GitHubAuth, type CredentialStore } from './auth.js'
import { GitHubError, GitHubNetwork, object, parseRepository, repoPath, type GitHubFetch, type Repository } from './network.js'

interface Options {
  clientId?: string
  credentials?: CredentialStore
  fetch?: GitHubFetch
  now?: () => number
}

const api = 'https://api.github.com'

export class GitHub {
  readonly configured: boolean
  private readonly network: GitHubNetwork
  private readonly auth: GitHubAuth

  constructor(options: Options = {}) {
    const clientId = options.clientId?.trim()
    this.configured = Boolean(clientId)
    this.network = new GitHubNetwork(options.fetch ?? globalThis.fetch)
    this.auth = new GitHubAuth(this.network, clientId, options.credentials, options.now ?? Date.now)
  }

  begin() { return this.auth.begin() }
  poll() { return this.auth.poll() }
  cancel() { return this.auth.cancel() }
  logout() { return this.auth.logout() }
  token(required = true) { return this.auth.token(required) }
  close() { this.auth.close(); return this.auth.settled() }

  private async authorized<T>(token: string, request: (token: string) => Promise<T>) {
    try { return await request(token) }
    catch (error) {
      if (!(error instanceof GitHubError) || error.status !== 401) throw error
      const refreshed = (await this.auth.token(true, token))!
      return request(refreshed)
    }
  }

  private async *pages(path: string, key: string, token: string, signal?: AbortSignal) {
    for (let page = 1; page <= 100; page++) {
      const url = new URL(path, api)
      url.search = new URLSearchParams({ per_page: '100', page: String(page) }).toString()
      const { data, link } = await this.network.json(url, { token, signal })
      const entries = object(data)[key]
      if (!Array.isArray(entries) || entries.length > 100) throw new GitHubError('GitHub returned an unreadable repository list.', 502)
      yield* entries
      if (!link || !/;\s*rel="next"/.test(link)) return
    }
    throw new GitHubError('The GitHub repository list is too large to show. Open a repository by URL.', 413)
  }

  async repositories(signal?: AbortSignal): Promise<GitHubRepository[]> {
    return this.authorized((await this.token())!, token => this.listRepositories(token, signal))
  }

  private async listRepositories(token: string, signal?: AbortSignal) {
    const repositories = new Map<string, GitHubRepository>()
    let installations = 0
    for await (const entry of this.pages('/user/installations', 'installations', token, signal)) {
      const id = object(entry).id
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new GitHubError('GitHub returned an unreadable installation list.', 502)
      if (++installations > 100) throw new GitHubError('There are too many GitHub installations to list. Open a repository by URL.', 413)
      for await (const entry of this.pages('/user/installations/' + id + '/repositories', 'repositories', token, signal)) {
        const { full_name: name, private: isPrivate } = object(entry)
        if (typeof name !== 'string' || typeof isPrivate !== 'boolean' || name.includes(token)) continue
        try {
          const parsed = parseRepository('github.com/' + name)
          if (parsed.ref) continue
        } catch { continue }
        repositories.set(name.toLowerCase(), { name, private: isPrivate })
        if (repositories.size > 10_000) throw new GitHubError('The GitHub repository list is too large to show. Open a repository by URL.', 413)
      }
    }
    return [...repositories.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  async open<T>(repo: Repository, signIn: boolean, signal: AbortSignal | undefined, use: (root: string) => Promise<T>) {
    const url = new URL(repoPath(repo), api)
    if (signIn) {
      const result = await this.authorized((await this.token())!, token => this.network.request(url, 'archive', { signal, token }))
      return withExtractedArchive(result.response, result.signal, use)
    }
    const result = await this.network.request(url, 'archive', { signal }).catch(async error => {
      if (!(error instanceof GitHubError) || error.status !== 404) throw error
      const token = await this.token(false)
      if (!token) throw error
      return this.authorized(token, updated => this.network.request(url, 'archive', { signal, token: updated }))
    })
    return withExtractedArchive(result.response, result.signal, use)
  }

  async withArchive<T>(repo: Repository, token: string | undefined, signal: AbortSignal | undefined, use: (root: string) => Promise<T>) {
    const result = await this.network.request(new URL(repoPath(repo), api), 'archive', { token, signal })
    return withExtractedArchive(result.response, result.signal, use)
  }
}

export function configuredGitHub() {
  return new GitHub({ clientId: process.env.CODEBASE_EXPLAINER_GITHUB_CLIENT_ID })
}

export function repositoryInput(input: string) {
  return /^(?:[a-z][a-z\d+.-]*:\/\/|(?:www\.)?github\.com(?:[/:\\\\]|$)|git@|\/\/)/i.test(input.trim())
    ? parseRepository(input)
    : undefined
}
