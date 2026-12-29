/* Public cheater list service. Admin writes live in api/admin.ts. */
import { api } from './api'
import type { CheaterList, CheaterTimelineItem } from '@/types/cheaters'

export const cheatersApi = {
  list: () => api.get<CheaterList>('/api/cheaters'),
  timeline: (id: number) => api.get<{ items: CheaterTimelineItem[] }>(`/api/cheaters/${id}/timeline`),
}
