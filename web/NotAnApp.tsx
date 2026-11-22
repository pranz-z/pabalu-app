import type { ProjectView } from '../src/shared/local.js'
import type { ProjectChoice } from './Onboarding.js'

export function NotAnApp({ project, busy, onChoose, onOpenProject }: {
  project: ProjectView; busy: boolean; onChoose: (choice: ProjectChoice) => void; onOpenProject: () => void
}) {
  const apps = project.folder?.apps ?? []
  return <main className="setup">
    <h1>{project.name} {apps.length ? "isn't an app itself" : "isn't an app Pabalu can read"}</h1>
    <p>Pabalu reads Next.js App Router projects that use Prisma or Supabase. It looks for an <code>app</code> folder, <code>prisma/schema.prisma</code> or <code>supabase/migrations</code> at the top of the folder you open.</p>
    {apps.length > 0 && <>
      <p>{apps.length === 1 ? 'It found one app inside this folder:' : 'It found apps inside this folder:'}</p>
      <ul className="found-apps">{apps.map(path => <li key={path}>
        <code>{path}</code>
        {project.readOnly ? <span className="muted">Clone the repository, then open this folder.</span>
          : <button className="primary" disabled={busy} onClick={() => onChoose({ choice: 'nested', path })}>Open {path}</button>}
      </li>)}</ul>
    </>}
    <div className="button-row">
      <button disabled={busy} onClick={onOpenProject}>Open a different project</button>
      <button disabled={busy} onClick={() => onChoose({ choice: 'sample' })}>Open the sample app</button>
    </div>
  </main>
}
