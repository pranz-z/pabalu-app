/*
 * Mongoose's default collection names, copied from mongoose 9.13.2 `lib/helpers/pluralize.js`
 * (MIT License, Copyright (c) 2010-2013 LearnBoost). The rules, their order and the uncountable
 * words are kept exactly as Mongoose has them, including its quirks.
 */

const rules: [RegExp, string][] = [
  [/human$/gi, 'humans'],
  [/(m|wom)an$/gi, '$1en'],
  [/(pe)rson$/gi, '$1ople'],
  [/(child)$/gi, '$1ren'],
  [/^(ox)$/gi, '$1en'],
  [/(ax|test)is$/gi, '$1es'],
  [/(octop|cact|foc|fung|nucle)us$/gi, '$1i'],
  [/(alias|status|virus)$/gi, '$1es'],
  [/(bu)s$/gi, '$1ses'],
  [/(buffal|tomat|potat)o$/gi, '$1oes'],
  [/([ti])um$/gi, '$1a'],
  [/sis$/gi, 'ses'],
  [/(?:([^f])fe|([lr])f)$/gi, '$1$2ves'],
  [/(hive)$/gi, '$1s'],
  [/([^aeiouy]|qu)y$/gi, '$1ies'],
  [/(x|ch|ss|sh)$/gi, '$1es'],
  [/(matr|vert|ind)ix|ex$/gi, '$1ices'],
  [/([m|l])ouse$/gi, '$1ice'],
  [/(kn|w|l)ife$/gi, '$1ives'],
  [/(quiz)$/gi, '$1zes'],
  [/^goose$/i, 'geese'],
  [/s$/gi, 's'],
  [/([^a-z])$/, '$1'],
  [/$/gi, 's'],
]

const uncountables = new Set(['advice', 'energy', 'excretion', 'digestion', 'cooperation', 'health', 'justice', 'labour', 'machinery',
  'equipment', 'information', 'pollution', 'sewage', 'paper', 'money', 'species', 'series', 'rain', 'rice', 'fish', 'sheep', 'moose',
  'deer', 'news', 'expertise', 'status', 'media'])

/** The collection Mongoose stores a model in when the code names none. */
export function collectionName(model: string): string {
  const name = model.toLowerCase()
  if (uncountables.has(name)) return name
  const rule = rules.find(([pattern]) => name.match(pattern))
  return rule ? name.replace(rule[0], rule[1]) : name
}
