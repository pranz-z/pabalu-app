export const migrationFile = /^supabase\/migrations\/[^/]+\.sql$/i
export const schemaFile = /^supabase\/schemas\/.+\.sql$/i
export const supabaseSql = (file: string) => migrationFile.test(file) || schemaFile.test(file)
