/**
 * Channel Points reward helpers for the redeem giveaway.
 *
 * Creates/disables a custom channel-point reward on the broadcaster's channel
 * using their stored user token, refreshing once on 401. All calls require the
 * `channel:manage:redemptions` scope; callers that don't have it should surface
 * a re-auth prompt rather than proceed.
 */
import axios from 'axios';
import { TWITCH_HTTP_TIMEOUT_MS } from '@/util/httpTimeouts';
import { Channel } from '@/db';
import { decryptChannelAccessToken, refreshAccessToken } from '@/util/twitchUtils';
import logger from '@/util/logger';
import { isActiveReward } from '@/services/giveaway.service';
import type {
  RecoverableRedemptionStatus,
  TwitchRewardRedemptionPage,
} from '@/services/giveawayRedemptionRecovery.service';

const MANAGE_SCOPE = 'channel:manage:redemptions';
const REWARDS_URL = 'https://api.twitch.tv/helix/channel_points/custom_rewards';

export function parseRewardRedemptionsPage(payload: any): TwitchRewardRedemptionPage {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const cursor = typeof payload?.pagination?.cursor === 'string' && payload.pagination.cursor
    ? payload.pagination.cursor
    : null;

  return {
    redemptions: rows.map((row: any) => ({
      id: typeof row?.id === 'string' ? row.id : '',
      userId: typeof row?.user_id === 'string' ? row.user_id : '',
      username:
        typeof row?.user_name === 'string' && row.user_name
          ? row.user_name
          : typeof row?.user_login === 'string'
            ? row.user_login
            : '',
      status: typeof row?.status === 'string' ? row.status : '',
      redeemedAt: typeof row?.redeemed_at === 'string' ? row.redeemed_at : '',
    })),
    cursor,
  };
}

export type CreateRewardResult =
  | { ok: true; rewardId: string }
  | { ok: false; reason: 'no_scope' | 'no_token' | 'error'; message?: string };

export interface RewardSnapshot extends RewardLimitInput {
  title: string;
  cost: number;
  prompt?: string;
  backgroundColor?: string;
}

export interface RewardDiagnostics {
  id: string;
  title: string;
  cost: number;
  isEnabled: boolean;
  isPaused: boolean;
  isInStock: boolean;
  redemptionsRedeemedCurrentStream: number | null;
  maxPerUserPerStream: { enabled: boolean; value: number };
  maxPerStream: { enabled: boolean; value: number };
  globalCooldown: { enabled: boolean; seconds: number; expiresAt: string | null };
}

export function parseRewardDiagnostics(reward: any): RewardDiagnostics | null {
  const id = typeof reward?.id === 'string' ? reward.id : '';
  const title = typeof reward?.title === 'string' ? reward.title : '';
  const cost = Math.floor(Number(reward?.cost));
  if (!id || !title || !Number.isFinite(cost)) return null;

  const numericValue = (value: unknown): number => {
    const parsed = Math.floor(Number(value));
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  };
  const currentStream = Number(reward?.redemptions_redeemed_current_stream);

  return {
    id,
    title,
    cost,
    isEnabled: reward?.is_enabled === true,
    isPaused: reward?.is_paused === true,
    isInStock: reward?.is_in_stock === true,
    redemptionsRedeemedCurrentStream:
      Number.isFinite(currentStream) && currentStream >= 0 ? Math.floor(currentStream) : null,
    maxPerUserPerStream: {
      enabled: reward?.max_per_user_per_stream_setting?.is_enabled === true,
      value: numericValue(
        reward?.max_per_user_per_stream_setting?.max_per_user_per_stream,
      ),
    },
    maxPerStream: {
      enabled: reward?.max_per_stream_setting?.is_enabled === true,
      value: numericValue(reward?.max_per_stream_setting?.max_per_stream),
    },
    globalCooldown: {
      enabled: reward?.global_cooldown_setting?.is_enabled === true,
      seconds: numericValue(reward?.global_cooldown_setting?.global_cooldown_seconds),
      expiresAt:
        typeof reward?.global_cooldown_setting?.global_cooldown_expires_at === 'string'
          ? reward.global_cooldown_setting.global_cooldown_expires_at
          : null,
    },
  };
}

export function parseRewardSnapshot(reward: any): RewardSnapshot | null {
  const title = typeof reward?.title === 'string' ? reward.title.trim().slice(0, 45) : '';
  const cost = Math.floor(Number(reward?.cost));
  if (!title || !Number.isFinite(cost) || cost < 1) return null;

  const enabledLimit = (setting: any, valueKey: string): number | null => {
    if (!setting?.is_enabled) return null;
    const value = Math.floor(Number(setting?.[valueKey]));
    return Number.isFinite(value) && value >= 1 ? value : null;
  };

  return {
    title,
    cost,
    ...(typeof reward?.prompt === 'string' && reward.prompt
      ? { prompt: reward.prompt.slice(0, 200) }
      : {}),
    ...(typeof reward?.background_color === 'string' && HEX_COLOR.test(reward.background_color)
      ? { backgroundColor: reward.background_color.toUpperCase() }
      : {}),
    maxPerUserPerStream: enabledLimit(
      reward?.max_per_user_per_stream_setting,
      'max_per_user_per_stream',
    ),
    maxPerStream: enabledLimit(reward?.max_per_stream_setting, 'max_per_stream'),
    cooldownSeconds: enabledLimit(
      reward?.global_cooldown_setting,
      'global_cooldown_seconds',
    ),
  };
}

async function loadChannel(channelId: number): Promise<any | null> {
  return Channel.findByPk(channelId);
}

async function validateScopes(accessToken: string): Promise<string[]> {
  const res = await axios.get('https://id.twitch.tv/oauth2/validate', {
    headers: { Authorization: `Bearer ${accessToken}` },
    timeout: TWITCH_HTTP_TIMEOUT_MS,
  });
  return Array.isArray(res.data?.scopes) ? res.data.scopes : [];
}

/**
 * Tri-state scope check: true/false when Twitch answered, null when the answer
 * is unknown (timeout, network error, 5xx). Unknown must never be reported to
 * the streamer as "re-authorise".
 */
export async function checkRedemptionsScope(channelId: number): Promise<boolean | null> {
  try {
    const channel = await loadChannel(channelId);
    if (!channel) return false;
    let token = decryptChannelAccessToken(channel);
    if (!token) return false;
    try {
      const scopes = await validateScopes(token);
      return scopes.includes(MANAGE_SCOPE);
    } catch (err: any) {
      if (err?.response?.status !== 401) throw err;
      const refreshed = await refreshAccessToken(channel);
      if (!refreshed) return false;
      const scopes = await validateScopes(refreshed);
      return scopes.includes(MANAGE_SCOPE);
    }
  } catch (err) {
    logger.error('[ChannelPoints] hasRedemptionsScope failed', err);
    return null;
  }
}

/** True if the broadcaster's stored token carries the redemptions management scope. */
export async function hasRedemptionsScope(channelId: number): Promise<boolean> {
  return (await checkRedemptionsScope(channelId)) === true;
}

async function requestWithRefresh(
  channelId: number,
  run: (channel: any, token: string) => Promise<any>
): Promise<any> {
  let channel = await loadChannel(channelId);
  if (!channel?.twitch_user_id) throw new Error('no_channel');
  const token = decryptChannelAccessToken(channel);
  if (!token) throw new Error('no_token');
  try {
    return await run(channel, token);
  } catch (err: any) {
    if (err?.response?.status !== 401) throw err;
    const refreshed = await refreshAccessToken(channel);
    if (!refreshed) throw new Error('no_token');
    channel = await loadChannel(channelId);
    const newToken = decryptChannelAccessToken(channel) || refreshed;
    return run(channel, newToken);
  }
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export interface RewardLimitInput {
  maxPerUserPerStream?: number | null;
  maxPerStream?: number | null;
  cooldownSeconds?: number | null;
}

/**
 * Map optional limit settings to Twitch's paired enable/value fields.
 * Positive number = enable; null/invalid = disable (emitted only when
 * includeDisables, i.e. PATCH); undefined = omit the pair entirely.
 */
export function buildRewardLimitFields(
  input: RewardLimitInput,
  opts: { includeDisables: boolean }
): Record<string, unknown> {
  const pairs: [keyof RewardLimitInput, string, string][] = [
    ['maxPerUserPerStream', 'is_max_per_user_per_stream_enabled', 'max_per_user_per_stream'],
    ['maxPerStream', 'is_max_per_stream_enabled', 'max_per_stream'],
    ['cooldownSeconds', 'is_global_cooldown_enabled', 'global_cooldown_seconds'],
  ];
  const out: Record<string, unknown> = {};
  for (const [key, enabledField, valueField] of pairs) {
    const raw = input[key];
    if (raw === undefined) continue;
    const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 0;
    if (value >= 1) {
      out[enabledField] = true;
      out[valueField] = value;
    } else if (opts.includeDisables) {
      out[enabledField] = false;
    }
  }
  return out;
}

export async function getRewardRedemptionsPage(
  channelId: number,
  rewardId: string,
  status: RecoverableRedemptionStatus,
  after?: string,
): Promise<TwitchRewardRedemptionPage> {
  const data = await requestWithRefresh(channelId, async (channel, token) => {
    const res = await axios.get(`${REWARDS_URL}/redemptions`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Client-Id': process.env.TWITCH_CLIENT_ID!,
      },
      params: {
        broadcaster_id: channel.twitch_user_id,
        reward_id: rewardId,
        status,
        sort: 'OLDEST',
        first: 50,
        ...(after ? { after } : {}),
      },
      timeout: TWITCH_HTTP_TIMEOUT_MS,
    });
    return res.data;
  });
  return parseRewardRedemptionsPage(data);
}

export type RewardReadResult =
  | { state: 'found'; snapshot: RewardSnapshot }
  | { state: 'missing' }
  | { state: 'unknown' };

/** Read the live reward fields required to recreate it for a clean giveaway round. */
export async function readReward(channelId: number, rewardId: string): Promise<RewardReadResult> {
  try {
    const data = await requestWithRefresh(channelId, async (channel, token) => {
      const res = await axios.get(REWARDS_URL, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Client-Id': process.env.TWITCH_CLIENT_ID!,
        },
        params: { broadcaster_id: channel.twitch_user_id, id: rewardId },
        timeout: TWITCH_HTTP_TIMEOUT_MS,
      });
      return res.data;
    });
    if (Array.isArray(data?.data) && data.data.length === 0) return { state: 'missing' };
    const snapshot = parseRewardSnapshot(data?.data?.[0]);
    return snapshot ? { state: 'found', snapshot } : { state: 'unknown' };
  } catch (err: any) {
    if (err?.response?.status === 404) return { state: 'missing' };
    logger.error('[ChannelPoints] readReward failed', err?.response?.data || err?.message);
    return { state: 'unknown' };
  }
}

/**
 * Id of a reward this app created with that title, or null. Throws when Twitch
 * did not answer, so "unknown" is never read as "none".
 */
export async function findManageableRewardByTitle(channelId: number, title: string): Promise<string | null> {
  const data = await requestWithRefresh(channelId, async (channel, token) => {
    const res = await axios.get(REWARDS_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Client-Id': process.env.TWITCH_CLIENT_ID!,
      },
      params: { broadcaster_id: channel.twitch_user_id, only_manageable_rewards: true },
      timeout: TWITCH_HTTP_TIMEOUT_MS,
    });
    return res.data;
  });
  if (!Array.isArray(data?.data)) throw new Error('Twitch returned no reward list.');
  const wanted = title.toLowerCase();
  const reward = data.data.find((row: any) => String(row?.title ?? '').toLowerCase() === wanted);
  return reward?.id ? String(reward.id) : null;
}

/** Read Twitch's live availability and stock-limit fields for diagnostics. */
export async function getRewardDiagnostics(
  channelId: number,
  rewardId: string,
): Promise<RewardDiagnostics | null> {
  try {
    const data = await requestWithRefresh(channelId, async (channel, token) => {
      const res = await axios.get(REWARDS_URL, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Client-Id': process.env.TWITCH_CLIENT_ID!,
        },
        params: { broadcaster_id: channel.twitch_user_id, id: rewardId },
        timeout: TWITCH_HTTP_TIMEOUT_MS,
      });
      return res.data;
    });
    return parseRewardDiagnostics(data?.data?.[0]);
  } catch (err: any) {
    logger.error('[ChannelPoints] getRewardDiagnostics failed', err?.response?.data || err?.message);
    return null;
  }
}

export type CreateRewardInput = {
  title: string;
  cost: number;
  prompt?: string;
  backgroundColor?: string;
  /** False creates the reward hidden from viewers. */
  enabled?: boolean;
} & RewardLimitInput;

export async function createReward(
  channelId: number,
  input: CreateRewardInput
): Promise<CreateRewardResult> {
  const scopeCheck = await checkRedemptionsScope(channelId);
  if (scopeCheck === null) {
    return { ok: false, reason: 'error', message: 'Could not reach Twitch to verify permissions. Please try again.' };
  }
  if (!scopeCheck) {
    return { ok: false, reason: 'no_scope' };
  }
  const prompt = input.prompt?.trim().slice(0, 200);
  const backgroundColor =
    input.backgroundColor && HEX_COLOR.test(input.backgroundColor)
      ? input.backgroundColor.toUpperCase()
      : undefined;
  try {
    const data = await requestWithRefresh(channelId, async (channel, token) => {
      const res = await axios.post(
        REWARDS_URL,
        {
          title: input.title,
          cost: Math.max(1, Math.floor(input.cost)),
          // Auto-fulfill entries so they don't pile up in the streamer's redemption queue.
          should_redemptions_skip_request_queue: true,
          ...(input.enabled === false ? { is_enabled: false } : {}),
          ...(prompt ? { prompt, is_user_input_required: false } : {}),
          ...(backgroundColor ? { background_color: backgroundColor } : {}),
          ...buildRewardLimitFields(input, { includeDisables: false }),
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
            'Client-Id': process.env.TWITCH_CLIENT_ID!,
            'Content-Type': 'application/json',
          },
          params: { broadcaster_id: channel.twitch_user_id },
          timeout: TWITCH_HTTP_TIMEOUT_MS,
        }
      );
      return res.data;
    });
    const rewardId = data?.data?.[0]?.id;
    if (!rewardId) return { ok: false, reason: 'error', message: 'No reward id returned.' };
    return { ok: true, rewardId: String(rewardId) };
  } catch (err: any) {
    const message = err?.response?.data?.message || err?.message || 'error';
    logger.error('[ChannelPoints] createReward failed', message);
    if (String(message).toLowerCase().includes('no_token')) return { ok: false, reason: 'no_token' };
    return { ok: false, reason: 'error', message: String(message) };
  }
}

/**
 * Create the reward, replacing one a previous attempt left behind (Twitch created
 * it, but the request timed out or the bot died before saving it). Titles are
 * unique on Twitch, so the leftover blocks every retry. It is never reused: its
 * settings may be out of date.
 */
export async function createRewardReplacingLeftover(
  channelId: number,
  input: CreateRewardInput,
  keepRewardId?: string,
  twitch = { createReward, findManageableRewardByTitle, deleteReward },
): Promise<CreateRewardResult> {
  const first = await twitch.createReward(channelId, input);
  if (first.ok || first.reason !== 'error') return first;
  try {
    const leftover = await twitch.findManageableRewardByTitle(channelId, input.title);
    if (!leftover || leftover === keepRewardId || (await isActiveReward(leftover))) return first;
    if (!(await twitch.deleteReward(channelId, leftover))) return first;
  } catch (err: any) {
    logger.error('[ChannelPoints] could not check for a leftover reward', err?.response?.data || err?.message);
    return first;
  }
  return twitch.createReward(channelId, input);
}

/** Make a reward redeemable. One that never opened is still disabled as well as not live. */
export async function openReward(channelId: number, rewardId: string): Promise<boolean> {
  return patchReward(channelId, rewardId, { is_enabled: true, is_paused: false }, 'openReward');
}

export async function setRewardEnabled(
  channelId: number,
  rewardId: string,
  enabled: boolean
): Promise<boolean> {
  return patchReward(channelId, rewardId, { is_enabled: enabled }, 'setRewardEnabled');
}

/** Toggle Twitch's native paused state so viewers temporarily can't redeem. */
export async function setRewardPaused(
  channelId: number,
  rewardId: string,
  paused: boolean
): Promise<boolean> {
  // A reward that no longer exists can't be redeemed, so it counts as paused.
  return patchReward(channelId, rewardId, { is_paused: paused }, 'setRewardPaused', { missingIsOk: paused });
}

/**
 * Update a live reward. Only the provided fields are sent to Twitch, so
 * omitted ones (e.g. color) keep their current value on the reward.
 */
export async function updateReward(
  channelId: number,
  rewardId: string,
  input: { title?: string; cost?: number; prompt?: string; backgroundColor?: string } & RewardLimitInput
): Promise<boolean> {
  const body: Record<string, unknown> = {};
  if (typeof input.title === 'string' && input.title.trim()) {
    body.title = input.title.trim().slice(0, 45);
  }
  if (Number.isFinite(input.cost)) {
    body.cost = Math.max(1, Math.floor(input.cost!));
  }
  if (typeof input.prompt === 'string' && input.prompt.trim()) {
    body.prompt = input.prompt.trim().slice(0, 200);
  }
  if (input.backgroundColor && HEX_COLOR.test(input.backgroundColor)) {
    body.background_color = input.backgroundColor.toUpperCase();
  }
  Object.assign(body, buildRewardLimitFields(input, { includeDisables: true }));
  if (Object.keys(body).length === 0) return true;
  return patchReward(channelId, rewardId, body, 'updateReward');
}

/** Delete the custom reward from the channel entirely (used when a giveaway ends). */
export async function deleteReward(channelId: number, rewardId: string): Promise<boolean> {
  try {
    await requestWithRefresh(channelId, async (channel, token) => {
      return axios.delete(REWARDS_URL, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Client-Id': process.env.TWITCH_CLIENT_ID!,
        },
        params: { broadcaster_id: channel.twitch_user_id, id: rewardId },
        timeout: TWITCH_HTTP_TIMEOUT_MS,
      });
    });
    return true;
  } catch (err: any) {
    // Already gone (e.g. the streamer removed it on Twitch), which is what we wanted.
    if (err?.response?.status === 404) return true;
    logger.error('[ChannelPoints] deleteReward failed', err?.response?.data || err?.message);
    return false;
  }
}

async function patchReward(
  channelId: number,
  rewardId: string,
  body: Record<string, unknown>,
  label: string,
  opts: { missingIsOk?: boolean } = {}
): Promise<boolean> {
  try {
    await requestWithRefresh(channelId, async (channel, token) => {
      return axios.patch(REWARDS_URL, body, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Client-Id': process.env.TWITCH_CLIENT_ID!,
          'Content-Type': 'application/json',
        },
        params: { broadcaster_id: channel.twitch_user_id, id: rewardId },
        timeout: TWITCH_HTTP_TIMEOUT_MS,
      });
    });
    return true;
  } catch (err: any) {
    if (opts.missingIsOk && err?.response?.status === 404) return true;
    logger.error(`[ChannelPoints] ${label} failed`, err?.response?.data || err?.message);
    return false;
  }
}
