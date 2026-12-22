import { strict as assert } from 'assert';
import { Op } from 'sequelize';
import { Giveaway, GiveawayEntry, dbReady, sequelize } from '@/db';
import {
  addRedeemEntry,
  addTicketEntry,
  announcementText,
  claimAnnouncement,
  clearRewardCleanup,
  closeGiveaway,
  createGiveaway,
  drawWinner,
  getActiveGiveaway,
  getChannelGiveaway,
  listEntries,
  listHistory,
  lockGiveaway,
  parseRerolls,
  parseWinners,
  listRewardCleanups,
  pauseGiveaway,
  queueRewardCleanup,
  removeEntrantEntries,
  rerollWinner,
  recordAnnouncement,
  resumeGiveaway,
  setWinnerClaimed,
  startNextRound,
  updateGiveawaySettings,
} from '@/services/giveaway.service';

describe('giveaway.service', function () {
  this.timeout(15000);

  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const channel = `giveaway-test-${suffix}`;

  async function cleanup() {
    const rows = await Giveaway.findAll({ where: { channel: { [Op.like]: 'giveaway-test-%' } } });
    const ids = rows.map((r) => r.id);
    if (ids.length) {
      await GiveawayEntry.destroy({ where: { giveaway_id: ids } });
      await Giveaway.destroy({ where: { id: ids } });
    }
  }

  before(async () => {
    await dbReady;
    await cleanup();
  });

  afterEach(cleanup);

  it('rejects creating a second active giveaway for the same channel', async () => {
    const first = await createGiveaway({ channel, type: 'ticket', prize: 'A', maxTicketsPerUser: 3 });
    assert.equal(first.ok, true);

    const second = await createGiveaway({ channel, type: 'ticket', prize: 'B' });
    assert.equal(second.ok, false);
    if (!second.ok) assert.equal(second.reason, 'already_active');
  });

  it('persists reward limit settings on redeem giveaways', async () => {
    const created = await createGiveaway({
      channel,
      type: 'redeem',
      prize: 'Key',
      rewardCost: 500,
      maxPerUserPerStream: 1,
      cooldownSeconds: 60,
    });
    assert.equal(created.ok, true);

    const giveaway = await getActiveGiveaway(channel);
    assert.equal(giveaway!.max_per_user_per_stream, 1);
    assert.equal(giveaway!.max_per_stream, null);
    assert.equal(giveaway!.cooldown_seconds, 60);
  });

  it('allows one entry per person and refuses a second', async () => {
    await createGiveaway({ channel, type: 'ticket', prize: 'A' });

    const r1 = await addTicketEntry({ channel, userId: 'u1', username: 'User1' });
    assert.equal(r1.ok, true);

    const r2 = await addTicketEntry({ channel, userId: 'u1', username: 'User1' });
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.equal(r2.reason, 'already_entered');

    const active = await getActiveGiveaway(channel);
    const entries = await listEntries(active!.id);
    assert.equal(entries.total, 1);
  });

  it('reports no_giveaway when none is open', async () => {
    const r = await addTicketEntry({ channel, userId: 'u1', username: 'User1' });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, 'no_giveaway');
  });

  it('is idempotent on redemption_id for redeem entries', async () => {
    const created = await createGiveaway({ channel, type: 'redeem', prize: 'A', rewardCost: 100 });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    await created.giveaway.update({ reward_id: 'reward-xyz' });

    const first = await addRedeemEntry({
      rewardId: 'reward-xyz',
      channel,
      userId: 'u1',
      username: 'User1',
      redemptionId: 'redeem-1',
    });
    assert.equal(first.ok, true);
    assert.equal(first.duplicate, false);

    const dup = await addRedeemEntry({
      rewardId: 'reward-xyz',
      channel,
      userId: 'u1',
      username: 'User1',
      redemptionId: 'redeem-1',
    });
    assert.equal(dup.duplicate, true);
    assert.equal(dup.reason, 'duplicate');

    const active = await getActiveGiveaway(channel);
    const entries = await listEntries(active!.id);
    assert.equal(entries.total, 1);
  });

  it('draws the entrant at the rng-selected slot (1-based)', async () => {
    await createGiveaway({ channel, type: 'ticket', prize: 'A' });
    await addTicketEntry({ channel, userId: 'u1', username: 'User1' });
    await addTicketEntry({ channel, userId: 'u2', username: 'User2' });
    await addTicketEntry({ channel, userId: 'u3', username: 'User3' });

    const active = await getActiveGiveaway(channel);
    const res = await drawWinner(active!.id, () => 1);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.username, 'User2');
      assert.equal(res.slot, 2);
      assert.equal(res.total, 3);
      assert.equal(res.winnerCount, 1);
    }

    const reloaded = await getActiveGiveaway(channel);
    assert.equal(reloaded!.status, 'drawn');
    assert.equal(reloaded!.winner_username, 'User2');
    assert.equal(reloaded!.winner_slot, 2);
  });

  it('draws multiple winners, excluding everyone already drawn this round', async () => {
    await createGiveaway({ channel, type: 'redeem', prize: 'A', rewardCost: 100, targetWinnerCount: 3 });
    const created = await getActiveGiveaway(channel);
    await created!.update({ reward_id: 'rw' });
    for (const u of ['a', 'b', 'c']) {
      await addRedeemEntry({ rewardId: 'rw', channel, userId: u, username: u.toUpperCase(), redemptionId: `r-${u}` });
    }

    const w1 = await drawWinner(created!.id, () => 0); // A
    const w2 = await drawWinner(created!.id, () => 0); // excludes A -> B
    const w3 = await drawWinner(created!.id, () => 0); // excludes A,B -> C
    assert.ok(w1.ok && w2.ok && w3.ok);
    if (w1.ok && w2.ok && w3.ok) {
      assert.deepEqual([w1.username, w2.username, w3.username], ['A', 'B', 'C']);
      assert.equal(w3.winnerCount, 3);
      assert.equal(w3.target, 3);
    }

    // Everyone has now won → next draw reports all_won.
    const w4 = await drawWinner(created!.id, () => 0);
    assert.equal(w4.ok, false);
    if (!w4.ok) assert.equal(w4.reason, 'all_won');
  });

  it('lockGiveaway freezes entries but stays drawable', async () => {
    await createGiveaway({ channel, type: 'ticket', prize: 'A' });
    await addTicketEntry({ channel, userId: 'u1', username: 'User1' });
    const active = await getActiveGiveaway(channel);

    assert.equal(await lockGiveaway(active!.id), true);
    const blocked = await addTicketEntry({ channel, userId: 'u2', username: 'User2' });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.reason, 'locked');

    const res = await drawWinner(active!.id, () => 0);
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.username, 'User1');
  });

  it('returns no_entries when drawing an empty giveaway', async () => {
    await createGiveaway({ channel, type: 'ticket', prize: 'A' });
    const active = await getActiveGiveaway(channel);
    const res = await drawWinner(active!.id);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, 'no_entries');
  });

  it('rerolling the only winner replaces them and excludes them', async () => {
    await createGiveaway({ channel, type: 'ticket', prize: 'A' });
    await addTicketEntry({ channel, userId: 'u1', username: 'User1' });
    await addTicketEntry({ channel, userId: 'u2', username: 'User2' });

    const active = await getActiveGiveaway(channel);
    // First draw picks slot 0 -> User1
    await drawWinner(active!.id, () => 0);
    // User1 declined; rng always 0 must still skip User1 -> User2
    const res = await rerollWinner(active!.id, 'u1', () => 0);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.username, 'User2');
      assert.equal(res.winnerCount, 1); // replaced, not appended
    }
  });

  it('closeGiveaway marks it closed so it is no longer active', async () => {
    await createGiveaway({ channel, type: 'ticket', prize: 'A' });
    const active = await getActiveGiveaway(channel);
    await closeGiveaway(active!.id);
    const after = await getActiveGiveaway(channel);
    assert.equal(after, null);
  });

  it('pause blocks ticket entries and resume allows them again', async () => {
    await createGiveaway({ channel, type: 'ticket', prize: 'A', maxTicketsPerUser: 5 });
    const active = await getActiveGiveaway(channel);

    assert.equal(await pauseGiveaway(active!.id), true);
    const paused = await addTicketEntry({ channel, userId: 'u1', username: 'User1' });
    assert.equal(paused.ok, false);
    if (!paused.ok) assert.equal(paused.reason, 'paused');

    assert.equal(await resumeGiveaway(active!.id), true);
    const resumed = await addTicketEntry({ channel, userId: 'u1', username: 'User1' });
    assert.equal(resumed.ok, true);
  });

  it('reports why a redeem entry is rejected without silently dropping it', async () => {
    const noGiveaway = await addRedeemEntry({
      rewardId: 'reward-xyz',
      channel,
      userId: 'u1',
      username: 'User1',
      redemptionId: 'redeem-no-giveaway',
    });
    assert.equal(noGiveaway.reason, 'no_giveaway');

    const created = await createGiveaway({ channel, type: 'redeem', prize: 'A', rewardCost: 100 });
    if (!created.ok) throw new Error('expected create ok');
    await created.giveaway.update({ reward_id: 'reward-correct', status: 'paused' });

    const paused = await addRedeemEntry({
      rewardId: 'reward-correct',
      channel,
      userId: 'u1',
      username: 'User1',
      redemptionId: 'redeem-paused',
    });
    assert.equal(paused.reason, 'not_open');

    await created.giveaway.update({ status: 'open' });
    const mismatch = await addRedeemEntry({
      rewardId: 'reward-wrong',
      channel,
      userId: 'u1',
      username: 'User1',
      redemptionId: 'redeem-mismatch',
    });
    assert.equal(mismatch.reason, 'reward_mismatch');
  });

  it('removes every entry for one viewer without affecting other entrants', async () => {
    const created = await createGiveaway({ channel, type: 'redeem', prize: 'A', rewardCost: 100 });
    if (!created.ok) throw new Error('expected create ok');
    await created.giveaway.update({ reward_id: 'reward-xyz' });
    await addRedeemEntry({ rewardId: 'reward-xyz', channel, userId: 'u1', username: 'User1', redemptionId: 'r-1' });
    await addRedeemEntry({ rewardId: 'reward-xyz', channel, userId: 'u1', username: 'User1', redemptionId: 'r-2' });
    await addRedeemEntry({ rewardId: 'reward-xyz', channel, userId: 'u2', username: 'User2', redemptionId: 'r-3' });

    const removed = await removeEntrantEntries(created.giveaway.id, 'u1');

    assert.equal(removed, 2);
    const entries = await listEntries(created.giveaway.id);
    assert.equal(entries.total, 1);
    assert.deepEqual(entries.perUser, [{ userId: 'u2', username: 'User2', count: 1 }]);
  });

  it('removes only the requested number of entries for a viewer', async () => {
    const created = await createGiveaway({ channel, type: 'redeem', prize: 'A', rewardCost: 100 });
    if (!created.ok) throw new Error('expected create ok');
    await created.giveaway.update({ reward_id: 'reward-xyz' });
    for (const redemptionId of ['r-1', 'r-2', 'r-3']) {
      await addRedeemEntry({
        rewardId: 'reward-xyz',
        channel,
        userId: 'u1',
        username: 'User1',
        redemptionId,
      });
    }
    await addRedeemEntry({ rewardId: 'reward-xyz', channel, userId: 'u2', username: 'User2', redemptionId: 'r-4' });

    const removed = await removeEntrantEntries(created.giveaway.id, 'u1', 2);

    assert.equal(removed, 2);
    const entries = await listEntries(created.giveaway.id);
    assert.equal(entries.total, 2);
    assert.deepEqual(entries.perUser, [
      { userId: 'u1', username: 'User1', count: 1 },
      { userId: 'u2', username: 'User2', count: 1 },
    ]);
  });

  /** A redeem giveaway with one entry per listed user id (repeat an id for more). */
  async function redeemRound(userIds: string[], targetWinnerCount = 3, prize = 'Key') {
    const created = await createGiveaway({ channel, type: 'redeem', prize, rewardCost: 100, targetWinnerCount });
    if (!created.ok) throw new Error('expected create ok');
    await created.giveaway.update({ reward_id: 'rw' });
    await enter('rw', userIds);
    return created.giveaway.id;
  }

  let redemption = 0;
  async function enter(rewardId: string, userIds: string[]) {
    for (const userId of userIds) {
      redemption += 1;
      await addRedeemEntry({
        rewardId,
        channel,
        userId,
        username: userId.toUpperCase(),
        redemptionId: `${suffix}-${redemption}`,
      });
    }
  }

  async function draw(id: number, times: number) {
    for (let i = 0; i < times; i += 1) assert.equal((await drawWinner(id, () => 0)).ok, true);
  }

  const reload = async (id: number) => (await Giveaway.findByPk(id))!;
  const winnerIds = async (id: number) => parseWinners(await reload(id)).map((w) => w.userId);

  it('starting the next round keeps the old entries and winners and starts empty', async () => {
    const first = await redeemRound(['a', 'b'], 1);
    await draw(first, 1);

    const next = await startNextRound(first, 'rw2');
    assert.equal(next!.status, 'open');
    assert.equal(next!.round_number, 2);
    assert.equal(next!.reward_id, 'rw2');
    assert.equal(next!.prize, 'Key');
    assert.equal(next!.reward_cost, 100);
    assert.deepEqual(parseWinners(next!), []);
    assert.equal((await listEntries(next!.id)).total, 0);
    assert.equal((await getActiveGiveaway(channel))!.id, next!.id);

    assert.equal((await reload(first)).status, 'closed');
    assert.equal((await listEntries(first)).total, 2);
    assert.deepEqual(await winnerIds(first), ['a']);
    assert.equal(await startNextRound(first), null);
  });

  it('rerolling the first of three winners leaves the other two and their order untouched', async () => {
    const id = await redeemRound(['a', 'b', 'c', 'd']);
    await draw(id, 3);
    const before = parseWinners(await reload(id));

    const res = await rerollWinner(id, 'a', () => 0);
    assert.equal(res.ok, true);

    const after = parseWinners(await reload(id));
    assert.deepEqual(after.map((w) => w.userId), ['d', 'b', 'c']);
    assert.deepEqual(after.slice(1), before.slice(1));
    const [record] = parseRerolls(await reload(id));
    assert.deepEqual(
      [record.userId, record.replacedByUserId, record.slot, record.replacedByUsername],
      ['a', 'd', 1, 'D'],
    );
    assert.equal((await reload(id)).winner_user_id, 'd');
  });

  it('never picks a no-show again across successive rerolls', async () => {
    const id = await redeemRound(['a', 'b', 'c', 'd'], 1);
    await draw(id, 1);
    for (const noShow of ['a', 'b', 'c']) {
      assert.equal((await rerollWinner(id, noShow, () => 0)).ok, true);
    }
    assert.deepEqual(await winnerIds(id), ['d']);
    assert.deepEqual(parseRerolls(await reload(id)).map((r) => r.userId), ['a', 'b', 'c']);

    const stored = (await reload(id)).winners_json;
    const exhausted = await rerollWinner(id, 'd', () => 0);
    assert.equal(!exhausted.ok && exhausted.reason, 'all_won');
    assert.equal((await reload(id)).winners_json, stored);
    const drawn = await drawWinner(id, () => 0);
    assert.equal(!drawn.ok && drawn.reason, 'all_won');
  });

  it('gives a viewer one eligible slot per entry when rerolling', async () => {
    const id = await redeemRound(['a', 'b', 'b', 'b', 'c'], 1);
    await draw(id, 1);
    let slots = 0;
    await rerollWinner(id, 'a', (n) => {
      slots = n;
      return 3;
    });
    assert.equal(slots, 4);
    assert.deepEqual(await winnerIds(id), ['c']);
  });

  it('rerolls an ended giveaway without touching the active one', async () => {
    const old = await redeemRound(['a', 'b'], 1);
    await draw(old, 1);
    await closeGiveaway(old);

    const active = await redeemRound(['x', 'y'], 1);
    await draw(active, 1);
    const before = (await reload(active)).toJSON();

    assert.equal((await rerollWinner(old, 'a', () => 0)).ok, true);
    assert.deepEqual(await winnerIds(old), ['b']);
    assert.equal((await reload(old)).status, 'closed');
    assert.deepEqual((await reload(active)).toJSON(), before);
    assert.equal((await listEntries(active)).total, 2);

    const extra = await drawWinner(old, () => 0);
    assert.equal(!extra.ok && extra.reason, 'closed');
  });

  it('blocks rerolling a claimed winner until they are unclaimed', async () => {
    const id = await redeemRound(['a', 'b'], 1);
    await draw(id, 1);

    assert.equal((await setWinnerClaimed(id, 'a', true)).ok, true);
    assert.ok(parseWinners(await reload(id))[0].claimedAt);
    const blocked = await rerollWinner(id, 'a', () => 0);
    assert.equal(!blocked.ok && blocked.reason, 'claimed');
    assert.deepEqual(await winnerIds(id), ['a']);

    await setWinnerClaimed(id, 'a', false);
    assert.equal((await rerollWinner(id, 'a', () => 0)).ok, true);
    const missing = await setWinnerClaimed(id, 'a', true);
    assert.equal(!missing.ok && missing.reason, 'not_winner');
  });

  it('makes exactly one replacement when the same winner is rerolled twice at once', async () => {
    const id = await redeemRound(['a', 'b', 'c', 'd'], 1);
    await draw(id, 1);

    const results = await Promise.all([rerollWinner(id, 'a', () => 0), rerollWinner(id, 'a', () => 1)]);

    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal(parseRerolls(await reload(id)).length, 1);
    assert.equal((await winnerIds(id)).length, 1);
  });

  it('draws one winner when two draws expect the same winner count', async () => {
    const id = await redeemRound(['a', 'b', 'c']);

    const results = await Promise.all([drawWinner(id, () => 0, 0), drawWinner(id, () => 1, 0)]);

    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.ok(results.some((r) => !r.ok && r.reason === 'changed'));
    assert.equal((await winnerIds(id)).length, 1);
  });

  it('creates one active giveaway when two starts arrive at once', async () => {
    const results = await Promise.all([
      createGiveaway({ channel, type: 'ticket', prize: 'A' }),
      createGiveaway({ channel, type: 'ticket', prize: 'B' }),
    ]);

    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal(await Giveaway.count({ where: { channel } }), 1);
  });

  it('creates one new round when next round is requested twice at once', async () => {
    const id = await redeemRound(['a'], 1);

    const results = await Promise.all([startNextRound(id), startNextRound(id)]);

    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await Giveaway.count({ where: { channel } }), 2);
  });

  const announcement = async (id: number) => parseWinners(await reload(id))[0].announcement;

  async function setAnnouncement(id: number, status: string, ageMs: number) {
    const row = await reload(id);
    const [winner] = parseWinners(row);
    const at = new Date(Date.now() - ageMs).toISOString();
    await row.update({ winners_json: JSON.stringify([{ ...winner, announcement: { status, at } }]) });
  }

  it('lets only one of two simultaneous announcements through', async () => {
    const id = await redeemRound(['a', 'b'], 1);
    await draw(id, 1);

    const claims = await Promise.all([claimAnnouncement(id, 'a', false), claimAnnouncement(id, 'a', false)]);

    assert.equal(claims.filter((c) => c.ok && c.send).length, 1);
    assert.equal((await announcement(id))!.status, 'sending');
  });

  it('decides whether to send from how the last attempt ended', async () => {
    const id = await redeemRound(['a', 'b'], 1);
    await draw(id, 1);
    const minute = 60_000;
    const cases: [string, number, boolean, string][] = [
      ['failed', 0, false, 'send'],
      ['failed', 0, true, 'send'],
      ['sending', minute, false, 'sending'],
      ['sending', minute, true, 'still_sending'],
      ['sending', 4 * minute, false, 'unknown'],
      ['sending', 4 * minute, true, 'send'],
      ['unknown', 0, false, 'unknown'],
      ['unknown', 0, true, 'send'],
      ['sent', 1000, false, 'already_sent'],
      ['sent', 1000, true, 'just_announced'],
      ['sent', minute, false, 'already_sent'],
      ['sent', minute, true, 'send'],
    ];
    for (const [status, age, repeat, expected] of cases) {
      await setAnnouncement(id, status, age);
      const claim = await claimAnnouncement(id, 'a', repeat);
      const got = !claim.ok ? claim.reason : claim.send ? 'send' : claim.outcome;
      assert.equal(got, expected, `${status}, ${age}ms old, repeat ${repeat}`);
    }
  });

  it('records an outcome only for the claim that is still sending', async () => {
    const id = await redeemRound(['a', 'b'], 1);
    await draw(id, 1);
    const claim = await claimAnnouncement(id, 'a', false);
    if (!claim.ok || !claim.send) throw new Error('expected a claim');

    await recordAnnouncement(id, 'a', 'some-other-claim', 'sent');
    assert.equal((await announcement(id))!.status, 'sending');
    await recordAnnouncement(id, 'a', claim.stamp, 'failed', 'filtered');
    const recorded = (await announcement(id))!;
    assert.deepEqual([recorded.status, recorded.code], ['failed', 'filtered']);
    await recordAnnouncement(id, 'a', claim.stamp, 'sent');
    assert.equal((await announcement(id))!.status, 'failed');
  });

  it('never reopens or edits an ended giveaway', async () => {
    const id = await redeemRound(['a'], 1);
    assert.equal(await closeGiveaway(id), true);
    const before = (await reload(id)).toJSON();

    assert.equal(await closeGiveaway(id), false);
    assert.equal(await pauseGiveaway(id), false);
    assert.equal(await resumeGiveaway(id), false);
    assert.equal(await lockGiveaway(id), false);
    assert.equal(await updateGiveawaySettings(id, { prize: 'Changed' }), false);
    assert.equal(await removeEntrantEntries(id, 'a'), null);
    assert.deepEqual((await reload(id)).toJSON(), before);
    assert.equal((await listEntries(id)).total, 1);
  });

  it('queues the old reward with the new round, and never lists a live one', async () => {
    const id = await redeemRound(['a'], 1);
    const next = (await startNextRound(id, 'rw2'))!;
    await queueRewardCleanup(next.id, 'rw2');
    await queueRewardCleanup(next.id, 'orphan');
    await queueRewardCleanup(next.id, 'orphan');

    assert.deepEqual(await listRewardCleanups(channel), [
      { giveawayId: id, channel, rewardId: 'rw' },
      { giveawayId: next.id, channel, rewardId: 'orphan' },
    ]);
    await clearRewardCleanup(id, 'rw');
    await clearRewardCleanup(next.id, 'orphan');
    assert.deepEqual(await listRewardCleanups(channel), []);
  });

  it('counts history the same as the raw entries, including removed entrants', async () => {
    const first = await redeemRound(['a', 'a', 'b', 'c', 'd'], 2);
    await draw(first, 2); // a, b
    await rerollWinner(first, 'a', () => 0); // c replaces a
    await removeEntrantEntries(first, 'b'); // a current winner with no entries left
    const second = (await startNextRound(first))!.id;
    await enter('rw', ['a', 'e', 'e']);
    await closeGiveaway(second);

    const { items } = await listHistory(channel, { limit: 10 });
    assert.deepEqual(
      items.map((i) => [i.giveaway.id, i.entryCount, i.viewerCount, i.eligibleViewerCount]),
      [[second, 3, 2, 2], [first, 4, 3, 1]],
    );
    for (const item of items) {
      const rows = await GiveawayEntry.findAll({ where: { giveaway_id: item.giveaway.id } });
      const drawn = new Set([
        ...parseWinners(item.giveaway).map((w) => w.userId),
        ...parseRerolls(item.giveaway).map((r) => r.userId),
      ]);
      const viewers = new Set(rows.map((r) => r.user_id));
      assert.equal(item.entryCount, rows.length);
      assert.equal(item.viewerCount, viewers.size);
      assert.equal(item.eligibleViewerCount, [...viewers].filter((v) => !drawn.has(v)).length);
    }
  });

  it('uses the same number of queries for any history page size', async () => {
    for (let i = 0; i < 4; i += 1) {
      const id = await redeemRound(['a', 'b'], 1);
      await draw(id, 1);
      await closeGiveaway(id);
    }
    const count = async (limit: number) => {
      let queries = 0;
      const previous = (sequelize as any).options.logging;
      (sequelize as any).options.logging = () => { queries += 1; };
      try {
        assert.equal((await listHistory(channel, { limit })).items.length, limit);
      } finally {
        (sequelize as any).options.logging = previous;
      }
      return queries;
    };
    assert.equal(await count(1), 3);
    assert.equal(await count(4), 3);
  });

  it('words first draws and rerolls differently, naming the prize only once ended', async () => {
    const id = await redeemRound(['a', 'b', 'c', 'd'], 3, 'Steam key');
    await draw(id, 3);
    assert.equal(announcementText(await reload(id), 'b'), 'Giveaway winner #2 of 3: @B!');

    await rerollWinner(id, 'b', () => 0);
    assert.equal(announcementText(await reload(id), 'd'), 'Giveaway reroll: @D is the new winner #2 of 3!');
    await closeGiveaway(id);
    assert.equal(
      announcementText(await reload(id), 'd'),
      'Giveaway reroll (Steam key): @D is the new winner #2 of 3!',
    );
    assert.equal(announcementText(await reload(id), 'b'), null);
  });

  it('pages history, hides empty rows and keeps channels apart', async () => {
    const ids: number[] = [];
    for (const users of [['a'], [], ['b', 'b', 'c'], ['d']]) {
      const id = await redeemRound(users, 1);
      await closeGiveaway(id);
      ids.push(id);
    }
    await draw(await redeemRound(['z'], 1), 1);

    const firstPage = await listHistory(channel, { limit: 2 });
    assert.deepEqual(firstPage.items.map((i) => i.giveaway.id), [ids[3], ids[2]]);
    assert.equal(firstPage.nextCursor, ids[2]);
    const { entryCount, viewerCount, eligibleViewerCount } = firstPage.items[1];
    assert.deepEqual([entryCount, viewerCount, eligibleViewerCount], [3, 2, 2]);

    const secondPage = await listHistory(channel, { before: firstPage.nextCursor!, limit: 2 });
    assert.deepEqual(secondPage.items.map((i) => i.giveaway.id), [ids[0]]);
    assert.equal(secondPage.nextCursor, null);

    const other = `giveaway-test-other-${suffix}`;
    assert.deepEqual((await listHistory(other, { limit: 10 })).items, []);
    assert.equal(await getChannelGiveaway(other, ids[0]), null);
    assert.equal((await getChannelGiveaway(channel, ids[0]))!.id, ids[0]);
  });

  it('still reads and rerolls winners saved without the newer fields', async () => {
    const id = await redeemRound(['a', 'b'], 1);
    await (await reload(id)).update({
      status: 'closed',
      winners_json: JSON.stringify([{ userId: 'a', username: 'A', slot: 1 }]),
    });

    const [item] = (await listHistory(channel, { limit: 1 })).items;
    assert.equal(item.eligibleViewerCount, 1);
    assert.equal((await rerollWinner(id, 'a', () => 0)).ok, true);
    assert.deepEqual(await winnerIds(id), ['b']);
  });

  it('keeps every round rerollable through a full multi-winner lifecycle', async () => {
    const first = await redeemRound(['a', 'b', 'c', 'd', 'e', 'f'], 3);
    await draw(first, 3);
    await rerollWinner(first, 'b', () => 0);
    await rerollWinner(first, 'a', () => 0);
    assert.deepEqual(await winnerIds(first), ['e', 'd', 'c']);

    const second = (await startNextRound(first, 'rw-second'))!.id;
    await enter('rw-second', ['a', 'b', 'g']);
    await draw(second, 1);
    await closeGiveaway(second);
    assert.equal(await getActiveGiveaway(channel), null);

    assert.equal((await rerollWinner(first, 'c', () => 0)).ok, true);
    assert.equal((await rerollWinner(second, 'a', () => 0)).ok, true);

    assert.deepEqual(await winnerIds(first), ['e', 'd', 'f']);
    assert.deepEqual(await winnerIds(second), ['b']);
    assert.equal((await listEntries(first)).total, 6);
    assert.equal((await listEntries(second)).total, 3);
    const history = await listHistory(channel, { limit: 10 });
    assert.deepEqual(history.items.map((i) => i.giveaway.round_number), [2, 1]);
  });
});
