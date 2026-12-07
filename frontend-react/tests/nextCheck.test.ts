import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextCheck, formatCountdown } from '../src/features/leaderboard/NextCheck'

const NOW = Date.parse('2026-10-21T17:00:00Z')

function render(nextCheckAt: string | null) {
  return renderToStaticMarkup(createElement(NextCheck, { nextCheckAt, now: NOW }))
}

describe('leaderboard next-check countdown', () => {
  test('zero-pads minutes and seconds so the digits keep their width', () => {
    expect(formatCountdown(6 * 60_000 + 12_000)).toBe('06:12')
    expect(formatCountdown(65_000)).toBe('01:05')
    expect(formatCountdown(1)).toBe('00:01')
    expect(formatCountdown(-5000)).toBe('00:00')
    expect(formatCountdown(3_723_000)).toBe('1:02:03')
  })

  test('counts down to the next scheduled check', () => {
    const html = render('2026-10-21T17:06:12Z')
    expect(html).toContain('aria-label="06:12"')
    expect(html).toContain('until next Embark check')
  })

  test('says it is checking once the time has passed', () => {
    const html = render('2026-10-21T16:59:00Z')
    expect(html).toContain('Checking…')
    expect(html).toContain('Looking for new standings')
  })

  test('says the schedule is unavailable before the bot has polled or for a bad timestamp', () => {
    expect(render(null)).toContain('Schedule unavailable')
    expect(render('not a date')).toContain('Schedule unavailable')
  })
})
