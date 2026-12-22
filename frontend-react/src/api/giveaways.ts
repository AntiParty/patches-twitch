/* Giveaways service: current giveaway, draws and rerolls, and past giveaways. */
import { api } from './api'
import type {
  GiveawayAnnounceResult,
  GiveawayCurrentResponse,
  GiveawayEntrantsResponse,
  GiveawayHistoryPage,
  GiveawayWinner,
} from '@/types/giveaway'

export interface CreateTicketInput {
  prize: string
}

export interface RedeemStartInput {
  prize: string
  cost: number
  winnerCount: number
  prompt?: string
  backgroundColor?: string
  maxPerUserPerStream?: number
  maxPerStream?: number
  cooldownSeconds?: number
}

export interface UpdateGiveawayInput {
  giveawayId: number
  prize?: string
  cost?: number
  winnerCount?: number
  prompt?: string
  backgroundColor?: string
  // 0 turns a limit off; omit to keep the reward's current setting.
  maxPerUserPerStream?: number
  maxPerStream?: number
  cooldownSeconds?: number
}

export const giveawaysApi = {
  getCurrent: () => api.get<GiveawayCurrentResponse>('/api/user/giveaways/current'),
  create: (input: CreateTicketInput) => api.post('/api/user/giveaways', input),
  update: (input: UpdateGiveawayInput) => api.post('/api/user/giveaways/update', input),
  draw: (input: { giveawayId: number; winnerCount: number }) =>
    api.post<{ winner: GiveawayWinner }>('/api/user/giveaways/draw', input),
  reroll: ({ giveawayId, userId }: { giveawayId: number; userId: string }) =>
    api.post<{ winner: GiveawayWinner }>(`/api/user/giveaways/${giveawayId}/reroll`, { userId }),
  claim: ({ giveawayId, userId, claimed }: { giveawayId: number; userId: string; claimed: boolean }) =>
    api.post(`/api/user/giveaways/${giveawayId}/claim`, { userId, claimed }),
  announce: (input: { giveawayId: number; userId: string; repeat: boolean }) =>
    api.post<GiveawayAnnounceResult>('/api/user/giveaways/announce', input),
  history: (before?: number) =>
    api.get<GiveawayHistoryPage>('/api/user/giveaways/history', { params: { before } }),
  entries: (giveawayId: number) =>
    api.get<GiveawayEntrantsResponse>(`/api/user/giveaways/${giveawayId}/entries`),
  lock: (giveawayId: number) => api.post('/api/user/giveaways/lock', { giveawayId }),
  close: (giveawayId: number) => api.post('/api/user/giveaways/close', { giveawayId }),
  pause: (giveawayId: number) => api.post('/api/user/giveaways/pause', { giveawayId }),
  resume: (giveawayId: number) => api.post('/api/user/giveaways/resume', { giveawayId }),
  nextRound: (giveawayId: number) => api.post('/api/user/giveaways/reset', { giveawayId }),
  removeEntrant: (input: { giveawayId: number; userId: string; amount?: number }) =>
    api.post<{ success: true; removed: number }>('/api/user/giveaways/entries/remove', input),
  redeemStart: (input: RedeemStartInput) => api.post('/api/user/giveaways/redeem/start', input),
  redeemClose: (giveawayId: number) => api.post('/api/user/giveaways/redeem/close', { giveawayId }),
}
