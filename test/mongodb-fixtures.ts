/** The canonical Next.js MongoDB client file (global cache in development). */
export const clientPromise = [
  "import { MongoClient } from 'mongodb'",
  'const uri = process.env.MONGODB_URI as string',
  'let client: MongoClient',
  'let clientPromise: Promise<MongoClient>',
  "if (process.env.NODE_ENV === 'development') {",
  '  const globalWithMongo = global as typeof globalThis & { _mongoClientPromise?: Promise<MongoClient> }',
  '  if (!globalWithMongo._mongoClientPromise) {',
  '    client = new MongoClient(uri)',
  '    globalWithMongo._mongoClientPromise = client.connect()',
  '  }',
  '  clientPromise = globalWithMongo._mongoClientPromise',
  '} else {',
  '  client = new MongoClient(uri)',
  '  clientPromise = client.connect()',
  '}',
  'export default clientPromise',
].join('\n')
