import { strict as assert } from 'assert'
import {
  RoundNotOpenedError,
  replaceRewardForNextRound,
  type GiveawayRoundRewardDependencies,
  type GiveawayRoundRewardInput,
} from '@/services/giveawayRoundReward.service'

describe('channel-point giveaway round replacement', () => {
  const input: GiveawayRoundRewardInput = {
    channelId: 7,
    rewardId: 'old',
    wasOpen: true,
    fallback: { title: 'Key', cost: 100 },
  }

  interface FakeReward { title: string; paused: boolean; enabled: boolean }

  function setup(overrides: Partial<GiveawayRoundRewardDependencies> = {}) {
    const rewards = new Map<string, FakeReward>([['old', { title: 'Key', paused: false, enabled: true }]])
    const state = { active: 'old', queued: [] as string[] }
    const deps: GiveawayRoundRewardDependencies = {
      readReward: async (_channel, id) => {
        const reward = rewards.get(id)
        return reward ? { state: 'found', snapshot: { title: reward.title, cost: 500 } } : { state: 'missing' }
      },
      updateReward: async (_channel, id, change) => {
        rewards.get(id)!.title = change.title!
        return true
      },
      setRewardPaused: async (_channel, id, paused) => {
        const reward = rewards.get(id)
        if (reward) reward.paused = paused
        return true
      },
      createReward: async (_channel, reward) => {
        rewards.set('new', { title: reward.title, paused: false, enabled: reward.enabled !== false })
        return { ok: true, rewardId: 'new' }
      },
      openReward: async (_channel, id) => {
        Object.assign(rewards.get(id)!, { paused: false, enabled: true })
        return true
      },
      getRewardPausedState: async (_channel, id) => rewards.get(id)?.paused ?? null,
      deleteReward: async (_channel, id) => {
        rewards.delete(id)
        return true
      },
      addSubscription: () => undefined,
      removeSubscription: async () => undefined,
      startNextRound: async (id) => {
        state.queued.push(state.active)
        state.active = id
        return true
      },
      isActiveReward: async (id) => state.active === id,
      queueCleanup: async (id) => {
        state.queued.push(id)
      },
      clearCleanup: async (id) => {
        state.queued = state.queued.filter((queued) => queued !== id)
      },
      ...overrides,
    }
    return { rewards, state, deps }
  }

  const untouched = { title: 'Key', paused: false, enabled: true }

  it('saves the new round before deleting the old reward', async () => {
    let oldExistedAtSave = false
    const { rewards, state, deps } = setup()
    const save = deps.startNextRound
    deps.startNextRound = async (id) => {
      oldExistedAtSave = rewards.has('old') && rewards.get('new')?.enabled === false
      return save(id)
    }

    assert.equal(await replaceRewardForNextRound(input, deps), 'new')

    assert.equal(oldExistedAtSave, true)
    assert.deepEqual([...rewards], [['new', { title: 'Key', paused: false, enabled: true }]])
    assert.deepEqual(state, { active: 'new', queued: [] })
  })

  it('changes nothing when the current reward cannot be read', async () => {
    const { rewards, state, deps } = setup({ readReward: async () => ({ state: 'unknown' }) })
    await assert.rejects(replaceRewardForNextRound(input, deps), /read the current Twitch reward/)
    assert.deepEqual([...rewards], [['old', untouched]])
    assert.equal(state.active, 'old')
  })

  it('rebuilds a missing reward from the giveaway', async () => {
    const { rewards, state, deps } = setup()
    rewards.clear()
    await replaceRewardForNextRound(input, deps)
    assert.equal(rewards.get('new')!.title, 'Key')
    assert.deepEqual(state, { active: 'new', queued: [] })
  })

  it('does not copy the temporary title left by an interrupted attempt', async () => {
    const { rewards, deps } = setup()
    rewards.get('old')!.title = 'Key · previous'
    await replaceRewardForNextRound(input, deps)
    assert.equal(rewards.get('new')!.title, 'Key')
  })

  const failures: [string, Partial<GiveawayRoundRewardDependencies>][] = [
    ['pausing fails', { setRewardPaused: async (_c, _r, paused) => !paused }],
    ['creating fails', { createReward: async () => ({ ok: false, reason: 'error' }) }],
    ['saving reports the round already ended', { startNextRound: async () => false }],
    ['saving throws', { startNextRound: async () => { throw new Error('database is locked') } }],
  ]
  for (const [name, overrides] of failures) {
    it(`puts the old reward back when ${name}`, async () => {
      const { rewards, state, deps } = setup(overrides)
      await assert.rejects(replaceRewardForNextRound(input, deps), (e) => !(e instanceof RoundNotOpenedError))
      assert.deepEqual([...rewards.keys()], ['old'])
      assert.equal(rewards.get('old')!.title, 'Key')
      assert.equal(rewards.get('old')!.paused, false)
      assert.equal(state.active, 'old')
    })
  }

  it('leaves the old reward paused after a failure when the giveaway was not open', async () => {
    const { rewards, deps } = setup({ startNextRound: async () => false })
    await assert.rejects(replaceRewardForNextRound({ ...input, wasOpen: false }, deps))
    assert.equal(rewards.get('old')!.paused, true)
  })

  it('still restores the old reward, and queues the new one, when it cannot be deleted', async () => {
    const { rewards, state, deps } = setup({
      startNextRound: async () => false,
      deleteReward: async () => { throw new Error('timeout') },
    })
    await assert.rejects(replaceRewardForNextRound(input, deps))
    assert.equal(rewards.get('old')!.title, 'Key')
    assert.equal(rewards.get('old')!.paused, false)
    assert.deepEqual(state.queued, ['new'])
  })

  it('carries on when the save committed despite throwing', async () => {
    const { rewards, state, deps } = setup()
    const save = deps.startNextRound
    deps.startNextRound = async (id) => {
      await save(id)
      throw new Error('connection lost')
    }
    assert.equal(await replaceRewardForNextRound(input, deps), 'new')
    assert.deepEqual([...rewards.keys()], ['new'])
    assert.equal(state.active, 'new')
  })

  it('touches neither reward when the save cannot be checked', async () => {
    const { rewards, deps } = setup({
      startNextRound: async () => { throw new Error('database is locked') },
      isActiveReward: async () => { throw new Error('database is locked') },
    })
    await assert.rejects(replaceRewardForNextRound(input, deps), /locked/)
    assert.deepEqual([...rewards.keys()].sort(), ['new', 'old'])
  })

  it('tries twice to open, then pauses, still removing the old reward', async () => {
    let opens = 0
    const { rewards, state, deps } = setup({
      openReward: async () => {
        opens += 1
        return false
      },
    })
    await assert.rejects(replaceRewardForNextRound(input, deps), RoundNotOpenedError)
    assert.equal(opens, 2)
    assert.deepEqual([...rewards.keys()], ['new'])
    assert.equal(rewards.get('new')!.paused, true)
    assert.equal(state.active, 'new')
  })

  it('keeps the old reward queued when it cannot be deleted, without failing', async () => {
    const { rewards, state, deps } = setup({ deleteReward: async () => false })
    assert.equal(await replaceRewardForNextRound(input, deps), 'new')
    assert.deepEqual(state.queued, ['old'])
    assert.equal(rewards.has('old'), true)
  })
})
