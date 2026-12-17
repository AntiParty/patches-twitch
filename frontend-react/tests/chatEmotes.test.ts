import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChatText, EmotePicker } from '../src/features/landing/TwitchEmote'

test('renders only whole Twitch emote names and keeps ordinary messages as text', () => {
  const html = renderToStaticMarkup(createElement(ChatText, {
    text: 'Kappa PogChamp Kappa123 constructor <script>',
  }))
  expect(html.match(/<img /g)).toHaveLength(2)
  expect(html).toContain('alt="Kappa"')
  expect(html).toContain('alt="PogChamp"')
  expect(html).toContain('Kappa123 constructor &lt;script&gt;')
})

test('the picker offers the Twitch emotes used in chat', () => {
  const html = renderToStaticMarkup(createElement(EmotePicker, { onPick: () => {} }))
  for (const name of ['PogChamp', 'Kappa', 'LUL', 'NotLikeThis', 'SeemsGood']) {
    expect(html).toContain(`alt="${name}"`)
  }
})
