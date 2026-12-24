export const postgresMigration = /^(?:db|db\/migrations)\/[0-9]+(?:[._-][^/]+)?\.sql$/i
/** The file that reverses a migration (`001.undo.users.sql`, `001_init.down.sql`): replaying it would drop what was just created. */
export const downMigration = /(?:\.undo(?:\.[^/]*)?|\.down)\.sql$|(?:^|\/)(?:down|undo)\.sql$/i
export const migrationFile = /^supabase\/migrations\/[^/]+\.sql$/i
export const schemaFile = /^supabase\/schemas\/.+\.sql$/i
export const supabaseSql = (file: string) => migrationFile.test(file) || schemaFile.test(file)
