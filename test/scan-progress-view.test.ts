import { expect, test } from 'vitest'
import type { ProjectView, ScanProgress, ScanStatus } from '../src/shared/local.js'
import { scanBarText, visiblePartial } from '../web/scanProgress.js'

const partial = { revision: 7, project: { name: 'first' } as ProjectView }

test('a new scan with no update yet hides the previous scan\'s partial project', () => {
  expect(visiblePartial({ phase: 'scanning', message: 'Scanning second' } as ScanStatus, partial)).toBeUndefined()
})

test('a running scan with updates shows its partial project', () => {
  expect(visiblePartial({ phase: 'scanning', message: 'Scanning', revision: 7 } as ScanStatus, partial)).toBe(partial)
  expect(visiblePartial({ phase: 'idle' } as ScanStatus, partial)).toBeUndefined()
})

const progress = (traced: number, total: number, stopped?: 'time-limit'): ScanProgress => ({ traced, total, untraced: [], ...(stopped && { stopped }) })

test('the scan bar says what happened', () => {
  expect(scanBarText(progress(3, 10))).toBe('Still scanning · 3 of 10 features traced')
  expect(scanBarText(progress(3, 10, 'time-limit'))).toBe('Scan stopped at the 90-second limit · 3 of 10 features traced')
})

test('a scan stopped after every entry was traced says it stopped while finishing up', () => {
  expect(scanBarText(progress(10, 10, 'time-limit'))).toBe('Scan stopped at the 90-second limit while finishing up · 10 of 10 features traced; some results may be missing')
  expect(scanBarText(progress(0, 0, 'time-limit'))).toBe('Scan stopped at the 90-second limit while finishing up · 0 of 0 features traced; some results may be missing')
})
