import { brandGradientStops } from './blueprint.js'

// The Constellation mark (ADR-0031, Fig. 13): three nodes joined by edges, in the Blueprint Glow gradient.
// Geometry is in a 512 box; the app icon draws it at 75 % on a navy tile.
export const constellation = {
  edges: 'M196 300L356 176L372 372Z',
  nodes: [[196, 300, 108], [356, 176, 66], [372, 372, 42]] as const,
  gradient: { x1: 96, y1: 80, x2: 432, y2: 448 },
}
const offsets = ['0', '.4', '.72', '1']

/** The mark as a standalone SVG: `tile` puts it on the navy app-icon tile, as the desktop icon and favicon do. */
export function constellationSvg(scheme: keyof typeof brandGradientStops, tile = false): string {
  const { x1, y1, x2, y2 } = constellation.gradient
  const stops = brandGradientStops[scheme].map((color, index) => '<stop offset="' + offsets[index] + '" stop-color="' + color + '"/>').join('')
  const mark = '<path d="' + constellation.edges + '" fill="none" stroke="url(#g)" stroke-width="24" stroke-linejoin="round"/>' +
    constellation.nodes.map(([cx, cy, r]) => '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="url(#g)"/>').join('')
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">' +
    '<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '">' + stops + '</linearGradient></defs>' +
    (tile ? '<rect width="512" height="512" rx="112" fill="#0d2150"/><g transform="translate(64 64) scale(.75)">' + mark + '</g>' : mark) + '</svg>'
}

/** Favicon and self-contained exports: the app icon, so it reads on light and dark tab strips alike. */
export const brandIcon = 'data:image/svg+xml,' + encodeURIComponent(constellationSvg('dark', true))
