// The first-run walkthrough: which of the user's features to explain, and the words for each step.
// Parser facts only. An agent's claim is never picked or retold here.
import { groupUnknowns, type CauseGroup } from '../shared/causes.js'
import type { Feature, FlowNode, ProjectFacts } from '../shared/index.js'
import type { Settings } from '../shared/preferences.js'
import { featureName, featureStory, list, plumbing, stepHeadline, writeSentences } from './index.js'
import { mainSteps } from './steps.js'

const calls = (feature: Feature): FlowNode[] => feature.nodes.filter(node => node.kind === 'external' && node.call
  && node.call.module !== 'Response' && !plumbing(node))

export interface TourPick { feature: Feature; because: string }

/**
 * A traced write with at most 2 unknowns, else reads or calls with at most 2, else whatever has the fewest unknowns.
 * Ties: a page reaches it, fewer unknowns, both reads and writes, 14 main steps or fewer, then file and name.
 */
export function pickTourFeature(facts: ProjectFacts): TourPick | undefined {
  const reached = new Set(facts.pages.flatMap(page => page.featureIds))
  const ranked = facts.features.filter(feature => !feature.ai).flatMap(feature => {
    const writes = feature.writes.length > 0
    if (!writes && !feature.reads.length && !calls(feature).length) return []
    const clear = feature.unknowns.length <= 2
    const keys = [clear && writes ? 0 : clear ? 1 : 2, clear ? Number(!reached.has(feature.id)) : feature.unknowns.length,
      clear ? feature.unknowns.length : Number(!reached.has(feature.id)), Number(!(writes && feature.reads.length))]
    return [{ feature, keys }]
  })
  const compare = (a: number[], b: number[]) => a.reduce((result, value, index) => result || value - b[index]!, 0)
  ranked.sort((a, b) => compare(a.keys, b.keys) || a.feature.file.localeCompare(b.feature.file) || a.feature.name.localeCompare(b.feature.name))
  const best = ranked[0]
  if (!best) return
  // Counting steps is slow on large projects, so only the features still tied for first are counted.
  const tied = ranked.filter(item => !compare(item.keys, best.keys))
  const feature = (tied.length > 1 && tied.find(item => mainSteps(item.feature).length <= 14) || best).feature
  return { feature, because: best.keys[0] === 0 ? 'it changes your data and Pabalu could follow it'
    : feature.reads.length || feature.writes.length ? 'it uses your data' : 'it is the clearest one Pabalu found' }
}

function startLine(facts: ProjectFacts, feature: Feature) {
  const code = feature.name + ' in ' + feature.file
  if (feature.kind === 'page-render' && feature.route) return 'Opening the page ' + feature.route + ' runs ' + code + '.'
  const routes = [...new Set(facts.pages.filter(page => page.featureIds.includes(feature.id)).map(page => page.route))]
  if (routes.length) return 'Someone uses the page ' + list(routes.slice(0, 3)) + '. That runs ' + code + '.'
  if (feature.method && feature.route) return 'It runs when your app receives ' + feature.method + ' ' + feature.route + '. The code is ' + code + '.'
  return "Pabalu didn't find the page that starts this. The code is " + code + '.'
}

export interface TourContent {
  name: string
  does: string
  start: string
  reads: string
  changes: string[]
  calls: string[]
  gapIntro: string
  gaps: CauseGroup[]
  featureCount: number
}

export function tourContent(facts: ProjectFacts, feature: Feature): TourContent {
  // An empty list means "none seen", which is only worth saying when nothing was out of sight.
  const none = feature.unknowns.length ? "Pabalu couldn't confirm" : 'nothing Pabalu found'
  const reads = feature.reads.length ? list(feature.reads) : none
  const changes = writeSentences(feature)
  const called = [...new Set([...calls(feature).map(node => stepHeadline(feature, node)),
    ...(feature.outside ?? []).map(site => 'Also, at ' + site.file + ':' + site.line + ', work outside the database that Pabalu does not follow.')])]
  const places = new Set(feature.unknowns.map(item => item.file + ':' + item.line)).size
  return {
    name: featureName(feature),
    does: featureStory(feature),
    start: startLine(facts, feature),
    reads: reads + (feature.mayRead?.length ? '. Access rules or database code may also read ' + list(feature.mayRead) : ''),
    changes: changes.length ? changes : [none],
    calls: called.length ? called : [none],
    gapIntro: places ? 'In ' + places + (places === 1 ? " place" : ' places') + " Pabalu couldn't follow the code, so this feature may do more than shown."
      : 'Pabalu found no gaps in this feature. It only reads code, so this is not a promise about what happens when the app runs.',
    gaps: groupUnknowns([feature]),
    featureCount: facts.features.length,
  }
}

/** The walkthrough opens by itself for a Beginner who has not closed it, and who is new or left it unfinished. */
export function shouldAutoOpen(settings: Settings, sample: boolean) {
  if (settings.preferences.preset !== 'beginner' || settings.tour === 'done') return false
  if (settings.tour === 'sample') return !sample
  return settings.tour === 'pending' || !settings.onboarded
}
