import type { ProjectFacts } from '../shared/index.js'
import { findingId, type CheckId, type Evidence, type Finding } from './types.js'

const hostProvided = new Set(['NODE_ENV','VERCEL','VERCEL_ENV','VERCEL_URL','VERCEL_GIT_COMMIT_SHA','CI','PORT','NEXT_RUNTIME'])
const publicByDesign = new Set(['NEXT_PUBLIC_SUPABASE_ANON_KEY','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY','NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY','NEXT_PUBLIC_POSTHOG_KEY','NEXT_PUBLIC_RECAPTCHA_SITE_KEY','NEXT_PUBLIC_GOOGLE_MAPS_API_KEY'])

export function projectFindings(facts: ProjectFacts) {
  const findings: Finding[] = []
  function add(check: CheckId,key: string,title: string,explanation: string,mightBeFine: string,evidence: Evidence[]) {
    if (evidence.length) findings.push({ id:findingId(check,key,evidence[0]),check,title,explanation,mightBeFine,evidence })
  }
  for (const r of facts.possibleRelations) {
    add('unenforced-link',r.from+'.'+r.field,'Check '+r.from+'.'+r.field,
      'This field resembles a link to '+r.to+' without a declared database relation.',
      'Soft deletes or polymorphic records may need a loose link.',[{file:r.file,line:r.line,model:r.from,field:r.field}])
  }
  for (const v of facts.infrastructure?.variables ?? []) {
    const evidence: Evidence[] = v.files.filter(file=>!/(^|\/)\.env[^/]*$/.test(file)).sort().map(file=>({file,line:1,fileStart:true,variable:v.name}))
    if (v.read && !v.listed && !hostProvided.has(v.name)) add('variable-not-listed',v.name,'Check setup for '+v.name,
      'Code reads this variable and the scan found no example entry.','The host or separate deployment documentation may provide it.',evidence)
    if ((v.public || v.name.startsWith('NEXT_PUBLIC_')) && /SECRET|PRIVATE|PASSWORD|_KEY$|_TOKEN$/i.test(v.name) && !publicByDesign.has(v.name)) {
      add('public-variable-looks-secret',v.name,'Check the public variable '+v.name,'Its name suggests a credential and its scope is public.',
        'The service may intentionally provide this as a public key.',evidence)
    }
  }
  const p = facts.pipeline, script = p?.scripts.find(s=>s.name==='test')
  if (p && script && !script.runBy.length && p.workflows.every(w=>w.readable)) {
    add('ci-skips-tests','test','Check how CI runs tests','A package test script exists. No recorded workflow step directly invokes it.',
      'Another CI service or a wrapper script may run tests.',[{file:'package.json',line:1,fileStart:true,script:'test'},
        ...p.workflows.map(w=>({file:w.file,line:1,fileStart:true as const}))])
  }
  return findings
}
