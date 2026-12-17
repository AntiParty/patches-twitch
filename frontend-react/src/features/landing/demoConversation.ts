import { demoReply } from './demoCommands'

export const users = {
  pixelrush: ['#ff8484', 'prime'],
  LunaFPS: ['#60e9c2', ''],
  FinalsRS: ['#bf94ff', 'mod'],
  cashoutking: ['#ffb764', 'vip'],
  vexx: ['#60baff', 'prime'],
  milkytea: ['#ff87cb', ''],
  jumpPadJim: ['#abc958', ''],
  kiwi: ['#dda1ff', 'prime'],
  grimFPS: ['#ffa58e', ''],
  You: ['#64d9ff', ''],
}

export type Line = { user: keyof typeof users; text: string }
type Viewer = Exclude<Line['user'], 'FinalsRS' | 'You'>

function conversation(messages: [Viewer, string][]): Line[] {
  return messages.flatMap(([user, text]) => {
    const lines: Line[] = [{ user, text }]
    const reply = demoReply(text)
    if (reply) lines.push({ user: 'FinalsRS', text: reply })
    return lines
  })
}

export const initial = conversation([
  ['pixelrush', 'that last steal was wild PogChamp'],
  ['LunaFPS', '!rank'],
  ['cashoutking', 'RUBY LETS GO'],
  ['vexx', '!record'],
  ['milkytea', 'top 200 tonight Kappa'],
])

export const stream = conversation([
  ['kiwi', '!peak'],
  ['vexx', '184?? when was this'],
  ['LunaFPS', 'last season i think'],
  ['jumpPadJim', 'wait are they stealing downstairs'],
  ['pixelrush', 'DROP THE FLOOR'],
  ['milkytea', 'NO WAY PogChamp'],
  ['grimFPS', 'clip that LUL'],
  ['kiwi', 'how close is ruby rn'],
  ['cashoutking', '!top500'],
  ['kiwi', 'im like 300 off NotLikeThis'],
  ['LunaFPS', '@kiwi one good game'],
  ['jumpPadJim', 'the jump pad on the ceiling LUL'],
  ['grimFPS', '!rank'],
  ['vexx', '327 and still running sledge Kappa'],
  ['pixelrush', 'bonk'],
  ['milkytea', 'purple has no coins left'],
  ['cashoutking', 'just defend B and we qual'],
  ['LunaFPS', 'how much are we up today'],
  ['jumpPadJim', '!record'],
  ['grimFPS', 'massive session SeemsGood'],
  ['kiwi', 'orange is going for the double'],
  ['vexx', '10 SECONDS'],
  ['pixelrush', 'HOLD'],
  ['milkytea', 'gggg PogChamp'],
  ['cashoutking', 'final round baby'],
  ['LunaFPS', '!rank'],
  ['grimFPS', 'back to top 200 soon?'],
])

export function messageDelay(line: Line) {
  if (line.user === 'FinalsRS') return 550 + Math.random() * 350
  if (line.text === line.text.toUpperCase()) return 850 + Math.random() * 600
  return 1600 + Math.random() * 1300
}
