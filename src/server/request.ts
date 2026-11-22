import type { IncomingMessage } from 'node:http'

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

const maxBody = 16_384

export async function readBody(request: IncomingMessage): Promise<unknown> {
  const rejectSize = () => new HttpError(413, 'Request body is too large.')
  if (Number(request.headers['content-length']) > maxBody) {
    request.resume()
    throw rejectSize()
  }
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    request.resume()
    throw new HttpError(415, 'Use an application/json request body.')
  }
  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBody) {
        chunks.length = 0
        reject(rejectSize())
      } else chunks.push(chunk)
    })
    request.once('end', () => resolve(Buffer.concat(chunks)))
    request.once('error', reject)
    request.once('aborted', () => reject(new HttpError(400, 'Request was interrupted.')))
  })
  try { return JSON.parse(buffer.toString('utf8')) }
  catch { throw new HttpError(400, 'Invalid JSON.') }
}
