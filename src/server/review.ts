import type { IncomingMessage } from 'node:http'
import { dirname,resolve } from 'node:path'
import { reviewProject } from '../review/index.js'
import { reviewStore } from '../store/review.js'
import { canonical,overlaps } from '../store/files.js'
import { safeText } from '../store/records.js'
import { HttpError,readBody } from './request.js'
import type { Snapshot } from './scan.js'

export async function reviewRoute(req: IncomingMessage, accept: boolean, snapshot: Snapshot|undefined, prefs: string) {
  if (!snapshot) throw new HttpError(409,'Open a project first.')
  const review=reviewProject(snapshot.project.facts), project=snapshot.project.library?.id
  if (!project) {
    if (accept) throw new HttpError(409,'Project storage is unavailable.')
    return {review,accepted:{}}
  }
  if (!snapshot.project.readOnly && overlaps(snapshot.root,await canonical(dirname(resolve(prefs))))) throw new HttpError(409,'Review storage must be outside the project.')
  const store=reviewStore(prefs,project)
  if (accept) {
    const body=await readBody(req) as {id?:unknown;note?:unknown;project?:unknown}|null
    if (body?.project!==project) throw new HttpError(409,'Reopen this review before accepting.')
    if (typeof body.id!=='string' || !review.findings.some(f=>f.id===body.id)) throw new HttpError(409,'This finding is absent from the current scan.')
    const note=body.note ?? ''
    if (typeof note!=='string' || note.length>2000 || !safeText(note)) throw new HttpError(400,'Use a short note without credentials.')
    await store.accept(body.id,note.trim())
  }
  return {project,review,accepted:await store.accepted(review.findings.map(f=>f.id))}
}
