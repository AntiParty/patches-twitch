/** Cheater list shapes: public /api/cheaters and admin /admin/api/cheaters. */

export type CheaterStatus = 'suspected' | 'banned'

export interface CheaterClip {
  id: number
  url: string
  title: string
}

export interface PublicCheater {
  id: number
  name: string
  status: CheaterStatus
  note: string
  /** Added by an admin, not verified with Steam. */
  steamUrl: string | null
  board: {
    state: 'on' | 'off' | 'unknown'
    /** Last known rank when `state` is 'off'. */
    rank: number | null
    league: string | null
    rankScore: number | null
    leftAt: string | null
  }
  activity: { playing: boolean; lastActiveAt: string | null }
  lastSeenAt: string | null
  clips: CheaterClip[]
  addedAt: string
}

export interface CheaterList {
  cheaters: PublicCheater[]
  /** Last board update. */
  updatedAt: string | null
}

export type CheaterTimelineItem =
  | { type: 'appeared' | 'left'; at: string; rank: number | null }
  | { type: 'played'; at: string; rank: number; rankScore: number; delta: number }

export interface AdminCheater extends PublicCheater {
  adminNote: string
  createdBy: string | null
  removedAt: string | null
  onBanList: boolean
  clips: (CheaterClip & { addedBy: string | null })[]
}

export interface CheaterLookup {
  onBoard: boolean
  rank: number | null
  league: string | null
  onBanList: boolean
}

export interface CheaterFields {
  name: string
  status: CheaterStatus
  note: string
  adminNote: string
  /** Empty string for no link. */
  steamUrl: string
}

export type NewCheaterClip = Pick<CheaterClip, 'url' | 'title'>

export type NewCheater = CheaterFields & { clips?: NewCheaterClip[] }
