import type {
  CreateRewardInput,
  CreateRewardResult,
  RewardReadResult,
  RewardSnapshot,
} from '@/services/twitchChannelPoints.service'

export interface GiveawayRoundRewardInput {
  channelId: number
  rewardId: string
  /** The giveaway was open, so a failure must leave its reward redeemable. */
  wasOpen: boolean
  /** Rebuilds the reward from the giveaway row when Twitch no longer has it. */
  fallback: RewardSnapshot
}

export interface GiveawayRoundRewardDependencies {
  readReward: (channelId: number, rewardId: string) => Promise<RewardReadResult>
  updateReward: (
    channelId: number,
    rewardId: string,
    input: Partial<RewardSnapshot>,
  ) => Promise<boolean>
  setRewardPaused: (channelId: number, rewardId: string, paused: boolean) => Promise<boolean>
  /** Clears away a same-titled leftover of an earlier attempt, but never `keepRewardId`. */
  createReward: (
    channelId: number,
    input: CreateRewardInput,
    keepRewardId: string,
  ) => Promise<CreateRewardResult>
  openReward: (channelId: number, rewardId: string) => Promise<boolean>
  getRewardPausedState: (channelId: number, rewardId: string) => Promise<boolean | null>
  deleteReward: (channelId: number, rewardId: string) => Promise<boolean>
  addSubscription: (rewardId: string) => void
  removeSubscription: (rewardId: string) => Promise<void>
  /** Save the current round and open the next one on the new reward, queuing the old one. */
  startNextRound: (rewardId: string) => Promise<boolean>
  isActiveReward: (rewardId: string) => Promise<boolean>
  /** Remember a reward to delete later, on the round that is still active. */
  queueCleanup: (rewardId: string) => Promise<void>
  /** Forget the old reward once it is deleted. */
  clearCleanup: (rewardId: string) => Promise<void>
}

/** The next round started, but its reward is still paused on Twitch. */
export class RoundNotOpenedError extends Error {}

const SUFFIX = ' · previous'

/** Run a recovery step so that its failure doesn't stop the ones after it. */
async function attempt(step: () => Promise<unknown>): Promise<boolean> {
  try {
    return (await step()) !== false
  } catch {
    return false
  }
}

/**
 * Move an active channel-point giveaway to a new reward and a new round. The
 * active giveaway's reward is never deleted: the old one goes only after the
 * new one is saved, so a failure or crash at any step can simply be retried.
 */
export async function replaceRewardForNextRound(
  input: GiveawayRoundRewardInput,
  deps: GiveawayRoundRewardDependencies,
): Promise<string> {
  const { channelId, rewardId: oldId } = input
  const read = await deps.readReward(channelId, oldId)
  if (read.state === 'unknown') {
    throw new Error('Could not read the current Twitch reward.')
  }
  const snapshot = read.state === 'found' ? read.snapshot : input.fallback
  const oldExists = read.state === 'found'
  // A title that still has the suffix was left by an interrupted attempt.
  const title = snapshot.title.endsWith(SUFFIX) ? input.fallback.title : snapshot.title

  let newId: string | null = null
  try {
    if (oldExists) {
      if (!(await deps.setRewardPaused(channelId, oldId, true))) {
        throw new Error('Could not pause the current Twitch reward.')
      }
      // Twitch requires reward titles to be unique.
      const temporaryTitle = `${title.slice(0, 45 - SUFFIX.length)}${SUFFIX}`
      if (!(await deps.updateReward(channelId, oldId, { title: temporaryTitle }))) {
        throw new Error('Could not prepare the current Twitch reward for replacement.')
      }
    }
    const created = await deps.createReward(channelId, { ...snapshot, title, enabled: false }, oldId)
    if (!created.ok) {
      throw new Error(created.message || 'Could not create the next-round Twitch reward.')
    }
    newId = created.rewardId
    if (!(await deps.startNextRound(newId))) {
      throw new Error('Could not start the next giveaway round.')
    }
  } catch (error) {
    let saved = false
    if (newId) {
      // The save may have committed even though it reported a failure. If that
      // can't be checked, either reward might be live, so leave both alone.
      try {
        saved = await deps.isActiveReward(newId)
      } catch {
        throw error
      }
    }
    if (!saved) {
      const created = newId
      if (created && !(await attempt(() => deps.deleteReward(channelId, created)))) {
        await attempt(() => deps.queueCleanup(created))
      }
      if (oldExists) {
        await attempt(() => deps.updateReward(channelId, oldId, { title }))
        if (input.wasOpen) await attempt(() => deps.setRewardPaused(channelId, oldId, false))
      }
      throw error
    }
  }

  const nextId = newId!
  let opened = false
  await attempt(async () => deps.addSubscription(nextId))
  for (let tries = 0; tries < 2 && !opened; tries += 1) {
    await attempt(async () => {
      if (!(await deps.openReward(channelId, nextId))) return
      opened = (await deps.getRewardPausedState(channelId, nextId)) === false
    })
  }
  // It may have opened without us confirming it; pause so it can't take points unnoticed.
  if (!opened) await attempt(() => deps.setRewardPaused(channelId, nextId, true))

  // The cleanup job finishes this if it fails.
  await attempt(async () => {
    await deps.removeSubscription(oldId)
    if (await deps.deleteReward(channelId, oldId)) await deps.clearCleanup(oldId)
  })

  if (!opened) {
    throw new RoundNotOpenedError('The next-round Twitch reward could not be opened.')
  }
  return nextId
}
