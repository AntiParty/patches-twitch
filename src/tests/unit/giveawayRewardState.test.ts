import { strict as assert } from 'assert';
import axios from 'axios';
import { Channel } from '@/db';
import { endGiveawayReward, prepareDraw } from '@/services/giveawayRewardState.service';
import { deleteReward, setRewardPaused } from '@/services/twitchChannelPoints.service';

describe('endGiveawayReward', () => {
  it('keeps listening for redemptions when Twitch did not delete the reward', async () => {
    let unsubscribed = false;
    const ended = await endGiveawayReward({
      deleteReward: async () => false,
      unsubscribe: async () => { unsubscribed = true; },
    });
    assert.equal(ended, false);
    assert.equal(unsubscribed, false);
  });

  it('deletes the reward before unsubscribing', async () => {
    const calls: string[] = [];
    const ended = await endGiveawayReward({
      deleteReward: async () => { calls.push('delete'); return true; },
      unsubscribe: async () => { calls.push('unsubscribe'); },
    });
    assert.equal(ended, true);
    assert.deepEqual(calls, ['delete', 'unsubscribe']);
  });
});

describe('prepareDraw', () => {
  const redeem = { type: 'redeem', status: 'open', reward_id: 'r1' };
  let pauses = 0;
  const deps = (entries: number, pauseOk = true) => ({
    countEntries: async () => entries,
    pauseReward: async () => { pauses += 1; if (!pauseOk) throw new Error('twitch'); },
  });
  beforeEach(() => { pauses = 0; });

  it('pauses a live reward before drawing', async () => {
    assert.equal(await prepareDraw(redeem, deps(3)), 'ready');
    assert.equal(pauses, 1);
  });

  it('leaves the reward live when there is nobody to draw', async () => {
    assert.equal(await prepareDraw(redeem, deps(0)), 'no_entries');
    assert.equal(pauses, 0);
  });

  it('refuses to draw when the reward could not be paused', async () => {
    assert.equal(await prepareDraw(redeem, deps(3, false)), 'reward_live');
  });

  for (const giveaway of [
    { type: 'ticket', status: 'open', reward_id: null },
    { ...redeem, status: 'locked' },
    { ...redeem, status: 'drawn' },
  ]) {
    it(`does not touch Twitch for a ${giveaway.status} ${giveaway.type} giveaway`, async () => {
      assert.equal(await prepareDraw(giveaway, deps(3)), 'ready');
      assert.equal(pauses, 0);
    });
  }
});

describe('channel-point rewards already gone from Twitch', () => {
  const model = Channel as any;
  const original = { findByPk: model.findByPk, delete: axios.delete, patch: axios.patch };
  const fail = (status: number) => async () => {
    throw Object.assign(new Error('twitch'), { response: { status, data: { message: 'x' } } });
  };

  beforeEach(() => {
    model.findByPk = async () => ({ id: 1, twitch_user_id: '42', access_token: 'plain-token' });
  });
  afterEach(() => {
    model.findByPk = original.findByPk;
    (axios as any).delete = original.delete;
    (axios as any).patch = original.patch;
  });

  it('counts a missing reward as deleted, so the giveaway can still end', async () => {
    (axios as any).delete = fail(404);
    assert.equal(await deleteReward(1, 'r1'), true);
    (axios as any).delete = fail(500);
    assert.equal(await deleteReward(1, 'r1'), false);
  });

  it('counts a missing reward as paused but never as resumed', async () => {
    (axios as any).patch = fail(404);
    assert.equal(await setRewardPaused(1, 'r1', true), true);
    assert.equal(await setRewardPaused(1, 'r1', false), false);
    (axios as any).patch = fail(500);
    assert.equal(await setRewardPaused(1, 'r1', true), false);
  });
});
