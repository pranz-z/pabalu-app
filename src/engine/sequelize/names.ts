/*
 * Sequelize's default table name is `Utils.pluralize(modelName)`, from the `inflection` package, underscored when the
 * model says `underscored: true`. Pabalu doesn't ship `inflection`. It pluralizes only names whose ending follows the
 * regular English rule, where `inflection` gives the same answer, and gives no name for the rest rather than a guess.
 */

const uncountable = new Set(['equipment', 'information', 'rice', 'money', 'species', 'series', 'fish', 'sheep', 'moose', 'deer', 'news'])
const irregularWords = new Set(['ox', 'mice', 'lice', 'people', 'men', 'women', 'children', 'oxen'])
// Endings with their own rule in `inflection`, or already plural: no default name is computed for them.
const special = /(?:[^s]s|^s|z|o|f|fe|man|person|child|ix|ex|um|ouse|quy|goose|ta|ia|i)$/

/** The plural `inflection` gives, for names Pabalu can be sure of. The case of the name is kept. */
export function pluralize(name: string): string | undefined {
  const lower = name.toLowerCase()
  if (!/^[a-z][a-z0-9]*$/i.test(name) || !/[a-z]$/.test(lower)) return
  if (uncountable.has(lower) || irregularWords.has(lower) || special.test(lower)) return
  if (/[^aeiouy]y$/.test(lower)) return name.slice(0, -1) + (name.endsWith('Y') ? 'IES' : 'ies')
  if (/(?:ss|x|ch|sh)$/.test(lower)) return name + (name === name.toUpperCase() ? 'ES' : 'es')
  return name + (name === name.toUpperCase() && name.length > 1 ? 'S' : 's')
}

/** `inflection.underscore` for simple camel-case names; undefined when two capitals meet. */
export function underscore(name: string): string | undefined {
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name) || /[A-Z]{2}/.test(name)) return
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
}

export interface NameOptions { tableName?: string; freezeTableName?: boolean; underscored?: boolean }

/** The table a model is stored in, or undefined when Pabalu can't be sure of Sequelize's default. */
export function tableName(model: string, options: NameOptions): string | undefined {
  if (options.tableName !== undefined) return options.tableName
  if (options.freezeTableName) return model
  const plural = pluralize(model)
  if (!plural) return
  return options.underscored ? underscore(plural) : plural
}
