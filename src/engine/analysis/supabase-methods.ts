const words = (list: string) => new Set(list.trim().split(/\s+/))

// From postgrest-js. Left out on purpose: explain (can execute), rollback, and setHeader (can switch schema).
export const builderMethods = words(`
  eq neq gt gte lt lte like likeAllOf likeAnyOf ilike ilikeAllOf ilikeAnyOf regexMatch regexIMatch is isDistinct in notIn
  contains containedBy rangeGt rangeGte rangeLt rangeLte rangeAdjacent overlaps textSearch match not or filter
  order limit range abortSignal single maybeSingle csv geojson returns overrideTypes maxAffected retry stripNulls
  throwOnError select
`)
export const chainMethods = new Set([...builderMethods, 'from', 'schema', 'rpc', 'insert', 'update', 'upsert', 'delete'])
