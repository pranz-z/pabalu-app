import { countOf } from '../src/explain/index.js'
import type { ProjectView } from '../src/shared/local.js'
import type { ProjectChoice } from './Onboarding.js'

export function NotAnApp({ project, busy, onChoose, onOpenProject }: {
  project: ProjectView; busy: boolean; onChoose: (choice: ProjectChoice) => void; onOpenProject: () => void
}) {
  const apps = project.folder?.apps ?? []
  return <main className="setup">
    <h1>{project.name} {apps.length ? "isn't an app itself" : "isn't an app Pabalu can read"}</h1>
    <p>Open the root of a Next.js App Router project, a React Native project or a Laravel project with <code>composer.json</code>.</p>
    {apps.length > 0 && <>
      <p>{apps.length === 1 ? 'It found one app inside this folder:' : 'It found apps inside this folder:'}</p>
      <ul className="found-apps">{apps.map(path => <li key={path}>
        <code>{path}</code>
        {project.readOnly ? <span className="muted">Clone the repository, then open this folder.</span>
          : <button className="primary" disabled={busy} onClick={() => onChoose({ choice: 'nested', path })}>Open {path}</button>}
      </li>)}</ul>
    </>}
    {!apps.length && !project.readOnly && <section className="ai-gaps">
      <h2>Ask your agent to read it</h2>
      <p>Pabalu found {project.facts.features.length ? countOf(project.facts.features.length, 'feature') + ' and ' : ''}{countOf(project.facts.unparsedFiles?.length ?? 0, 'file')} it can't parse.
        If your coding agent is connected (File &gt; Connect AI Agent), paste this into it:</p>
      <p><code>read the rest of my app with Pabalu</code></p>
      <p className="muted">Pabalu draws what your agent reports and labels every part AI-read. It checks only that the code your agent cites exists. Nothing runs by itself. When your agent is done, open this folder again.</p>
    </section>}
    <div className="button-row">
      <button disabled={busy} onClick={onOpenProject}>Open a different project</button>
      <button disabled={busy} onClick={() => onChoose({ choice: 'sample' })}>Explore Pabalu itself</button>
    </div>
  </main>
}
