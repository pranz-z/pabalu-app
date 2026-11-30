import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Bootstrap } from '../shared/local.js'

export interface Assets { script: string; css: string; notices: string }

export async function loadAssets(): Promise<Assets> {
  const [script, css, license, notice, thirdParty] = await Promise.all([
    readFile(new URL('../web/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../web/app.css', import.meta.url), 'utf8'),
    readFile(new URL('../../LICENSE', import.meta.url), 'utf8'),
    readFile(new URL('../../NOTICE', import.meta.url), 'utf8'),
    readFile(new URL('../web/THIRD_PARTY_NOTICES.txt', import.meta.url), 'utf8'),
  ])
  return { script, css, notices: [notice, license, thirdParty].map(text => text.trim()).join('\n\n') }
}

const hash = (value: string) => "'sha256-" + createHash('sha256').update(value).digest('base64') + "'"

export function csp(assets: Assets, mode: Bootstrap['mode']) {
  return [
    "default-src 'none'", "img-src data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    "script-src " + hash(assets.script), "style-src " + hash(assets.css), "style-src-attr 'unsafe-inline'",
    "connect-src " + (mode === 'export' ? "'none'" : "'self'"),
  ].join('; ')
}

const escapeText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const icon = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<rect width="32" height="32" rx="6" fill="#222"/><g transform="translate(4 4)" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M5 4v16h8M5 9h12V4"/><rect x="14" y="1" width="6" height="6" rx="1"/><rect x="11" y="17" width="6" height="6" rx="1"/></g></svg>')

export function renderHtml(assets: Assets, data: Bootstrap) {
  if (/<\/(?:script|style)/i.test(assets.script + assets.css) || /<!--/.test(assets.script)) {
    throw new Error('The application bundle cannot be safely inlined.')
  }
  const json = JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, char =>
    '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
  const policy = csp(assets, data.mode).replace("; frame-ancestors 'none'", '')
  return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="theme-color" content="#f7f7f7">' +
    '<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
    '<link rel="icon" href="' + icon + '"><title>Pabalu</title><style>' + assets.css + '</style></head><body>' +
    (data.mode === 'export' ? '<p class="export-notice">Read-only export. This file contains code from the scanned project.</p>' : '') +
    '<div id="root"></div><noscript>Enable JavaScript to read the diagrams.</noscript>' +
    (data.mode === 'export' ? '<details class="license-notices"><summary>Licenses for this viewer (they do not apply to the scanned project)</summary><pre>' +
      escapeText(assets.notices) + '</pre></details>' : '') +
    '<script type="application/json" id="pabalu-data">' + json + '</script>' +
    '<script>' + assets.script + '</script></body></html>'
}
