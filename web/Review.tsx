import { useEffect,useMemo,useState } from 'react'
import { reviewProject } from '../src/review/index.js'
import type { Evidence,Finding } from '../src/review/types.js'
import type { ProjectView } from '../src/shared/local.js'
import { api,bootstrap } from './api.js'
import './review.css'

interface Saved {project:string;accepted:Record<string,string>}

export function useReview(project: ProjectView) {
  const report=useMemo(()=>reviewProject(project.facts),[project.facts])
  const id=bootstrap.mode==='local' ? project.library?.id : undefined
  const [saved,setSaved]=useState<Saved>()
  const [error,setError]=useState('')
  useEffect(()=>{
    const abort=new AbortController()
    setSaved(undefined)
    setError('')
    if(id) api<Saved>('review',undefined,abort.signal).then(result=>{
      if(!abort.signal.aborted && result.project===id) setSaved(result)
    }).catch(e=>{if(!abort.signal.aborted) setError(e.message)})
    return ()=>abort.abort()
  },[id,project.facts])
  const accepted=saved?.project===id ? saved?.accepted ?? {} : {}
  async function accept(finding:string,note:string) {
    try {setError(''); setSaved(await api<Saved>('review/accept',{project:id,id:finding,note}))}
    catch(e) {setError(e instanceof Error ? e.message : 'Could not save the note.')}
  }
  return {report,accepted,canAccept:!!id && saved?.project===id,accept,error,
    count:report.findings.filter(f=>f.confidence!=='low' && !Object.hasOwn(accepted,f.id)).length}
}

export function ReviewDocument({state,open}:{state:ReturnType<typeof useReview>;open:(e:Evidence)=>void}) {
  const [notes,setNotes]=useState<Record<string,string>>({})
  const [busy,setBusy]=useState(false)
  const {report,accepted}=state
  const pending=report.findings.filter(f=>!Object.hasOwn(accepted,f.id))
  const rows=pending.filter(f=>f.confidence!=='low')
  const low=pending.filter(f=>f.confidence==='low')
  const reviewed=report.findings.filter(f=>Object.hasOwn(accepted,f.id))
  function row(f:Finding,done:boolean) {
    return <article key={f.id}><h3>{f.title}</h3><p>{f.explanation}</p><p>Might be fine if: {f.mightBeFine}</p>
      {!f.grouped && f.evidence[0].feature && <p className="location">{f.evidence[0].feature}</p>}
      <ul>{f.evidence.map((e,i)=><li key={i}><button onClick={()=>open(e)}>Open</button> {f.grouped && <span>{e.feature} · </span>}<code>{e.file}:{e.line}</code> {e.fileStart && '(start of file; exact line unavailable)'}</li>)}</ul>
      {done ? <p>{accepted[f.id]}</p> : state.canAccept && <div><label>Optional note <input maxLength={2000} value={notes[f.id]??''}
        onChange={event=>setNotes({...notes,[f.id]:event.target.value})}/></label> <button disabled={busy} onClick={async()=>{
          setBusy(true); try {await state.accept(f.id,notes[f.id]??'')} finally {setBusy(false)}
        }}>Accept</button></div>}</article>
  }
  return <section className="review-document" aria-label="Structure check">
    <p>Outside scope: {report.notChecked.join(', ')}. Partially read features: {report.partiallyRead}.</p>
    {state.error && <p role="alert">{state.error}</p>}{report.notes.map(n=><p key={n}>{n}</p>)}
    {!pending.length && <p>No open findings.</p>}
    {[...new Set(rows.map(f=>f.check))].map(check=><section key={check}><h2>{check}</h2>{rows.filter(f=>f.check===check).map(f=>row(f,false))}</section>)}
    {!!low.length && <details><summary>Low-confidence checks ({low.length})</summary><p>These checks are often wrong. Review the cited code before acting.</p>{low.map(f=>row(f,false))}</details>}
    {!!reviewed.length && <details><summary>Accepted ({reviewed.length})</summary>{reviewed.map(f=>row(f,true))}</details>}
  </section>
}
