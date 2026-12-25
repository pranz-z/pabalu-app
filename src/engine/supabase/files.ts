export const postgresMigration = /^(?:db|db\/migrations)\/[0-9]+(?:[._-][^/]+)?\.sql$/i
/** The file that reverses a migration (`001.undo.users.sql`, `001_init.down.sql`): replaying it would drop what was just created. */
export const downMigration = /(?:\.undo(?:\.[^/]*)?|\.down)\.sql$|(?:^|\/)(?:down|undo)\.sql$/i
const sectionMarker = /^\s*--\s*(?:(?:migrate:|\+goose\s+|\+migrate\s+)(up|down)\b|(up|down)\s+migration\s*$)/i

/** The same files with the down section of each migration blanked (dbmate, goose, sql-migrate, node-pg-migrate). Line numbers stay. */
export function upSections(files: ReadonlyMap<string, string>, order: readonly string[]): ReadonlyMap<string, string> {
  const result = new Map(files)
  for (const file of order) {
    let down = false
    result.set(file, (files.get(file) ?? '').split('\n').map(line => {
      const marker = sectionMarker.exec(line)
      if (marker) down = (marker[1] ?? marker[2]).toLowerCase() === 'down'
      return down ? '' : line
    }).join('\n'))
  }
  return result
}
export const migrationFile = /^supabase\/migrations\/[^/]+\.sql$/i
export const schemaFile = /^supabase\/schemas\/.+\.sql$/i
export const supabaseSql = (file: string) => migrationFile.test(file) || schemaFile.test(file)
