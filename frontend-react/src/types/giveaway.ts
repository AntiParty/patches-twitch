export type GiveawayType = 'ticket' | 'redeem'
export type GiveawayStatus = 'open' | 'paused' | 'locked' | 'drawn' | 'closed'

export interface GiveawayWinnerRecord {
  userId: string
  username: string
  slot: number
  drawnAt?: string
  announcement?: { status: 'sending' | 'sent' | 'failed' | 'unknown'; at: string; code?: string }
  claimedAt?: string
}

export interface GiveawayAnnounceResult {
  outcome: 'sent' | 'already_sent' | 'failed' | 'unknown' | 'sending'
  message?: string
}

export interface GiveawayRerollRecord {
  userId: string
  username: string
  slot: number
  replacedByUserId: string
  replacedByUsername: string
  at: string
}

export interface Giveaway {
  id: number
  type: GiveawayType
  status: GiveawayStatus
  prize: string | null
  maxTicketsPerUser: number
  targetWinnerCount: number
  winners: GiveawayWinnerRecord[]
  rewardCost: number | null
  maxPerUserPerStream: number | null
  maxPerStream: number | null
  cooldownSeconds: number | null
  winnerUsername: string | null
  winnerSlot: number | null
  createdAt: string
  drawnAt: string | null
  closedAt: string | null
  roundNumber: number
  rerolls: GiveawayRerollRecord[]
}

export interface GiveawayHistoryItem extends Giveaway {
  entryCount: number
  viewerCount: number
  eligibleViewerCount: number
}

export interface GiveawayHistoryPage {
  items: GiveawayHistoryItem[]
  nextCursor: number | null
}

export interface GiveawayEntrantsResponse {
  perUser: GiveawayEntrant[]
  total: number
}

export interface GiveawayEntrant {
  userId: string
  username: string
  count: number
}

export interface GiveawayCurrentResponse {
  giveaway: Giveaway | null
  perUser: GiveawayEntrant[]
  total: number
  redeemScope: boolean
}

export interface GiveawayWinner {
  userId: string
  username: string
  slot: number
  total: number
}
