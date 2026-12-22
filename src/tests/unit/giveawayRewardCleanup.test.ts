import { strict as assert } from 'assert'
import {
  createGiveawayRewardCleanup,
  type GiveawayRewardCleanupDependencies,
} from '@/jobs/giveawayRewardCleanup'

describe('giveaway reward cleanup job', () => {
  function setup(overrides: Partial<GiveawayRewardCleanupDependencies> = {}) {
    let queue = [{ giveawayId: 1, channel: 'streamer', rewardId: 'old' }]
    const clock = { now: 0 }
    const attempts: number[] = []
    const cleanup = createGiveawayRewardCleanup({
      listCleanups: async () => queue,
      getChannel: async () => ({ id: 7, auth_revoked: false }) as any,
      unsubscribe: async () => undefined,
      deleteReward: async () => {
        attempts.push(clock.now / 60_000)
        return false
      },
      clear: async (_giveawayId, rewardId) => {
        queue = queue.filter((item) => item.rewardId !== rewardId)
      },
      now: () => clock.now,
      ...overrides,
    })
    return { cleanup, clock, attempts, queued: () => queue.map((item) => item.rewardId) }
  }

  it('clears a reward once Twitch deletes it', async () => {
    const { cleanup, queued } = setup({ deleteReward: async () => true })
    assert.deepEqual(await cleanup.runOnce(), { deleted: 1, failed: 0 })
    assert.deepEqual(queued(), [])
  })

  it('backs off after failures, doubling from a minute up to an hour', async () => {
    const { cleanup, clock, attempts, queued } = setup()
    for (let minute = 0; minute <= 200; minute += 1) {
      clock.now = minute * 60_000
      await cleanup.runOnce()
    }
    assert.deepEqual(attempts, [0, 1, 3, 7, 15, 31, 63, 123, 183])
    assert.deepEqual(queued(), ['old'])
  })

  it('skips a channel whose authorisation was revoked', async () => {
    let deletes = 0
    const { cleanup, queued } = setup({
      getChannel: async () => ({ id: 7, auth_revoked: true }) as any,
      deleteReward: async () => {
        deletes += 1
        return true
      },
    })
    await cleanup.runOnce()
    assert.equal(deletes, 0)
    assert.deepEqual(queued(), ['old'])
  })

  it('does not overlap runs', async () => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    let deletes = 0
    const { cleanup } = setup({
      deleteReward: async () => {
        deletes += 1
        await blocked
        return true
      },
    })
    const first = cleanup.runOnce()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(await cleanup.runOnce(), { deleted: 0, failed: 0 })
    release()
    await first
    assert.equal(deletes, 1)
  })
})
