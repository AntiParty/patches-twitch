/** Deletes Twitch rewards that a giveaway round change could not remove at the time. */
import { Channel } from '@/db'
import { clearRewardCleanup, listRewardCleanups, type RewardCleanup } from '@/services/giveaway.service'
import { deleteReward } from '@/services/twitchChannelPoints.service'
import logger from '@/util/logger'

const FIRST_BACKOFF_MS = 60_000
const MAX_BACKOFF_MS = 60 * 60_000

export interface GiveawayRewardCleanupDependencies {
  listCleanups: () => Promise<RewardCleanup[]>
  getChannel: (username: string) => Promise<Channel | null>
  unsubscribe: (channel: Channel, rewardId: string) => Promise<void>
  deleteReward: (channelId: number, rewardId: string) => Promise<boolean>
  clear: (giveawayId: number, rewardId: string) => Promise<void>
  now?: () => number
  onError?: (item: RewardCleanup, error: unknown) => void
  onBatchError?: (error: unknown) => void
}

export interface GiveawayRewardCleanupScheduler {
  setInterval: (callback: () => void, intervalMs: number) => unknown
  clearInterval: (handle: unknown) => void
}

export function createGiveawayRewardCleanup(
  deps: GiveawayRewardCleanupDependencies,
  intervalMs = 60_000,
  scheduler: GiveawayRewardCleanupScheduler = {
    setInterval: (callback, ms) => setInterval(callback, ms),
    clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
  },
) {
  const now = deps.now ?? Date.now
  const backoff = new Map<string, { delay: number; retryAt: number }>()
  let running = false
  let intervalHandle: unknown | null = null

  const runOnce = async (): Promise<{ deleted: number; failed: number }> => {
    const result = { deleted: 0, failed: 0 }
    if (running) return result
    running = true
    try {
      for (const item of await deps.listCleanups()) {
        const waiting = backoff.get(item.rewardId)
        if (waiting && now() < waiting.retryAt) continue
        try {
          const channel = await deps.getChannel(item.channel)
          // A revoked token can't delete anything; wait for the streamer to reconnect.
          if (!channel || channel.auth_revoked) continue
          await deps.unsubscribe(channel, item.rewardId)
          if (!(await deps.deleteReward(channel.id, item.rewardId))) {
            throw new Error('Twitch did not delete the reward')
          }
          await deps.clear(item.giveawayId, item.rewardId)
          backoff.delete(item.rewardId)
          result.deleted += 1
        } catch (error) {
          const delay = waiting ? Math.min(waiting.delay * 2, MAX_BACKOFF_MS) : FIRST_BACKOFF_MS
          backoff.set(item.rewardId, { delay, retryAt: now() + delay })
          result.failed += 1
          deps.onError?.(item, error)
        }
      }
    } finally {
      running = false
    }
    return result
  }

  const invokeSafely = () => {
    void runOnce().catch((error) => deps.onBatchError?.(error))
  }

  const start = () => {
    if (intervalHandle !== null) return
    invokeSafely()
    intervalHandle = scheduler.setInterval(invokeSafely, intervalMs)
  }

  const stop = () => {
    if (intervalHandle === null) return
    scheduler.clearInterval(intervalHandle)
    intervalHandle = null
  }

  return { runOnce, start, stop }
}

export function startGiveawayRewardCleanup(
  unsubscribe: GiveawayRewardCleanupDependencies['unsubscribe'],
): () => void {
  const cleanup = createGiveawayRewardCleanup({
    listCleanups: () => listRewardCleanups(),
    getChannel: (username) => Channel.findOne({ where: { username } }),
    unsubscribe,
    deleteReward,
    clear: clearRewardCleanup,
    onError: (item, error) => {
      logger.warn(
        `[GiveawayRewardCleanup] Could not delete reward ${item.rewardId} in ${item.channel}: ${error instanceof Error ? error.message : String(error)}`,
      )
    },
    onBatchError: (error) => {
      logger.error(
        `[GiveawayRewardCleanup] Failed to list rewards: ${error instanceof Error ? error.message : String(error)}`,
      )
    },
  })
  cleanup.start()
  return cleanup.stop
}
