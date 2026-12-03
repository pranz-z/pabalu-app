import type { ProjectView, ScanProgress, ScanStatus } from '../src/shared/local.js'

/** The partial project to show, if any. A scan that has sent no update yet is a new scan, so an older scan's partial project is hidden. */
export function visiblePartial<T extends { revision: number; project: ProjectView }>(scan: ScanStatus | undefined, partial: T | undefined): T | undefined {
  return scan?.phase === 'scanning' && scan.revision !== undefined ? partial : undefined
}

/** The scan bar's status line. A stop after every entry was traced can still miss results added at the end, such as Laravel routes. */
export function scanBarText({ traced, total, stopped }: ScanProgress): string {
  const counts = traced + ' of ' + total + ' features traced'
  if (!stopped) return 'Still scanning · ' + counts
  if (traced >= total) return 'Scan stopped at the 90-second limit while finishing up · ' + counts + '; some results may be missing'
  return 'Scan stopped at the 90-second limit · ' + counts
}
