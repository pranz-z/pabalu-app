import type { Diagnostic, Field, Model } from '../../shared/index.js'
import { classBody, literal, method, resolveClass, split, type PhpFile, type Token } from './php.js'

export const migrationFile = /^database\/migrations\/[^/]+\.php$/i
const schema = 'Illuminate\\Support\\Facades\\Schema'
const migration = 'Illuminate\\Database\\Migrations\\Migration'
const tableName = /^[A-Za-z_]\w*$/
const columnTypes = new Set(['string', 'text', 'longText', 'integer', 'bigInteger', 'unsignedInteger', 'unsignedBigInteger',
  'boolean', 'date', 'dateTime', 'timestamp', 'decimal', 'float', 'json', 'jsonb', 'uuid', 'foreignId'])

export function readMigrations(files: PhpFile[], diagnostics: Diagnostic[]) {
  const models = new Map<string, Model>()
  let incomplete = false
  for (const file of files) {
    const declaration = classBody(file)
    const up = declaration && resolveClass(file, declaration.parent) === migration && method(declaration.members, 'up')
    const report = (line: number, message: string) => diagnostics.push({ file:file.path, line, message })
    if (!up) {
      incomplete = true
      report(1, 'Unresolved Laravel migration up method. The table catalog may be incomplete.')
      continue
    }
    for (const [facade, access, operation, arguments_, ...rest] of split(up.body, ';').filter(item => item.length)) {
      const [name, callback] = split(arguments_?.group ?? [], ',')
      const table = name && literal(name)
      if (facade && resolveClass(file, facade.text) === schema && access?.text === '::' && arguments_?.text === '(' &&
        table && tableName.test(table) && !rest.length) {
        if ((operation?.text === 'dropIfExists' || operation?.text === 'drop') && !callback) {
          models.delete(table)
          continue
        }
        if (operation?.text === 'create' && !models.has(table) && callback?.length === 3 &&
          callback[0].text === 'function' && callback[1].text === '(' && callback[2].text === '{') {
          const variable = callback[1].group?.at(-1)?.text
          if (variable && /^\$\w+$/.test(variable)) {
            const fields = split(callback[2].group!, ';').filter(item => item.length).flatMap(tokens => {
              const fields = columns(file.path, variable, tokens)
              if (!fields) report(tokens[0].line, 'Unresolved Laravel column or constraint in ' + table)
              return fields ?? []
            })
            models.set(table, { name:table, file:file.path, line:facade.line, kind:'model', fields })
            continue
          }
        }
      }
      incomplete = true
      report(facade.line, 'Unresolved Laravel schema change. The table catalog may be incomplete.')
    }
  }
  return { models, incomplete }
}

function columns(file: string, variable: string, tokens: Token[]): Field[] | undefined {
  const [receiver, access, operation, args, ...tail] = tokens
  if (receiver.text !== variable || access?.text !== '->' || args?.text !== '(') return
  const modifiers = new Set<string>()
  for (let index = 0; index < tail.length; index += 3) {
    const [arrow, method, arg] = tail.slice(index, index + 3)
    if (arrow?.text !== '->' || !['nullable', 'unique'].includes(method?.text) || arg?.text !== '(' || arg.group?.length) return
    modifiers.add(method.text)
  }
  const field = (name: string, type: string, optional = modifiers.has('nullable')): Field => ({
    file, line:receiver.line, name, type, optional, list:false, ...(modifiers.has('unique') && { key:true }),
  })
  const first = split(args.group!, ',')[0]
  const name = first && literal(first)
  if (operation.text === 'id' && (!first || name)) return [{ ...field(name ?? 'id', 'bigint'), key:true }]
  if (operation.text === 'timestamps' && !first) return [field('created_at', 'timestamp', true), field('updated_at', 'timestamp', true)]
  if (columnTypes.has(operation.text) && name && tableName.test(name)) return [field(name, operation.text)]
}
