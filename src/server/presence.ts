import type { ServerResponse } from 'node:http'

// Long enough to cover a reload, short enough that closing the window feels like quitting.
const graceMs = 4000
// Keeps the connection busy so the server's idle socket timeout doesn't drop it.
const beatMs = 5000

/**
 * Each open page holds one streamed response. A browser process can outlive its window, so the
 * page's connection is the only reliable sign that a window is still open.
 */
export function presence(onGone?: () => void, grace = graceMs) {
  const pages = new Set<ServerResponse>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  return {
    hold(response: ServerResponse) {
      clearTimeout(timer)
      pages.add(response)
      response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.write('.')
      const beat = setInterval(() => response.write('.'), beatMs)
      response.on('close', () => {
        clearInterval(beat)
        pages.delete(response)
        if (pages.size || closed || !onGone) return
        clearTimeout(timer)
        timer = setTimeout(onGone, grace)
      })
    },
    close() {
      closed = true
      clearTimeout(timer)
      for (const response of pages) response.end()
    },
  }
}
