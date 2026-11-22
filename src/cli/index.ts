#!/usr/bin/env node
import { runCli } from './run.js'

runCli(process.argv.slice(2)).catch((error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? 'That port is already in use. Try --port 0 or choose another port.' : error.message)
  process.exitCode = 1
})
