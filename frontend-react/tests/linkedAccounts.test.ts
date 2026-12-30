import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LinkedAccounts, linkedAccountsOf } from '../src/features/leaderboard/LinkedAccounts'

const render = (player: Parameters<typeof linkedAccountsOf>[0]) =>
  renderToStaticMarkup(createElement(LinkedAccounts, { player }))

describe('leaderboard linked accounts', () => {
  test('lists only the platforms the board names, in a fixed order', () => {
    expect(linkedAccountsOf({ xboxName: 'XB', psnName: '', steamName: 'St' })).toEqual([
      { platform: 'Steam', name: 'St' },
      { platform: 'Xbox', name: 'XB' },
    ])
  })

  test('treats missing and blank names as not linked', () => {
    expect(linkedAccountsOf({ steamName: '   ', psnName: '' })).toEqual([])
  })

  test('shows each name as text beside its platform', () => {
    const html = render({ steamName: 'lamp', psnName: 'lamp_ps', xboxName: 'Lamp XB' })
    for (const text of ['alt="Steam"', 'lamp', 'alt="PlayStation"', 'lamp_ps', 'alt="Xbox"', 'Lamp XB']) {
      expect(html).toContain(text)
    }
  })

  test('never links a name, because it does not identify a profile', () => {
    expect(render({ steamName: 'lamp' })).not.toContain('<a ')
  })

  test('escapes names and says when nothing is linked', () => {
    expect(render({ steamName: '<b>x</b>' })).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(render({})).toContain('No linked accounts')
  })
})
