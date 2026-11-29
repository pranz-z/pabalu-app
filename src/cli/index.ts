#!/usr/bin/env node
import { runCli } from './run.js'

const shutdown = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => shutdown.abort())

runCli(process.argv.slice(2), console.log, { signal: shutdown.signal }).then(result => { if (typeof result === 'number') process.exitCode = result }).catch((error: NodeJS.ErrnoException) => {
  if (shutdown.signal.aborted) return
  console.error(error.code === 'EADDRINUSE' ? 'That port is already in use. Try --port 0 or choose another port.' : error.message)
  process.exitCode = 1
})
