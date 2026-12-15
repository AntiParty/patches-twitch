/* Onboarding wizard endpoints. */
import { api } from './api'

export interface IgnLookup {
  found: boolean
  name?: string
  rank?: number
  rankScore?: number
  league?: string
}

export interface SetupStep {
  id: 'twitch' | 'embark' | 'bot' | 'command'
  label: string
  done: boolean
  hint?: string
}

export interface SetupChecklist {
  steps: SetupStep[]
  complete: boolean
}

export const onboardingApi = {
  /** Whether FinalsRS is actually working for this channel. */
  checklist: () => api.get<SetupChecklist>('/api/onboarding/checklist'),

  /** Read-only leaderboard preview for the wizard's live validation. */
  lookup: (ign: string) =>
    api.get<IgnLookup>('/api/onboarding/lookup', { params: { ign } }),

  /** Mark the first-run wizard complete (finish or skip). */
  complete: () => api.post<{ success: boolean }>('/api/onboarding/complete'),
}
