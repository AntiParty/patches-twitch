/* Admin panel service (all endpoints under /admin, admin-role gated). */
import { api } from './api'
import { http } from './http'
import type {
  AdminUser,
  AdminChannel,
  AuditEvent,
  OperationsOverview,
  BotHealth,
  DropsConfig,
  DropsDraft,
  DropsDraftCheck,
  ProbeReport,
  TrollResponse,
  TrollsConfig,
  NewTroll,
  BalanceData,
  BalanceChange,
  BalanceApproveOverrides,
  BalanceSyncResult,
} from '@/types/admin'
import type {
  AdminCheater,
  CheaterFields,
  CheaterLookup,
  NewCheater,
  NewCheaterClip,
} from '@/types/cheaters'

export const adminApi = {
  getUsers: (search?: string) =>
    api.get<{ users: AdminUser[] }>('/admin/api/users', { params: search ? { search } : undefined }),
  getChannels: () => api.get<{ channels: AdminChannel[] }>('/admin/api/channels'),

  setRole: (id: number, role: string) =>
    api.post(`/admin/api/users/${id}/set-role`, { role }),
  banUser: (id: number, reason: string) => api.post<{ botUpdated?: boolean }>(`/admin/api/users/${id}/ban`, { reason }),
  unbanUser: (id: number) => api.post<{ botUpdated?: boolean }>(`/admin/api/users/${id}/unban`),
  grantSubscription: (id: number, tier = 'custom_bot', durationDays = 30) =>
    api.post(`/admin/api/users/${id}/grant-subscription`, { tier, durationDays }),
  revokeSubscription: (id: number) => api.post(`/admin/api/users/${id}/revoke-subscription`),

  getAudit: (limit = 50) =>
    api.get<{ events: AuditEvent[] }>('/admin/api/operations/audit', { params: { limit } }),

  sendMessage: (channels: string[], message: string) =>
    api.post('/admin/api/message', { channels, message }),

  getOverview: (range = '24h') =>
    api.get<OperationsOverview>('/admin/api/operations/overview', { params: { range } }),
  getHealth: (range = '24h') =>
    api.get<BotHealth>('/admin/api/operations/health', { params: { range } }),
  getProbes: (range = '7d') =>
    api.get<ProbeReport>('/admin/api/operations/probes', { params: { range } }),

  getCheaters: () => api.get<{ cheaters: AdminCheater[] }>('/admin/api/cheaters'),
  lookupCheater: (name: string) => api.get<CheaterLookup>('/admin/api/cheaters/lookup', { params: { name } }),
  createCheater: (cheater: NewCheater) => api.post<{ cheater: AdminCheater }>('/admin/api/cheaters', cheater),
  updateCheater: (id: number, patch: Partial<CheaterFields>) =>
    api.patch<{ cheater: AdminCheater }>(`/admin/api/cheaters/${id}`, patch),
  removeCheater: (id: number) => api.del(`/admin/api/cheaters/${id}`),
  restoreCheater: (id: number) => api.post<{ cheater: AdminCheater }>(`/admin/api/cheaters/${id}/restore`),
  addCheaterClip: (id: number, clip: NewCheaterClip) => api.post(`/admin/api/cheaters/${id}/clips`, clip),
  deleteCheaterClip: (id: number, clipId: number) => api.del(`/admin/api/cheaters/${id}/clips/${clipId}`),

  getTrolls: () => api.get<TrollsConfig>('/admin/api/trolls'),
  createTroll: (troll: NewTroll) => api.post<{ troll: TrollResponse }>('/admin/api/trolls', troll),
  updateTroll: (id: number, patch: Partial<NewTroll & Pick<TrollResponse, 'enabled'>>) =>
    api.patch<{ troll: TrollResponse }>(`/admin/api/trolls/${id}`, patch),
  deleteTroll: (id: number) => api.del(`/admin/api/trolls/${id}`),
  setTrollChannel: (channel: string, armed: boolean) =>
    api.post(`/admin/api/trolls/channels/${encodeURIComponent(channel)}`, { armed }),
  previewTroll: (response: string, command: string, channel?: string) =>
    api.post<{ text: string }>('/admin/api/trolls/preview', { response, command, channel }),

  getBalance: () => api.get<BalanceData>('/admin/api/balance'),
  approveBalanceChange: (id: number, overrides?: BalanceApproveOverrides) =>
    api.post<{ change: BalanceChange }>(`/admin/api/balance/changes/${id}/approve`, overrides ?? {}),
  rejectBalanceChange: (id: number) =>
    api.post<{ change: BalanceChange }>(`/admin/api/balance/changes/${id}/reject`),
  syncBalance: () => api.post<BalanceSyncResult>('/admin/api/balance/sync'),

  getDrops: () => api.get<DropsConfig>('/admin/api/drops'),
  /** `draftId` closes the patch notes draft the form was loaded from. */
  saveDrops: (config: DropsConfig, draftId?: string) =>
    api.post<{ success: boolean; config: DropsConfig }>('/admin/api/drops', draftId ? { ...config, draftId } : config),
  getDropsDraft: () => api.get<{ draft: DropsDraft | null }>('/admin/api/drops/draft'),
  checkDropsDraft: () => api.post<DropsDraftCheck>('/admin/api/drops/draft/check'),
  dismissDropsDraft: (id: string) => api.post<{ success: boolean }>('/admin/api/drops/draft/dismiss', { id }),
  uploadDropImage: (file: File) => {
    const form = new FormData()
    form.append('image', file)
    return http.post<{ success: boolean; url: string }>('/admin/api/upload', form).then((r) => r.data)
  },
}
