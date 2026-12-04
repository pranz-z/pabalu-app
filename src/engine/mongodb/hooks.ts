import type { Hook, MongooseModel } from './schema.js'

/*
 * Which Mongoose call fires which middleware, from Mongoose 9.13.2 (lib/constants.js: queryMiddlewareFunctions,
 * modelMiddlewareFunctions, documentMiddlewareFunctions, aggregateMiddlewareFunctions; lib/model.js for the aliases:
 * `create` saves each document, `findById` is `findOne`, `findByIdAndUpdate` is `findOneAndUpdate`, and so on).
 */
const queryOperations = new Set(['countDocuments', 'distinct', 'estimatedDocumentCount', 'find', 'findOne', 'findOneAndReplace',
  'findOneAndUpdate', 'replaceOne', 'updateMany', 'updateOne', 'deleteMany', 'deleteOne', 'findOneAndDelete'])
const aliases = new Map([['findById', 'findOne'], ['exists', 'findOne'], ['where', 'find'], ['findByIdAndUpdate', 'findOneAndUpdate'],
  ['findByIdAndDelete', 'findOneAndDelete']])
const modelOperations = new Set(['insertMany', 'bulkWrite', 'aggregate'])

type Kind = 'document' | 'query' | 'model'

/** Whether a hook registered under `name` runs for this kind of call. `updateOne` and `deleteOne` are query middleware unless `{ document: true }`. */
function runs(hook: Hook, kind: Kind) {
  if (kind === 'model') return true
  const both = hook.name === 'updateOne' || hook.name === 'deleteOne'
  if (kind === 'document') return both ? hook.document === true : hook.name === 'validate' ? hook.query !== true || hook.document === true : true
  return hook.name === 'validate' ? hook.query === true : hook.query !== false
}

/** The middleware a call runs, in registration order: `pre` before its effect, `post` after. */
export function firedHooks(model: MongooseModel, call: string, receiver: 'model' | 'doc' | 'query'): { pre: Hook[]; post: Hook[] } {
  const steps: [name: string, kind: Kind][] = []
  if ((receiver === 'model' && call === 'create') || (receiver === 'doc' && call === 'save')) steps.push(['validate', 'document'], ['save', 'document'])
  else if (receiver === 'doc' && (call === 'updateOne' || call === 'deleteOne')) steps.push([call, 'document'])
  else if (receiver !== 'doc' && modelOperations.has(call)) steps.push([call, 'model'])
  else if (receiver !== 'doc') {
    const name = aliases.get(call) ?? call
    if (queryOperations.has(name)) steps.push([name, 'query'])
  }
  const pre: Hook[] = [], post: Hook[] = []
  steps.forEach(([name, kind], index) => {
    const found = model.hooks.filter(hook => hook.name === name && runs(hook, kind))
    // Validation finishes, post hooks included, before `save`'s pre hooks run.
    const last = index === steps.length - 1
    pre.push(...found.filter(hook => hook.when === 'pre'))
    ;(last ? post : pre).push(...found.filter(hook => hook.when === 'post'))
  })
  return { pre, post }
}
