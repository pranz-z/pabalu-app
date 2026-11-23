export const postgresMigration = /^(?:db|db\/migrations)\/[0-9]+(?:[._-][^/]+)?\.sql$/i
export const migrationFile = /^supabase\/migrations\/[^/]+\.sql$/i
export const schemaFile = /^supabase\/schemas\/.+\.sql$/i
export const supabaseSql = (file: string) => migrationFile.test(file) || schemaFile.test(file)
