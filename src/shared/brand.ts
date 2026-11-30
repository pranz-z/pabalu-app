// Compact rendition of the desktop icon for workbench chrome and self-contained exports.
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<rect width="64" height="64" rx="7" fill="#0d2150"/>' +
  '<path d="M5 34h54" stroke="#465d89" stroke-width=".6"/>' +
  '<path d="M20 51V14h22l5 5v10l-5 5H20" fill="none" stroke="#f4f1e8" stroke-width="3.6"/>' +
  '<rect x="17" y="49" width="6" height="6" fill="#ff9a7a"/></svg>'

export const brandIcon = 'data:image/svg+xml,' + encodeURIComponent(svg)
