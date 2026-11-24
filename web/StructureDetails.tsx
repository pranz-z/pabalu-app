import { countOf, featureName } from '../src/explain/index.js'
import type { StructureView } from '../src/explain/structure.js'
import type { ProjectFacts } from '../src/shared/index.js'
import type { LinkUse } from '../src/shared/system.js'
import type { Selection } from './graphs.js'

const phrase = (use: LinkUse) => [
  use.shows && use.saves ? 'shows and saves' : use.shows ? 'shows' : use.saves ? 'saves' : '',
  [use.mayShow && 'may show', use.maySave && 'may save'].filter(Boolean).join(', '),
].filter(Boolean).join(', ')

/** What the structure says about the selected area, file, folder or data group. */
export function StructureDetails({ structure, facts, selection, onFeature }: {
  structure: StructureView; facts: ProjectFacts; selection?: Selection; onFeature: (id: string) => void
}) {
  const groupName = (id: string) => structure.groups.find(group => group.id === id)?.name ?? id
  const areaName = (id: string) => structure.areas.find(area => area.id === id)?.name ?? id
  const file = selection?.kind === 'file' ? structure.files.find(item => item.path === selection.id) : undefined
  const folder = selection?.kind === 'folder' ? structure.folders.find(item => item.folder === selection.id) : undefined
  const area = selection?.kind === 'group' ? structure.areas.find(item => item.id === selection.id) : undefined
  const group = selection?.kind === 'data-group' ? structure.groups.find(item => item.id === selection.id) : undefined
  const featureButtons = (ids: string[]) => <ul>{ids.map(id => facts.features.find(item => item.id === id)).flatMap(item => item ? [item] : []).map(item =>
    <li key={item.id}><button className="text-button" onClick={() => onFeature(item.id)}>{featureName(item)}</button></li>)}</ul>
  return <>
    {!selection && <p className="muted">Choose a file to see which areas rely on it, or an area to see the files its code goes through.</p>}
    {file && <section className="reading-block">
      <h2>{file.name}</h2>
      <p className="location">{file.path}</p>
      {file.unknowns > 0 && <p className="warning">{countOf(file.unknowns, 'unknown effect')} in this file.</p>}
      <p>Code from {file.areas.map(areaName).join(', ')} goes through this file. Changing it could touch {countOf(file.featureIds.length, 'feature')}.</p>
      {featureButtons(file.featureIds)}
      {structure.fileData.some(link => link.from === file.path) && <><h3>Data this file reads and saves</h3>
        <ul>{structure.fileData.filter(link => link.from === file.path).map(link => <li key={link.to}>{groupName(link.to)}: {phrase(link.use)}</li>)}</ul></>}
    </section>}
    {folder && <section className="reading-block">
      <h2>{folder.folder || '(project root)'}</h2>
      <ul>{folder.files.map(path => <li key={path}>{path.slice(path.lastIndexOf('/') + 1)}</li>)}</ul>
    </section>}
    {area && <section className="reading-block">
      <h2>{area.name}</h2>
      <p>Its code goes through {countOf(structure.areaFiles.filter(link => link.area === area.id).length, 'shared file')}.</p>
      <ul>{structure.areaFiles.filter(link => link.area === area.id).map(link => <li key={link.file}>{link.file}</li>)}</ul>
      {structure.areaData.some(link => link.from === area.id) && <><h3>Data used directly from this area</h3>
        <ul>{structure.areaData.filter(link => link.from === area.id).map(link => <li key={link.to}>{groupName(link.to)}: {phrase(link.use)}</li>)}</ul></>}
    </section>}
    {group && <section className="reading-block">
      <h2>{group.name}</h2>
      <p>{group.tables.join(', ')}</p>
      <ul>{structure.fileData.filter(link => link.to === group.id).map(link => <li key={link.from}>{link.from}: {phrase(link.use)}</li>)}</ul>
    </section>}
  </>
}
