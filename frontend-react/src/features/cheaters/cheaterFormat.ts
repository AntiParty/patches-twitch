/* Wording shared by the public and admin cheater pages. */
import { fmt, relativeTime } from '@/features/admin/adminFormat'
import type { PublicCheater } from '@/types/cheaters'

export const STATUS_LABEL = { suspected: 'Suspected', banned: 'Banned' } as const
export const STATUS_VARIANT = { suspected: 'warning', banned: 'danger' } as const

export function boardText({ board }: PublicCheater, now: Date): string {
  if (board.state === 'unknown') return 'Not checked yet'
  if (board.state === 'off') return board.leftAt ? `Left ${relativeTime(board.leftAt, now)}` : 'Not on board'
  const rank = board.rank === null ? 'On board' : `#${fmt(board.rank)}`
  return board.league ? `${rank} · ${board.league}` : rank
}

export function activityText({ activity, board, lastSeenAt }: PublicCheater, now: Date): string {
  if (activity.playing) return 'Playing now'
  if (board.state === 'off' && lastSeenAt) return `Last seen ${relativeTime(lastSeenAt, now)}`
  if (activity.lastActiveAt) return `Last active ${relativeTime(activity.lastActiveAt, now)}`
  return 'No data'
}

export function clipCountText(count: number): string {
  if (count === 0) return 'No clips'
  return count === 1 ? '1 clip' : `${count} clips`
}
