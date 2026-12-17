import { describe, expect, test } from 'bun:test'
import { commands, demoReply } from '../src/features/landing/demoCommands'
import { messageDelay, stream } from '../src/features/landing/demoConversation'

describe('landing chat demo', () => {
  test('each shortcut produces its sample response when typed', () => {
    for (const { name, reply } of commands) {
      expect(demoReply('  ' + name.toUpperCase() + ' ')).toBe(reply)
    }
    expect(demoReply('!rank')).toContain('52,840 RS')
    expect(demoReply('!record')).toContain('+1,240 RS')
  })

  test('leaves conversation alone and explains unsupported commands', () => {
    expect(demoReply('gg!')).toBeUndefined()
    expect(demoReply('!other')).toContain('Try !rank')
  })
})

test('the simulated audience tries every shortcut with a separate bot response', () => {
  for (const { name } of commands) {
    expect(stream.some(line => line.text === name)).toBe(true)
  }
  stream.forEach((line, index) => {
    if (line.user === 'FinalsRS') {
      expect(line.text).toBe(demoReply(stream[index - 1].text))
      expect(messageDelay(line)).toBeLessThan(1000)
    } else if (line.text.startsWith('!')) {
      expect(stream[index + 1]).toEqual({ user: 'FinalsRS', text: demoReply(line.text) })
    }
  })
})
