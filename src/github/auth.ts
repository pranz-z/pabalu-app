import { githubKeychainUnavailable, githubLoginUnavailable, type GitHubLogin } from '../shared/github.js'
import { GitHubError, GitHubNetwork, object } from './network.js'

export interface CredentialStore {
  read(): Promise<string | null>
  write(value: string): Promise<void>
  remove(): Promise<void>
}

export function keychain(clientId: string): CredentialStore {
  const entry = async () => {
    const { AsyncEntry } = await import('@napi-rs/keyring')
    return new AsyncEntry('codebase-explainer', clientId, { linux: { store: 'secret-service' } })
  }
  return {
    read: async () => (await entry()).getPassword(AbortSignal.timeout(5000)),
    write: async value => (await entry()).setPassword(value, AbortSignal.timeout(5000)),
    remove: async () => { await (await entry()).deleteCredential(AbortSignal.timeout(5000)) },
  }
}

interface Tokens { access: string; expires?: number; refresh?: string; refreshExpires?: number }
interface Pending { device: string; user: string; expires: number; interval: number; next: number }
const tokenString = (value: unknown): value is string => typeof value === 'string' && /^[a-z\d_.-]{1,2048}$/i.test(value)
const seconds = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 366 * 86400 ? value * 1000 : undefined
const guest = (message?: string): GitHubLogin => ({ phase: 'guest', ...(message && { message }) })
const expired = 'The GitHub sign-in code expired. Start sign-in again.'
const signInAgain = 'Your GitHub sign-in expired. Sign in again to access private repositories.'
const loginErrors: Record<string, string> = {
  access_denied: 'GitHub sign-in was declined. You can continue as a guest.',
  expired_token: expired,
  incorrect_device_code: 'GitHub rejected the sign-in code. Start sign-in again.',
  incorrect_client_credentials: 'GitHub rejected the configured app. Check the GitHub App client ID.',
  device_flow_disabled: 'Device sign-in is disabled in the configured GitHub App.',
  unsupported_grant_type: 'GitHub did not accept the app’s sign-in request.',
  unverified_user_email: 'Verify your email on GitHub, then start sign-in again.',
}
const loginFailure = (error: unknown) => typeof error === 'string' && Object.hasOwn(loginErrors, error)
  ? loginErrors[error] : 'GitHub could not complete sign-in. Try again.'

export class GitHubAuth {
  private pending?: Pending
  private queue: Promise<unknown> = Promise.resolve()
  private keychainFailed = false
  private readonly lifetime = new AbortController()
  private readonly credentials: CredentialStore

  constructor(private readonly network: GitHubNetwork, private readonly clientId: string | undefined,
    credentials: CredentialStore | undefined, private readonly now: () => number) {
    this.credentials = credentials ?? keychain(clientId ?? '')
  }

  private serial<T>(action: () => Promise<T>) {
    const result = this.queue.then(() => {
      this.lifetime.signal.throwIfAborted()
      return action()
    })
    this.queue = result.catch(() => {})
    return result
  }

  close() { this.lifetime.abort(); this.pending = undefined }
  settled() { return this.queue }

  private async store<T>(action: (store: CredentialStore) => Promise<T>) {
    try { return await action(this.credentials) }
    catch {
      this.keychainFailed = true
      throw new GitHubError(githubKeychainUnavailable, 503)
    }
  }

  private async read(): Promise<Tokens | undefined> {
    const raw = await this.store(store => store.read())
    if (!raw) return
    try {
      const data = object(JSON.parse(raw))
      if (tokenString(data.access) && (data.expires === undefined || Number.isSafeInteger(data.expires)) &&
          (data.refresh === undefined || tokenString(data.refresh)) && (data.refreshExpires === undefined || Number.isSafeInteger(data.refreshExpires))) {
        return data as unknown as Tokens
      }
    } catch { /* Treat invalid stored data as an expired sign-in. */ }
    await this.store(store => store.remove())
  }

  private async exchange(path: '/login/device/code' | '/login/oauth/access_token', values: Record<string, string>) {
    const { data } = await this.network.json(new URL(path, 'https://github.com'), {
      body: new URLSearchParams({ client_id: this.clientId!, ...values }), signal: this.lifetime.signal,
    })
    return object(data)
  }

  private async save(data: Record<string, unknown>) {
    const accessTtl = seconds(data.expires_in)
    const refreshTtl = seconds(data.refresh_token_expires_in)
    if (!tokenString(data.access_token) || data.error ||
      (data.expires_in !== undefined && !accessTtl) ||
      (data.refresh_token !== undefined && !tokenString(data.refresh_token)) ||
      (data.refresh_token_expires_in !== undefined && !refreshTtl) ||
      (data.token_type !== undefined && (typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer'))) return
    this.lifetime.signal.throwIfAborted()
    const now = this.now()
    const tokens: Tokens = { access: data.access_token, expires: accessTtl && now + accessTtl,
      refresh: typeof data.refresh_token === 'string' ? data.refresh_token : undefined, refreshExpires: refreshTtl && now + refreshTtl }
    await this.store(store => store.write(JSON.stringify(tokens)))
    return tokens.access
  }

  private waiting(pending: Pending, message?: string): GitHubLogin {
    return { phase: 'pending', code: pending.user, retryAfter: Math.max(1, Math.min(pending.next, pending.expires) - this.now()),
      ...(message && { message }) }
  }

  begin(): Promise<GitHubLogin> {
    return this.serial(async () => {
      if (!this.clientId) return guest(githubLoginUnavailable)
      if (this.pending && this.now() < this.pending.expires) return this.waiting(this.pending)
      this.pending = undefined
      this.keychainFailed = false
      try {
        if (await this.currentToken(false)) return { phase: 'signed-in' }
        if (this.keychainFailed) return guest(githubKeychainUnavailable)
        const data = await this.exchange('/login/device/code', {})
        const ttl = seconds(data.expires_in)
        const interval = data.interval === undefined ? 5000 : seconds(data.interval)
        if (data.error || !tokenString(data.device_code) || typeof data.user_code !== 'string' ||
          !/^[A-Z\d-]{4,16}$/.test(data.user_code) || !ttl || !interval) return guest(loginFailure(data.error))
        const now = this.now()
        this.pending = { device: data.device_code, user: data.user_code, expires: now + ttl, interval, next: now + interval }
        return this.waiting(this.pending)
      } catch (error) {
        if (error instanceof GitHubError) return guest(error.message)
        throw error
      }
    })
  }

  poll(): Promise<GitHubLogin> {
    return this.serial(async () => {
      const pending = this.pending
      if (!pending) return guest(this.clientId ? undefined : githubLoginUnavailable)
      if (this.now() >= pending.expires) { this.pending = undefined; return guest(expired) }
      if (this.now() < pending.next) return this.waiting(pending)
      pending.next = this.now() + pending.interval
      let data: Record<string, unknown>
      try {
        data = await this.exchange('/login/oauth/access_token', {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: pending.device,
        })
      } catch (error) {
        if (error instanceof GitHubError && [429, 503].includes(error.status)) {
          pending.interval += 5000
          pending.next = this.now() + pending.interval
          return this.waiting(pending, error.message)
        }
        this.pending = undefined
        if (error instanceof GitHubError) return guest(error.message)
        throw error
      }
      if (data.error === 'authorization_pending' || data.error === 'slow_down') {
        const interval = seconds(data.interval) ?? 0
        pending.interval = Math.max(pending.interval + (data.error === 'slow_down' ? 5000 : 0), interval)
        pending.next = this.now() + pending.interval
        return this.waiting(pending)
      }
      this.pending = undefined
      try {
        return await this.save(data) ? { phase: 'signed-in' } : guest(loginFailure(data.error))
      } catch (error) {
        if (error instanceof GitHubError) return guest(error.message)
        throw error
      }
    })
  }

  cancel() {
    return this.serial(async () => { this.pending = undefined; return guest() })
  }

  logout() {
    return this.serial(async () => {
      this.pending = undefined
      if (this.clientId) await this.store(store => store.remove())
      this.keychainFailed = false
      return guest('Signed out of GitHub on this device.')
    })
  }

  token(required = true, unauthorized?: string) {
    return this.serial(() => this.currentToken(required, unauthorized))
  }

  private async currentToken(required: boolean, unauthorized?: string) {
    if (!this.clientId) {
      if (required) throw new GitHubError(githubLoginUnavailable, 401)
      return
    }
    try {
      if (this.keychainFailed) throw new GitHubError(githubKeychainUnavailable, 503)
      const tokens = await this.read()
      if (!tokens) {
        if (required) throw new GitHubError('Sign in with GitHub to see your repositories.', 401)
        return
      }
      if (tokens.access !== unauthorized && (!tokens.expires || this.now() < tokens.expires)) return tokens.access
      if (tokens.refresh && (!tokens.refreshExpires || this.now() < tokens.refreshExpires)) {
        const data = await this.exchange('/login/oauth/access_token', { grant_type: 'refresh_token', refresh_token: tokens.refresh })
        const updated = await this.save(data)
        if (updated) return updated
        if (!['bad_refresh_token', 'invalid_grant', 'expired_token'].includes(String(data.error))) {
          throw new GitHubError('GitHub could not refresh sign-in. Try again or sign out and sign in again.', 502)
        }
      }
      await this.store(store => store.remove())
      if (required) throw new GitHubError(signInAgain, 401)
    } catch (error) {
      if (!required && this.keychainFailed) return
      throw error
    }
  }
}
