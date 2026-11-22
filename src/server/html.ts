import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Bootstrap } from '../shared/local.js'

export interface Assets { script: string; css: string }

export async function loadAssets(): Promise<Assets> {
  const [script, css] = await Promise.all([
    readFile(new URL('../web/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../web/app.css', import.meta.url), 'utf8'),
  ])
  return { script, css }
}

const hash = (value: string) => "'sha256-" + createHash('sha256').update(value).digest('base64') + "'"

export function csp(assets: Assets, mode: Bootstrap['mode']) {
  return [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    "script-src " + hash(assets.script), "style-src " + hash(assets.css), "style-src-attr 'unsafe-inline'",
    "connect-src " + (mode === 'export' ? "'none'" : "'self'"),
  ].join('; ')
}

export function renderHtml(assets: Assets, data: Bootstrap) {
  if (/<\/(?:script|style)/i.test(assets.script + assets.css) || /<!--/.test(assets.script)) {
    throw new Error('The application bundle cannot be safely inlined.')
  }
  const json = JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, char =>
    '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
  const policy = csp(assets, data.mode).replace("; frame-ancestors 'none'", '')
  return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
    '<title>Codebase Explainer</title><style>' + assets.css + '</style></head><body>' +
    (data.mode === 'export' ? '<p class="export-notice">Read-only export. This file contains code from the scanned project.</p>' : '') +
    '<div id="root"></div><noscript>Enable JavaScript to read the diagrams.</noscript>' +
    '<script type="application/json" id="explainer-data">' + json + '</script>' +
    '<script>' + assets.script + '</script></body></html>'
}
