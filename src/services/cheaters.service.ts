// cheaters.service.ts
// The public cheater list: validation, admin writes and the two serializers.
import { Op, UniqueConstraintError } from 'sequelize';
import { Cheater, CheaterBoardEvent, CheaterClip, sequelize } from '@/db';
import { checkCheaterNow, loadBannedKeys, loadCachedBoard, readBoardMeta, type Board } from '@/services/cheaterTracking.service';
import { getLastActivity, getPlayerChanges, latestHistorySeason } from '@/services/leaderboardHistory.service';
import logger from '@/util/logger';

const NAME_PATTERN = /^[^\s#]{1,32}#\d{4}$/;
const MAX_NOTE = 500;
const MAX_ADMIN_NOTE = 2000;
const MAX_CLIP_TITLE = 120;
const MAX_CLIP_URL = 2000;
const TIMELINE_LIMIT = 50;
const PLAYING_WINDOW_MS = 30 * 60_000;
const PUBLIC_CACHE_MS = 30_000;

const CLIP_HOSTS = new Set([
  'clips.twitch.tv', 'twitch.tv', 'www.twitch.tv', 'm.twitch.tv',
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be',
  'medal.tv', 'www.medal.tv',
]);

export class CheaterError extends Error {
  constructor(readonly status: number, message: string, readonly existingId?: number) {
    super(message);
  }
}

// ── Validation ───────────────────────────────────────────────────────────────

function invalid(message: string): never {
  throw new CheaterError(400, message);
}

export function parseName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!NAME_PATTERN.test(name)) invalid('Use the full Embark name, name#1234');
  return name;
}

function parseStatus(value: unknown): 'suspected' | 'banned' {
  if (value !== 'suspected' && value !== 'banned') invalid('Status must be suspected or banned');
  return value;
}

function parseText(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string') invalid(`${label} must be text`);
  const text = value.trim();
  if (text.length > max) invalid(`${label} can be at most ${max} characters`);
  return text;
}

function parseClipUrl(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  const message = 'Clip links must be https links from Twitch, YouTube or Medal';
  // Compare the authority as typed: URL() silently drops a default port and rewrites backslashes.
  const authority = /^https:\/\/([^/?#\\]+)/i.exec(raw)?.[1].toLowerCase();
  if (!authority || raw.includes('\\') || raw.length > MAX_CLIP_URL || !CLIP_HOSTS.has(authority)) invalid(message);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalid(message);
  }
  if (url.hostname !== authority || url.pathname === '/') invalid(message);
  // The rest of twitch.tv is live channels and account pages, not clips.
  if (/^(www\.|m\.)?twitch\.tv$/.test(authority) && !/^\/(videos\/\d+|[^/]+\/(clip|video|v)\/[^/]+)\/?$/.test(url.pathname)) invalid(message);
  return url.href;
}

// Only the numeric link: a custom /id/ name can be changed and then claimed by someone else.
function parseSteamId(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : value;
  if (raw === '' || raw === null) return null;
  const match = typeof raw === 'string'
    ? /^https:\/\/(?:www\.)?steamcommunity\.com\/profiles\/(7656119\d{10})(?:[/?#]\S*)?$/i.exec(raw)
    : null;
  if (!match) invalid('Use the permanent Steam link: https://steamcommunity.com/profiles/ and a 17-digit ID');
  return match[1];
}

function parseClip(value: any): { url: string; title: string } {
  const url = parseClipUrl(value?.url);
  const title = parseText(value?.title, MAX_CLIP_TITLE, 'Clip title');
  if (!title) invalid('A clip needs a title');
  return { url, title };
}

// Only the fields present in the body, so an edit leaves the rest alone.
function parseFields(body: any) {
  const fields: Partial<{ player_name: string; player_key: string; status: string; public_note: string; admin_note: string; steam_id: string | null }> = {};
  if (body?.name !== undefined) {
    fields.player_name = parseName(body.name);
    fields.player_key = fields.player_name.toLowerCase();
  }
  if (body?.status !== undefined) fields.status = parseStatus(body.status);
  if (body?.note !== undefined) fields.public_note = parseText(body.note, MAX_NOTE, 'Public note');
  if (body?.adminNote !== undefined) fields.admin_note = parseText(body.adminNote, MAX_ADMIN_NOTE, 'Private note');
  if (body?.steamUrl !== undefined) fields.steam_id = parseSteamId(body.steamUrl);
  return fields;
}

// ── Reads ────────────────────────────────────────────────────────────────────

const iso = (value: Date | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

// Everything the serializers need for a set of entries, in a fixed number of queries.
async function loadContext(cheaters: Cheater[]) {
  const ids = cheaters.map(c => c.id);
  const [board, meta] = await Promise.all([loadCachedBoard(), readBoardMeta()]);
  const season = meta.season ?? await latestHistorySeason();

  const [clips, departures, activity] = await Promise.all([
    CheaterClip.findAll({ where: { cheater_id: { [Op.in]: ids } }, order: [['id', 'ASC']] }),
    board
      ? CheaterBoardEvent.findAll({ where: { cheater_id: { [Op.in]: ids }, season: board.season, type: 'left' }, order: [['id', 'ASC']] })
      : Promise.resolve([]),
    season === null ? Promise.resolve(new Map<string, Date>()) : getLastActivity(season, cheaters.map(c => c.player_key)),
  ]);

  const clipsById = new Map<number, CheaterClip[]>();
  for (const clip of clips) {
    const list = clipsById.get(clip.cheater_id);
    if (list) list.push(clip); else clipsById.set(clip.cheater_id, [clip]);
  }
  const leftById = new Map<number, Date>();
  for (const event of departures) leftById.set(event.cheater_id, event.at);

  return { board, updatedAt: meta.updatedAt, clipsById, leftById, activity, now: Date.now() };
}

type Context = Awaited<ReturnType<typeof loadContext>>;

function boardView(c: Cheater, board: Board | null, leftAt: Date | undefined) {
  if (!board || c.board_season !== board.season || c.on_board === null) {
    return { state: 'unknown' as const, rank: null, league: null, rankScore: null, leftAt: null };
  }
  if (c.on_board) {
    const player = board.players.get(c.player_key);
    return {
      state: 'on' as const,
      rank: player?.rank ?? c.last_rank,
      league: player?.league ?? null,
      rankScore: player?.rankScore ?? null,
      leftAt: null,
    };
  }
  // A departure older than the last sighting belongs to an earlier absence.
  const current = leftAt && (!c.last_seen_at || leftAt >= c.last_seen_at) ? leftAt : null;
  return { state: 'off' as const, rank: c.last_rank, league: null, rankScore: null, leftAt: iso(current) };
}

// Public fields are picked one by one so a new column can never leak by default.
function serializePublic(c: Cheater, context: Context) {
  const lastActive = context.activity.get(c.player_key) ?? null;
  return {
    id: c.id,
    name: c.player_name,
    status: c.status,
    note: c.public_note,
    steamUrl: c.steam_id ? `https://steamcommunity.com/profiles/${c.steam_id}` : null,
    board: boardView(c, context.board, context.leftById.get(c.id)),
    activity: {
      playing: lastActive !== null && context.now - lastActive.getTime() <= PLAYING_WINDOW_MS,
      lastActiveAt: iso(lastActive),
    },
    lastSeenAt: iso(c.last_seen_at),
    clips: (context.clipsById.get(c.id) ?? []).map(clip => ({ id: clip.id, url: clip.url, title: clip.title })),
    addedAt: new Date(c.created_at).toISOString(),
  };
}

const serializeAdminClip = (clip: CheaterClip) => ({ id: clip.id, url: clip.url, title: clip.title, addedBy: clip.added_by });

function serializeAdmin(c: Cheater, context: Context, banned: ReadonlySet<string>) {
  return {
    ...serializePublic(c, context),
    clips: (context.clipsById.get(c.id) ?? []).map(serializeAdminClip),
    adminNote: c.admin_note,
    createdBy: c.created_by,
    removedAt: iso(c.removed_at),
    onBanList: banned.has(c.player_key),
  };
}

const NEWEST_FIRST: [string, string][] = [['created_at', 'DESC'], ['id', 'DESC']];

let publicCache: { at: number; value: unknown } | null = null;
// Bumped on every write, so a read that started before it can't be cached after it.
let writes = 0;

export function clearPublicCheaterCache() {
  publicCache = null;
  writes++;
}

export async function listPublicCheaters() {
  if (publicCache && Date.now() - publicCache.at < PUBLIC_CACHE_MS) return publicCache.value;
  const startedAt = writes;
  const cheaters = await Cheater.findAll({ where: { removed_at: null }, order: NEWEST_FIRST });
  const context = await loadContext(cheaters);
  const value = { cheaters: cheaters.map(c => serializePublic(c, context)), updatedAt: context.updatedAt };
  if (startedAt === writes) publicCache = { at: Date.now(), value };
  return value;
}

export async function listAdminCheaters() {
  const cheaters = await Cheater.findAll({ order: NEWEST_FIRST });
  const [context, banned] = await Promise.all([loadContext(cheaters), loadBannedKeys()]);
  return cheaters.map(c => serializeAdmin(c, context, banned));
}

export async function getCheaterTimeline(id: number) {
  const cheater = await Cheater.findOne({ where: { id, removed_at: null } });
  if (!cheater) throw new CheaterError(404, 'Cheater not found');
  const season = (await readBoardMeta()).season ?? await latestHistorySeason();
  if (season === null) return [];

  const [changes, events] = await Promise.all([
    getPlayerChanges(season, cheater.player_key),
    CheaterBoardEvent.findAll({ where: { cheater_id: id, season } }),
  ]);
  return [
    ...changes.map(c => ({ type: 'played' as const, at: c.at.toISOString(), rank: c.rank, rankScore: c.rankScore, delta: c.delta })),
    ...events.map(e => ({ type: e.type, at: new Date(e.at).toISOString(), rank: e.rank })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, TIMELINE_LIMIT);
}

export async function lookupCheaterName(value: unknown) {
  const key = parseName(value).toLowerCase();
  const [board, banned] = await Promise.all([loadCachedBoard(), loadBannedKeys()]);
  // Saying "not on the board" without a board would send admins chasing a typo.
  if (!board) throw new CheaterError(503, 'The leaderboard is not available right now');
  const player = board.players.get(key);
  return {
    onBoard: player !== undefined,
    rank: player?.rank ?? null,
    league: player?.league ?? null,
    onBanList: banned.has(key),
  };
}

// ── Writes ───────────────────────────────────────────────────────────────────

async function findCheater(id: number): Promise<Cheater> {
  const cheater = await Cheater.findByPk(id);
  if (!cheater) throw new CheaterError(404, 'Cheater not found');
  return cheater;
}

function duplicate(existing: Cheater): CheaterError {
  const where = existing.removed_at ? 'in the removed names' : 'already listed';
  return new CheaterError(409, `${existing.player_name} is ${where}`, existing.id);
}

async function adminView(id: number) {
  const cheater = await findCheater(id);
  const [context, banned] = await Promise.all([loadContext([cheater]), loadBannedKeys()]);
  return serializeAdmin(cheater, context, banned);
}

// The write already succeeded; the next board update fills the state in if this fails.
async function checkBoard(id: number): Promise<void> {
  try {
    await checkCheaterNow(await findCheater(id));
  } catch (error) {
    logger.error(`[Cheaters] Board check failed for entry ${id}:`, error);
  }
}

/** Adds a name, or restores it if it was removed. */
export async function addCheater(body: any, actor: string) {
  const fields = parseFields({ ...body, name: body?.name ?? '' });
  if (body?.clips !== undefined && !Array.isArray(body.clips)) invalid('Clips must be a list');
  const clips = ((body?.clips ?? []) as unknown[]).map(parseClip);

  const existing = await Cheater.findOne({ where: { player_key: fields.player_key! } });
  if (existing && !existing.removed_at) throw duplicate(existing);

  let id: number;
  try {
    id = await sequelize.transaction(async transaction => {
      let cheaterId: number;
      if (existing) {
        // Nothing was tracked while removed, so the old board state can't be compared.
        await existing.update({ ...fields, removed_at: null, on_board: null }, { transaction });
        cheaterId = existing.id;
      } else {
        cheaterId = (await Cheater.create({ ...fields, created_by: actor }, { transaction })).id;
      }
      await CheaterClip.bulkCreate(clips.map(c => ({ ...c, cheater_id: cheaterId, added_by: actor })), { transaction });
      return cheaterId;
    });
  } catch (error) {
    if (!(error instanceof UniqueConstraintError)) throw error;
    const winner = await Cheater.findOne({ where: { player_key: fields.player_key! } });
    throw winner ? duplicate(winner) : error;
  }

  await checkBoard(id);
  clearPublicCheaterCache();
  return { restored: Boolean(existing), cheater: await adminView(id) };
}

export async function updateCheater(id: number, body: any) {
  const cheater = await findCheater(id);
  const fields = parseFields(body);
  // A different spelling is a different player; a change of letter case is not.
  const renamed = fields.player_key !== undefined && fields.player_key !== cheater.player_key;

  if (renamed) {
    const other = await Cheater.findOne({ where: { player_key: fields.player_key! } });
    if (other) throw duplicate(other);
  }

  try {
    await sequelize.transaction(async transaction => {
      if (renamed) {
        await CheaterBoardEvent.destroy({ where: { cheater_id: id }, transaction });
        Object.assign(fields, { on_board: null, board_season: null, last_rank: null, last_seen_at: null });
        // The old link belongs to the old player.
        if (fields.steam_id === undefined) fields.steam_id = null;
      }
      await cheater.update(fields, { transaction });
    });
  } catch (error) {
    if (!(error instanceof UniqueConstraintError)) throw error;
    const winner = await Cheater.findOne({ where: { player_key: fields.player_key! } });
    throw winner ? duplicate(winner) : error;
  }

  if (renamed) await checkBoard(id);
  clearPublicCheaterCache();
  return adminView(id);
}

export async function removeCheater(id: number): Promise<string> {
  const cheater = await findCheater(id);
  if (cheater.removed_at) throw new CheaterError(404, 'Cheater not found');
  await cheater.update({ removed_at: new Date() });
  clearPublicCheaterCache();
  return cheater.player_name;
}

export async function restoreCheater(id: number) {
  const cheater = await findCheater(id);
  if (cheater.removed_at) {
    await cheater.update({ removed_at: null, on_board: null });
    await checkBoard(id);
    clearPublicCheaterCache();
  }
  return adminView(id);
}

export async function addCheaterClip(id: number, body: unknown, actor: string) {
  const cheater = await findCheater(id);
  const clip = await CheaterClip.create({ ...parseClip(body), cheater_id: id, added_by: actor });
  clearPublicCheaterCache();
  return { name: cheater.player_name, clip: serializeAdminClip(clip) };
}

export async function deleteCheaterClip(id: number, clipId: number): Promise<string> {
  const cheater = await findCheater(id);
  const deleted = await CheaterClip.destroy({ where: { id: clipId, cheater_id: id } });
  if (!deleted) throw new CheaterError(404, 'Clip not found');
  clearPublicCheaterCache();
  return cheater.player_name;
}
