export const commands = [
  { name: '!rank', description: 'Current league, leaderboard position and Rank Score', reply: 'Ruby • #327 • 52,840 RS' },
  { name: '!record', description: 'Rank Score gained or lost since you went live', reply: '+1,240 RS this stream (51,600 → 52,840)' },
  { name: '!peak', description: 'Best leaderboard position and highest Rank Score', reply: 'Peak rank #184 • 54,120 RS' },
  { name: '!top500', description: 'The player and score at the Top 500 cutoff', reply: 'Top 500 cutoff • nova#0421 • 51,370 RS' },
]

export function demoReply(text: string) {
  const command = text.trim().toLowerCase()
  if (!command.startsWith('!')) return
  return commands.find(c => c.name === command)?.reply ??
    'Try ' + commands.map(c => c.name).join(', ') + ' in this demo.'
}
