import type { Review } from './types.js'

function plain(text: string) {
  return text.replace(/[\r\n]/g,' ').replace(/[\\`*_{}\[\]()<>#!|]/g,'\\$&')
}

export function reviewMarkdown(review: Review) {
  const lines = ['# Structure check','','Outside scope: '+review.notChecked.join(', ')+'.','Partially read features: '+review.partiallyRead+'.']
  for (const note of review.notes) lines.push('',plain(note))
  let section = ''
  for (const finding of review.findings) {
    if (section !== finding.check) { section=finding.check; lines.push('','## '+section) }
    lines.push('','### '+plain(finding.title),'',plain(finding.explanation),'','Might be fine if: '+plain(finding.mightBeFine),'')
    for (const e of finding.evidence) {
      const link = './'+e.file.split('/').map(s=>encodeURIComponent(s).replace(/\(/g,'%28').replace(/\)/g,'%29')).join('/')+'#L'+e.line
      lines.push('- '+(finding.grouped && e.feature ? plain(e.feature)+' — ' : '')+'['+plain(e.file)+':'+e.line+']('+link+')'+(e.fileStart?' (start of file; exact line unavailable)':''))
    }
  }
  if (!review.findings.length) lines.push('','No findings.')
  return lines.join('\n')+'\n'
}
