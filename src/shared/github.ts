export const githubLoginUnavailable = "GitHub login isn't configured. Continue as a guest to open public repositories or local folders."
export const githubKeychainUnavailable = 'The OS keychain is unavailable. Continue as a guest to open public repositories or local folders.'
export const githubVerification = 'https://github.com/login/device'
export const githubRevoke = 'https://github.com/settings/apps/authorizations'

export type GitHubLogin =
  | { phase: 'guest'; message?: string }
  | { phase: 'pending'; code: string; retryAfter: number; message?: string }
  | { phase: 'signed-in' }

export interface GitHubRepository {
  name: string
  private: boolean
}
