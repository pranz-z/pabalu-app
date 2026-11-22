import { useEffect, useState } from 'react'
import { githubLoginUnavailable, githubRevoke, githubVerification, type GitHubLogin, type GitHubRepository } from '../src/shared/github.js'
import { api } from './api.js'

export function GitHubAccess({ configured, onSignedIn, onRepo, disabled }: {
  configured: boolean; onSignedIn?: () => void; onRepo?: (name: string) => void; disabled?: boolean
}) {
  const [state, setState] = useState<GitHubLogin>({ phase: 'guest' })
  const [repos, setRepos] = useState<GitHubRepository[]>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [showRevoke, setShowRevoke] = useState(false)

  useEffect(() => {
    if (state.phase !== 'pending') return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void api<GitHubLogin>('github/login', { action: 'poll' }, controller.signal).then(next => {
        if (!controller.signal.aborted) setState(next)
      }, error => {
        if (!controller.signal.aborted) setState({ phase: 'guest', message: (error as Error).message })
      })
    }, state.retryAfter)
    return () => { clearTimeout(timer); controller.abort() }
  }, [state])

  useEffect(() => {
    if (state.phase === 'signed-in' && onSignedIn) onSignedIn()
  }, [state, onSignedIn])

  async function action(action: 'begin' | 'logout' | 'cancel') {
    if (!configured) { setMessage(githubLoginUnavailable); return }
    setBusy(true)
    setMessage('')
    setRepos(undefined)
    if (action !== 'begin') setState({ phase: 'guest' })
    if (action === 'logout') setShowRevoke(true)
    try { setState(await api<GitHubLogin>('github/login', { action })) }
    catch (error) { setMessage((error as Error).message) }
    finally { setBusy(false) }
  }

  async function list() {
    if (!configured) { setMessage(githubLoginUnavailable); return }
    setBusy(true)
    setMessage('')
    try {
      setRepos(await api<GitHubRepository[]>('github/repositories', {}))
      setState({ phase: 'signed-in' })
    } catch (error) { setMessage((error as Error).message) }
    finally { setBusy(false) }
  }

  const locked = busy || disabled
  return <div className="github-access">
    <div className="button-row">
      {onRepo && <button type="button" disabled={locked || state.phase === 'pending'} onClick={() => void list()}>My repos</button>}
      {state.phase === 'guest' && <button type="button" disabled={locked} onClick={() => void action('begin')}>Log in with GitHub</button>}
      {onRepo && configured && state.phase !== 'pending' && <button type="button" disabled={locked} onClick={() => void action('logout')}>Log out of GitHub</button>}
    </div>
    {state.phase === 'pending' && <div className="github-device">
      <p><a href={githubVerification} target="_blank" rel="noreferrer">Open GitHub to enter this code</a> <strong><code>{state.code}</code></strong></p>
      <p role="status">{state.message ?? 'Waiting for you to approve sign-in on GitHub.'}</p>
      <button type="button" disabled={locked} onClick={() => void action('cancel')}>Cancel GitHub sign-in</button>
    </div>}
    {state.phase === 'signed-in' && <p role="status">Signed in to GitHub.{onRepo && !repos ? ' Select My repos to load your repositories.' : ''}</p>}
    {state.phase === 'guest' && state.message && <p role="status">{state.message}</p>}
    {busy && <p role="status">Contacting GitHub…</p>}
    {message && <p role="status">{message}</p>}
    {showRevoke && <p><a href={githubRevoke} target="_blank" rel="noreferrer">Revoke access on GitHub</a></p>}
    {onRepo && repos && (repos.length ? <ul className="github-repos" aria-label="GitHub repositories">
      {repos.map(repo => <li key={repo.name}>
        <button type="button" disabled={locked} onClick={() => onRepo(repo.name)}>{repo.name}{repo.private ? ' (private)' : ''}</button>
      </li>)}
    </ul> : <p>The GitHub App has access to no repositories for this account.</p>)}
  </div>
}
