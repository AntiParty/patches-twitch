/**
 * Giveaway service — the shared draw engine for both giveaway types.
 *
 * A giveaway is an ordered list of entry "slots". Drawing picks a
 * cryptographically-random slot; the user on that slot wins. Ticket entries and
 * redeem entries both become rows here, so more tickets/redeems == more chances.
 */
import crypto from 'crypto';
import { Op, Transaction, col, fn, literal } from 'sequelize';
import { Giveaway, GiveawayEntry, sequelize } from '../db';

/** Random integer in [0, n). Injectable so tests are deterministic. */
export type Rng = (n: number) => number;
const defaultRng: Rng = (n) => crypto.randomInt(0, n);

function normalizeChannel(channel: string): string {
  return channel.replace(/^#/, '').toLowerCase();
}

export interface CreateGiveawayInput {
  channel: string;
  type: 'ticket' | 'redeem';
  prize?: string | null;
  maxTicketsPerUser?: number;
  targetWinnerCount?: number;
  rewardCost?: number | null;
  maxPerUserPerStream?: number | null;
  maxPerStream?: number | null;
  cooldownSeconds?: number | null;
}

export interface GiveawayWinnerRecord {
  userId: string;
  username: string;
  slot: number;
  drawnAt?: string;
  announcement?: GiveawayAnnouncement;
  claimedAt?: string;
}

export type AnnouncementStatus = 'sending' | 'sent' | 'failed' | 'unknown';

export interface GiveawayAnnouncement {
  status: AnnouncementStatus;
  at: string;
  code?: string;
}

export interface GiveawayRerollRecord {
  userId: string;
  username: string;
  slot: number;
  replacedByUserId: string;
  replacedByUsername: string;
  at: string;
}

export type CreateGiveawayResult =
  | { ok: true; giveaway: Giveaway }
  | { ok: false; reason: 'already_active' };

/** The channel's current giveaway (open or drawn), or null once closed. */
export async function getActiveGiveaway(channel: string): Promise<Giveaway | null> {
  return Giveaway.findOne({
    where: { channel: normalizeChannel(channel), status: { [Op.ne]: 'closed' } },
    order: [['id', 'DESC']],
  });
}

// IMMEDIATE takes the write lock up front, so a check inside the transaction
// still holds at the insert, across both the web and bot processes.
function writeTransaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
  return sequelize.transaction({ type: Transaction.TYPES.IMMEDIATE }, work);
}

export async function createGiveaway(input: CreateGiveawayInput): Promise<CreateGiveawayResult> {
  const channel = normalizeChannel(input.channel);
  return writeTransaction<CreateGiveawayResult>(async (transaction) => {
    const existing = await Giveaway.findOne({
      where: { channel, status: { [Op.ne]: 'closed' } },
      transaction,
    });
    if (existing) return { ok: false, reason: 'already_active' };

    const giveaway = await Giveaway.create({
      channel,
      type: input.type,
      status: 'open',
      prize: input.prize ?? null,
      max_tickets_per_user: input.maxTicketsPerUser ?? 1,
      // 0 = unlimited respins (chat giveaways); N>0 = a fixed target (channel points).
      target_winner_count: Math.max(0, Math.floor(input.targetWinnerCount ?? 1)),
      winners_json: '[]',
      reward_cost: input.rewardCost ?? null,
      max_per_user_per_stream: input.maxPerUserPerStream ?? null,
      max_per_stream: input.maxPerStream ?? null,
      cooldown_seconds: input.cooldownSeconds ?? null,
      created_at: new Date(),
    }, { transaction });
    return { ok: true, giveaway };
  });
}

export interface AddTicketInput {
  channel: string;
  userId: string;
  username: string;
}

export type AddTicketResult =
  | { ok: true }
  | { ok: false; reason: 'no_giveaway' | 'wrong_type' | 'paused' | 'locked' | 'already_entered' };

// One entry per person — everyone gets equal odds, no weighted tickets.
export async function addTicketEntry(input: AddTicketInput): Promise<AddTicketResult> {
  const channel = normalizeChannel(input.channel);
  const giveaway = await getActiveGiveaway(channel);
  if (!giveaway) return { ok: false, reason: 'no_giveaway' };
  if (giveaway.type !== 'ticket') return { ok: false, reason: 'wrong_type' };
  if (giveaway.status === 'paused') return { ok: false, reason: 'paused' };
  if (giveaway.status === 'locked' || giveaway.status === 'drawn') return { ok: false, reason: 'locked' };
  if (giveaway.status !== 'open') return { ok: false, reason: 'no_giveaway' };

  const existing = await GiveawayEntry.count({
    where: { giveaway_id: giveaway.id, user_id: input.userId },
  });
  if (existing >= 1) return { ok: false, reason: 'already_entered' };

  await GiveawayEntry.create({
    giveaway_id: giveaway.id,
    user_id: input.userId,
    username: input.username,
    created_at: new Date(),
  });
  return { ok: true };
}

export interface AddRedeemInput {
  rewardId: string;
  channel: string;
  userId: string;
  username: string;
  redemptionId: string;
}

export type AddRedeemResult =
  | { ok: true; duplicate: false; reason: 'inserted' }
  | { ok: true; duplicate: true; reason: 'duplicate' }
  | {
      ok: false;
      duplicate: false;
      reason: 'no_giveaway' | 'wrong_type' | 'not_open' | 'reward_mismatch';
    };

/** Insert a redeem slot, idempotent on redemptionId (Twitch may retry deliveries). */
export async function addRedeemEntry(input: AddRedeemInput): Promise<AddRedeemResult> {
  const channel = normalizeChannel(input.channel);
  const giveaway = await getActiveGiveaway(channel);
  if (!giveaway) return { ok: false, duplicate: false, reason: 'no_giveaway' };
  if (giveaway.type !== 'redeem') return { ok: false, duplicate: false, reason: 'wrong_type' };
  if (giveaway.status !== 'open') return { ok: false, duplicate: false, reason: 'not_open' };
  if (giveaway.reward_id && giveaway.reward_id !== input.rewardId) {
    return { ok: false, duplicate: false, reason: 'reward_mismatch' };
  }

  const [, created] = await GiveawayEntry.findOrCreate({
    where: { giveaway_id: giveaway.id, redemption_id: input.redemptionId },
    defaults: {
      giveaway_id: giveaway.id,
      user_id: input.userId,
      username: input.username,
      redemption_id: input.redemptionId,
      created_at: new Date(),
    },
  });
  return created
    ? { ok: true, duplicate: false, reason: 'inserted' }
    : { ok: true, duplicate: true, reason: 'duplicate' };
}

export interface ListEntriesResult {
  entries: GiveawayEntry[];
  perUser: { userId: string; username: string; count: number }[];
  total: number;
}

export async function listEntries(giveawayId: number): Promise<ListEntriesResult> {
  const entries = await GiveawayEntry.findAll({
    where: { giveaway_id: giveawayId },
    order: [['id', 'ASC']],
  });
  const byUser = new Map<string, { userId: string; username: string; count: number }>();
  for (const e of entries) {
    const existing = byUser.get(e.user_id);
    if (existing) existing.count += 1;
    else byUser.set(e.user_id, { userId: e.user_id, username: e.username, count: 1 });
  }
  return {
    entries,
    perUser: [...byUser.values()].sort((a, b) => b.count - a.count),
    total: entries.length,
  };
}

/**
 * Remove all, or a limited number of the newest, draw slots belonging to one viewer.
 * Null when the giveaway has ended: its entry list is history.
 */
export async function removeEntrantEntries(
  giveawayId: number,
  userId: string,
  amount?: number,
): Promise<number | null> {
  return writeTransaction(async (transaction) => {
    const giveaway = await Giveaway.findByPk(giveawayId, { transaction });
    if (!giveaway || giveaway.status === 'closed') return null;
    if (amount !== undefined) {
      const limit = Math.max(0, Math.floor(amount));
      if (limit === 0) return 0;
      const entries = await GiveawayEntry.findAll({
        attributes: ['id'],
        where: { giveaway_id: giveawayId, user_id: userId },
        order: [['id', 'DESC']],
        limit,
        transaction,
      });
      const ids = entries.map((entry) => entry.id);
      if (ids.length === 0) return 0;
      return GiveawayEntry.destroy({ where: { id: { [Op.in]: ids } }, transaction });
    }
    return GiveawayEntry.destroy({
      where: { giveaway_id: giveawayId, user_id: userId },
      transaction,
    });
  });
}

export async function countEntries(giveawayId: number): Promise<number> {
  return GiveawayEntry.count({ where: { giveaway_id: giveawayId } });
}

export interface PickedWinner {
  ok: true;
  username: string;
  userId: string;
  slot: number;
  total: number;
  winnerCount: number;
  target: number;
}

export type DrawResult =
  | PickedWinner
  | { ok: false; reason: 'no_entries' | 'all_won' | 'not_found' | 'changed' | 'closed' | 'claimed' | 'not_winner' | 'conflict' };

export type RerollResult =
  | PickedWinner
  | { ok: false; reason: 'not_found' | 'not_winner' | 'claimed' | 'no_entries' | 'all_won' | 'conflict' };

function parseList<T>(json: string | null | undefined): T[] {
  try {
    const parsed = JSON.parse(json || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function parseWinners(giveaway: Giveaway): GiveawayWinnerRecord[] {
  return parseList<GiveawayWinnerRecord>(giveaway.winners_json);
}

export function parseRerolls(giveaway: Giveaway): GiveawayRerollRecord[] {
  return parseList<GiveawayRerollRecord>(giveaway.rerolls_json);
}

/** Everyone who can no longer be picked: current winners and everyone rerolled. */
function drawnUserIds(winners: GiveawayWinnerRecord[], rerolls: GiveawayRerollRecord[]): Set<string> {
  return new Set([...winners.map((w) => w.userId), ...rerolls.map((r) => r.userId)]);
}

interface WinnerState {
  giveaway: Giveaway;
  winners: GiveawayWinnerRecord[];
  rerolls: GiveawayRerollRecord[];
}

/** `save: null` means there is nothing to write. */
interface WinnerChange<T> {
  save: Record<string, unknown> | null;
  result: T;
}

/**
 * The only way winners change. The write applies only if the row still holds what
 * was read, so two requests can't both act on the same state. Status is part of
 * the check so a giveaway closed in between is never reopened.
 */
async function changeWinners<T>(
  giveawayId: number,
  compute: (state: WinnerState) => Promise<WinnerChange<T>> | WinnerChange<T>,
): Promise<T | { ok: false; reason: 'not_found' | 'conflict' }> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const giveaway = await Giveaway.findByPk(giveawayId);
    if (!giveaway) return { ok: false, reason: 'not_found' };
    const { save, result } = await compute({
      giveaway,
      winners: parseWinners(giveaway),
      rerolls: parseRerolls(giveaway),
    });
    if (!save) return result;
    const [updated] = await Giveaway.update(save, {
      where: {
        id: giveawayId,
        status: giveaway.status,
        winners_json: giveaway.winners_json,
        rerolls_json: giveaway.rerolls_json,
      },
    });
    if (updated > 0) return result;
  }
  return { ok: false, reason: 'conflict' };
}

/** Every entry row is one chance, so viewers with more entries are more likely. */
async function pickEntry(
  giveawayId: number,
  excludeIds: Set<string>,
  rng: Rng,
): Promise<{ record: GiveawayWinnerRecord; total: number } | 'no_entries' | 'all_won'> {
  const all = await GiveawayEntry.findAll({
    where: { giveaway_id: giveawayId },
    order: [['id', 'ASC']],
  });
  if (all.length === 0) return 'no_entries';
  const eligible = all.filter((e) => !excludeIds.has(e.user_id));
  if (eligible.length === 0) return 'all_won';

  const winner = eligible[rng(eligible.length)];
  // slot is the position within the full ordered entry list (1-based).
  const slot = all.findIndex((e) => e.id === winner.id) + 1;
  return {
    record: { userId: winner.user_id, username: winner.username, slot, drawnAt: new Date().toISOString() },
    total: all.length,
  };
}

function latestWinnerColumns(record: GiveawayWinnerRecord) {
  return {
    winner_user_id: record.userId,
    winner_username: record.username,
    winner_slot: record.slot,
    drawn_at: new Date(),
  };
}

/**
 * Draw the next winner. `expectedWinnerCount` is how many winners the caller saw,
 * which stops a double-click or stale tab from drawing an extra one.
 */
export async function drawWinner(
  giveawayId: number,
  rng: Rng = defaultRng,
  expectedWinnerCount?: number,
): Promise<DrawResult> {
  return changeWinners<DrawResult>(giveawayId, async ({ giveaway, winners, rerolls }) => {
    const fail = (reason: 'closed' | 'changed' | 'no_entries' | 'all_won') => ({
      save: null,
      result: { ok: false as const, reason },
    });
    if (giveaway.status === 'closed') return fail('closed');
    if (expectedWinnerCount !== undefined && expectedWinnerCount !== winners.length) return fail('changed');

    const picked = await pickEntry(giveawayId, drawnUserIds(winners, rerolls), rng);
    if (typeof picked === 'string') return fail(picked);

    const next = [...winners, picked.record];
    return {
      save: { status: 'drawn', winners_json: JSON.stringify(next), ...latestWinnerColumns(picked.record) },
      result: {
        ok: true,
        username: picked.record.username,
        userId: picked.record.userId,
        slot: picked.record.slot,
        total: picked.total,
        winnerCount: next.length,
        target: giveaway.target_winner_count,
      },
    };
  });
}

/** Replace one winner (e.g. they didn't respond). Works on ended giveaways too. */
export async function rerollWinner(
  giveawayId: number,
  userId: string,
  rng: Rng = defaultRng,
): Promise<RerollResult> {
  return changeWinners<RerollResult>(giveawayId, async ({ giveaway, winners, rerolls }) => {
    const fail = (reason: 'not_winner' | 'claimed' | 'no_entries' | 'all_won') => ({
      save: null,
      result: { ok: false as const, reason },
    });
    const index = winners.findIndex((w) => w.userId === userId);
    if (index < 0) return fail('not_winner');
    const replaced = winners[index];
    if (replaced.claimedAt) return fail('claimed');

    const picked = await pickEntry(giveawayId, drawnUserIds(winners, rerolls), rng);
    if (typeof picked === 'string') return fail(picked);

    const next = winners.map((w, i) => (i === index ? picked.record : w));
    const history: GiveawayRerollRecord[] = [
      ...rerolls,
      {
        userId: replaced.userId,
        username: replaced.username,
        slot: replaced.slot,
        replacedByUserId: picked.record.userId,
        replacedByUsername: picked.record.username,
        at: new Date().toISOString(),
      },
    ];
    return {
      save: {
        status: giveaway.status === 'closed' ? 'closed' : 'drawn',
        winners_json: JSON.stringify(next),
        rerolls_json: JSON.stringify(history),
        ...latestWinnerColumns(picked.record),
      },
      result: {
        ok: true,
        username: picked.record.username,
        userId: picked.record.userId,
        slot: picked.record.slot,
        total: picked.total,
        winnerCount: next.length,
        target: giveaway.target_winner_count,
      },
    };
  });
}

export type ClaimResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'not_winner' | 'conflict' };

export async function setWinnerClaimed(
  giveawayId: number,
  userId: string,
  claimed: boolean,
): Promise<ClaimResult> {
  return changeWinners<ClaimResult>(giveawayId, ({ winners }) => {
    const winner = winners.find((w) => w.userId === userId);
    if (!winner) return { save: null, result: { ok: false, reason: 'not_winner' } };
    if (Boolean(winner.claimedAt) === claimed) return { save: null, result: { ok: true } };
    if (claimed) winner.claimedAt = new Date().toISOString();
    else delete winner.claimedAt;
    return { save: { winners_json: JSON.stringify(winners) }, result: { ok: true } };
  });
}

const REPEAT_ANNOUNCEMENT_MS = 30_000;
/** A claim older than this was left by a process that died while sending. */
const STUCK_SENDING_MS = 3 * 60_000;

export type AnnouncementClaim =
  | { ok: true; send: true; stamp: string }
  | { ok: true; send: false; outcome: 'already_sent' | 'sending' | 'unknown' }
  | { ok: false; reason: 'not_found' | 'not_winner' | 'conflict' | 'still_sending' | 'just_announced' };

/**
 * Mark a winner as being announced before the message goes out, so it is only sent once.
 * `repeat` is the announce button; without it (the automatic announcement) only a
 * winner who was never announced, or whose message certainly failed, is sent.
 */
export async function claimAnnouncement(
  giveawayId: number,
  userId: string,
  repeat: boolean,
): Promise<AnnouncementClaim> {
  return changeWinners<AnnouncementClaim>(giveawayId, ({ winners }) => {
    const winner = winners.find((w) => w.userId === userId);
    if (!winner) return { save: null, result: { ok: false, reason: 'not_winner' } };

    const previous = winner.announcement;
    const now = Date.now();
    const skip = (result: AnnouncementClaim) => ({ save: null, result });
    if (previous && previous.status !== 'failed') {
      const age = now - Date.parse(previous.at);
      if (previous.status === 'sending' && age < STUCK_SENDING_MS) {
        return skip(repeat
          ? { ok: false, reason: 'still_sending' }
          : { ok: true, send: false, outcome: 'sending' });
      }
      if (!repeat) {
        return skip({ ok: true, send: false, outcome: previous.status === 'sent' ? 'already_sent' : 'unknown' });
      }
      if (previous.status === 'sent' && age < REPEAT_ANNOUNCEMENT_MS) {
        return skip({ ok: false, reason: 'just_announced' });
      }
    }

    const stamp = new Date(now).toISOString();
    winner.announcement = { status: 'sending', at: stamp };
    return { save: { winners_json: JSON.stringify(winners) }, result: { ok: true, send: true, stamp } };
  });
}

/** Record what happened to a claimed announcement, unless the winner changed meanwhile. */
export async function recordAnnouncement(
  giveawayId: number,
  userId: string,
  stamp: string,
  status: Exclude<AnnouncementStatus, 'sending'>,
  code?: string,
): Promise<void> {
  await changeWinners<void>(giveawayId, ({ winners }) => {
    const winner = winners.find((w) => w.userId === userId);
    if (winner?.announcement?.status !== 'sending' || winner.announcement.at !== stamp) {
      return { save: null, result: undefined };
    }
    winner.announcement = { status, at: new Date().toISOString(), ...(code ? { code } : {}) };
    return { save: { winners_json: JSON.stringify(winners) }, result: undefined };
  });
}

/** The chat line for one current winner, or null if that viewer isn't one. */
export function announcementText(giveaway: Giveaway, userId: string): string | null {
  const winners = parseWinners(giveaway);
  const index = winners.findIndex((w) => w.userId === userId);
  if (index < 0) return null;
  const { username } = winners[index];
  const target = giveaway.target_winner_count;
  const place = target > 1 ? ` #${index + 1} of ${target}` : '';

  if (!parseRerolls(giveaway).some((r) => r.replacedByUserId === userId)) {
    return `Giveaway winner${place}: @${username}!`;
  }
  // Name the prize of an ended giveaway so chat doesn't mistake it for the live one.
  const prize = giveaway.status === 'closed' && giveaway.prize ? ` (${giveaway.prize})` : '';
  return `Giveaway reroll${prize}: @${username} is the new winner${place}!`;
}

/**
 * Close this round and open the next with the same settings. Entries stay on the
 * closed row. Returns null if the round was already closed.
 */
export async function startNextRound(giveawayId: number, rewardId?: string): Promise<Giveaway | null> {
  return writeTransaction(async (transaction) => {
    const [closed] = await Giveaway.update(
      { status: 'closed', closed_at: new Date() },
      { where: { id: giveawayId, status: { [Op.ne]: 'closed' } }, transaction },
    );
    if (!closed) return null;
    const previous = await Giveaway.findByPk(giveawayId, { transaction, rejectOnEmpty: true });
    // Queued in the same commit that stops it being the live reward, so a crash can't lose it.
    if (rewardId && previous.reward_id && previous.reward_id !== rewardId) {
      await queueCleanup(previous, previous.reward_id, transaction);
    }
    return Giveaway.create({
      channel: previous.channel,
      type: previous.type,
      status: 'open',
      prize: previous.prize,
      max_tickets_per_user: previous.max_tickets_per_user,
      target_winner_count: previous.target_winner_count,
      winners_json: '[]',
      rerolls_json: '[]',
      round_number: previous.round_number + 1,
      reward_id: rewardId ?? previous.reward_id,
      reward_cost: previous.reward_cost,
      max_per_user_per_stream: previous.max_per_user_per_stream,
      max_per_stream: previous.max_per_stream,
      cooldown_seconds: previous.cooldown_seconds,
      created_at: new Date(),
    }, { transaction });
  });
}

async function queueCleanup(giveaway: Giveaway, rewardId: string, transaction: Transaction) {
  const queued = parseList<string>(giveaway.reward_cleanup_json);
  if (queued.includes(rewardId)) return;
  await giveaway.update({ reward_cleanup_json: JSON.stringify([...queued, rewardId]) }, { transaction });
}

/** Remember a Twitch reward that still has to be deleted. */
export async function queueRewardCleanup(giveawayId: number, rewardId: string): Promise<void> {
  await writeTransaction(async (transaction) => {
    const giveaway = await Giveaway.findByPk(giveawayId, { transaction });
    if (giveaway) await queueCleanup(giveaway, rewardId, transaction);
  });
}

export async function clearRewardCleanup(giveawayId: number, rewardId: string): Promise<void> {
  await writeTransaction(async (transaction) => {
    const giveaway = await Giveaway.findByPk(giveawayId, { transaction });
    if (!giveaway) return;
    const queued = parseList<string>(giveaway.reward_cleanup_json);
    if (!queued.includes(rewardId)) return;
    await giveaway.update(
      { reward_cleanup_json: JSON.stringify(queued.filter((id) => id !== rewardId)) },
      { transaction },
    );
  });
}

/** True while a giveaway that hasn't ended relies on this reward. */
export async function isActiveReward(rewardId: string): Promise<boolean> {
  return (await Giveaway.count({ where: { reward_id: rewardId, status: { [Op.ne]: 'closed' } } })) > 0;
}

export interface RewardCleanup {
  giveawayId: number;
  channel: string;
  rewardId: string;
}

/** Rewards waiting to be deleted. A live giveaway's reward is never listed. */
export async function listRewardCleanups(channel?: string): Promise<RewardCleanup[]> {
  return writeTransaction(async (transaction) => {
    const rows = await Giveaway.findAll({
      where: {
        reward_cleanup_json: { [Op.ne]: '[]' },
        ...(channel ? { channel: normalizeChannel(channel) } : {}),
      },
      order: [['id', 'ASC']],
      transaction,
    });
    const items = rows.flatMap((row) => parseList<string>(row.reward_cleanup_json)
      .map((rewardId) => ({ giveawayId: row.id, channel: row.channel, rewardId })));
    if (items.length === 0) return [];
    const live = await Giveaway.findAll({
      attributes: ['reward_id'],
      where: { reward_id: { [Op.in]: items.map((i) => i.rewardId) }, status: { [Op.ne]: 'closed' } },
      transaction,
    });
    const liveIds = new Set(live.map((row) => row.reward_id));
    return items.filter((item) => !liveIds.has(item.rewardId));
  });
}

/** A giveaway by id, only if it belongs to the channel. */
export async function getChannelGiveaway(channel: string, giveawayId: number): Promise<Giveaway | null> {
  return Giveaway.findOne({ where: { id: giveawayId, channel: normalizeChannel(channel) } });
}

export interface HistoryItem {
  giveaway: Giveaway;
  entryCount: number;
  viewerCount: number;
  eligibleViewerCount: number;
}

/** Ended giveaways and finished rounds, newest first. `before` is an id cursor. */
export async function listHistory(
  channel: string,
  { before, limit }: { before?: number; limit: number },
): Promise<{ items: HistoryItem[]; nextCursor: number | null }> {
  const rows = await Giveaway.findAll({
    where: {
      channel: normalizeChannel(channel),
      status: 'closed',
      ...(before ? { id: { [Op.lt]: before } } : {}),
      // Skip rows with nothing in them, such as a start that failed.
      [Op.and]: literal(
        "(`Giveaway`.`winners_json` != '[]' OR EXISTS (SELECT 1 FROM `GiveawayEntries` AS e WHERE e.`giveaway_id` = `Giveaway`.`id`))",
      ),
    },
    order: [['id', 'DESC']],
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);

  // Counted in the database: old entry lists can be large and are never needed here.
  const ids = page.map((g) => g.id);
  const drawn = new Map(page.map((g) => [g.id, drawnUserIds(parseWinners(g), parseRerolls(g))]));
  const counts = ids.length === 0 ? [] : await GiveawayEntry.findAll({
    attributes: [
      'giveaway_id',
      [fn('COUNT', literal('*')), 'entries'],
      [fn('COUNT', fn('DISTINCT', col('user_id'))), 'viewers'],
    ],
    where: { giveaway_id: ids },
    group: ['giveaway_id'],
    raw: true,
  }) as unknown as { giveaway_id: number; entries: number; viewers: number }[];

  // A drawn viewer only counts against eligibility while their entries are still there.
  const drawnAnywhere = [...new Set([...drawn.values()].flatMap((set) => [...set]))];
  const present = drawnAnywhere.length === 0 ? [] : await GiveawayEntry.findAll({
    attributes: ['giveaway_id', 'user_id'],
    where: { giveaway_id: ids, user_id: drawnAnywhere },
    group: ['giveaway_id', 'user_id'],
    raw: true,
  }) as unknown as { giveaway_id: number; user_id: string }[];

  const countsById = new Map(counts.map((c) => [c.giveaway_id, c]));
  const drawnPresent = new Map<number, number>();
  for (const { giveaway_id, user_id } of present) {
    if (drawn.get(giveaway_id)?.has(user_id)) {
      drawnPresent.set(giveaway_id, (drawnPresent.get(giveaway_id) ?? 0) + 1);
    }
  }

  const items = page.map((giveaway) => {
    const row = countsById.get(giveaway.id);
    const viewerCount = Number(row?.viewers ?? 0);
    return {
      giveaway,
      entryCount: Number(row?.entries ?? 0),
      viewerCount,
      eligibleViewerCount: viewerCount - (drawnPresent.get(giveaway.id) ?? 0),
    };
  });
  return { items, nextCursor: rows.length > limit ? page[page.length - 1].id : null };
}

/**
 * Status changes are single conditional updates, so a late request can never
 * reopen a giveaway that has since ended. False when nothing was changed.
 */
async function updateWhere(
  giveawayId: number,
  status: Giveaway['status'][] | 'not_closed',
  fields: Record<string, unknown>,
): Promise<boolean> {
  const [updated] = await Giveaway.update(fields, {
    where: { id: giveawayId, status: status === 'not_closed' ? { [Op.ne]: 'closed' } : status },
  });
  return updated > 0;
}

export async function closeGiveaway(giveawayId: number): Promise<boolean> {
  return updateWhere(giveawayId, 'not_closed', { status: 'closed', closed_at: new Date() });
}

/** Pause a running giveaway so new entries/redeems are refused. No-op if already drawn/closed. */
export async function pauseGiveaway(giveawayId: number): Promise<boolean> {
  return updateWhere(giveawayId, ['open'], { status: 'paused' });
}

/** Resume a paused giveaway so entries/redeems are accepted again. */
export async function resumeGiveaway(giveawayId: number): Promise<boolean> {
  return updateWhere(giveawayId, ['paused'], { status: 'open' });
}

/**
 * Close entries: freeze the entrant list so no new entries are accepted, while
 * keeping the giveaway drawable. Winners are then spun from whoever entered.
 */
export async function lockGiveaway(giveawayId: number): Promise<boolean> {
  return updateWhere(giveawayId, ['open', 'paused'], { status: 'locked' });
}

/** Save edited settings, unless the giveaway has ended. */
export async function updateGiveawaySettings(
  giveawayId: number,
  fields: Record<string, unknown>,
): Promise<boolean> {
  if (Object.keys(fields).length === 0) {
    return (await Giveaway.count({ where: { id: giveawayId, status: { [Op.ne]: 'closed' } } })) > 0;
  }
  return updateWhere(giveawayId, 'not_closed', fields);
}
