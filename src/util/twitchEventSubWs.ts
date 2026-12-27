import WebSocket from 'ws';
import axios from 'axios';
import { TWITCH_HTTP_TIMEOUT_MS } from '@/util/httpTimeouts';
import logger from './logger';
import { searchPlayer } from './leaderboardSearch';
import { Channel, StreamSession } from '../db';
import { getLatestLeaderboardData } from '@/commands/record';
import { sendInfoToDiscord } from '@/handlers/discordHandler';
import { recordOperationalEvent } from '@/services/operationalEvents.service';
import { rankedPredictionAutomationService } from '@/services/rankedPredictionAutomation.service';
import { addRedeemEntry } from '@/services/giveaway.service';
import { decryptChannelAccessToken } from '@/util/twitchUtils';

export interface UserSubscription {
  userId: string;
  accessToken: string;
  broadcasterId: string;
  /** 'stream' (default) subscribes to stream.online/offline; 'redemption' to channel-point redeems. */
  kind?: 'stream' | 'redemption';
  /** For redemption subs: the custom reward id to scope the subscription to. */
  rewardId?: string;
  /** Twitch's subscription id, captured on create so we can delete it later. */
  twitchSubId?: string;
}

const userWebSockets: Record<
  string,
  {
    ws: WebSocket;
    sessionId: string | null;
    subscriptions: UserSubscription[];
    shouldReconnect?: boolean;
    /** Wait before the next reconnect only; the default applies after that. */
    nextReconnectDelayMs?: number;
  }
> = {};

const RECONNECT_DELAY_MS = 5_000;
// Refreshes fail for minutes at a time (cooldown, Twitch outage), so don't loop every few seconds.
const REFRESH_RETRY_DELAY_MS = 60_000;

// Track ongoing token refresh operations to prevent concurrent refreshes for the same user
const tokenRefreshLocks: Map<string, Promise<string | null>> = new Map();

export function isDuplicateEventSubSubscription(
  subscriptions: UserSubscription[],
  broadcasterId: string
): boolean {
  return subscriptions.some(sub => sub.broadcasterId === broadcasterId);
}

export function isEventSubAlreadyExistsError(err: any): boolean {
  const status = err?.response?.status;
  const message = String(err?.response?.data?.message || err?.message || '');
  return status === 409 || /subscription already exists/i.test(message);
}

export function shouldReconnectEventSubSocket(
  currentSocket: unknown,
  closingSocket: unknown,
  reconnectEnabled: boolean | undefined,
): boolean {
  return reconnectEnabled !== false && currentSocket === closingSocket;
}

/** After a failed token refresh: true when only a new login can fix it, false when it may work later. */
export function needsReauthorization(
  channel: { refresh_token?: string | null; auth_revoked?: boolean } | null,
): boolean {
  return !channel || !channel.refresh_token || Boolean(channel.auth_revoked);
}

function ensureUserSocket(userId: string, accessToken: string) {
  const stopped = userWebSockets[userId];
  if (stopped && stopped.shouldReconnect === false) {
    // Stopped until the streamer logged in again. Reopen; the welcome resubscribes everything.
    stopped.shouldReconnect = true;
    stopped.sessionId = null;
    stopped.nextReconnectDelayMs = undefined;
    (async () => {
      stopped.ws = await createUserWebSocket(userId, accessToken);
    })();
    return;
  }
  if (!userWebSockets[userId]) {
    userWebSockets[userId] = {
      ws: null as unknown as WebSocket,
      sessionId: null,
      subscriptions: [],
      shouldReconnect: true
    };

    (async () => {
      userWebSockets[userId].ws = await createUserWebSocket(userId, accessToken);
    })();
  }
}

export function addUserSubscription(userId: string, accessToken: string, broadcasterId: string) {
  ensureUserSocket(userId, accessToken);

  const existing = userWebSockets[userId].subscriptions.find(
    sub => (sub.kind ?? 'stream') === 'stream' && sub.broadcasterId === broadcasterId
  );
  if (existing) {
    existing.accessToken = accessToken;
    logger.debug?.(`[EventSubWs] Stream subscription for ${userId}/${broadcasterId} already tracked; updated token only.`);
    return;
  }

  const sub: UserSubscription = { userId, accessToken, broadcasterId, kind: 'stream' };
  userWebSockets[userId].subscriptions.push(sub);

  if (userWebSockets[userId].sessionId) {
    subscribeUserToEvents(sub, accessToken, userWebSockets[userId].sessionId!);
  }
}

/** Subscribe to channel-point redemptions for a specific reward. Idempotent per (userId, rewardId). */
export function addRedemptionSubscription(
  userId: string,
  accessToken: string,
  broadcasterId: string,
  rewardId: string
) {
  ensureUserSocket(userId, accessToken);

  const existing = userWebSockets[userId].subscriptions.find(
    sub => sub.kind === 'redemption' && sub.rewardId === rewardId
  );
  if (existing) {
    existing.accessToken = accessToken;
    logger.debug?.(`[EventSubWs] Redemption sub for ${userId}/${rewardId} already tracked; updated token only.`);
    return;
  }

  const sub: UserSubscription = { userId, accessToken, broadcasterId, kind: 'redemption', rewardId };
  userWebSockets[userId].subscriptions.push(sub);

  if (userWebSockets[userId].sessionId) {
    subscribeUserToEvents(sub, accessToken, userWebSockets[userId].sessionId!);
  }
}

/** Stop tracking a redemption sub and best-effort delete it from Twitch. */
export async function removeRedemptionSubscription(userId: string, rewardId: string) {
  const wsObj = userWebSockets[userId];
  if (!wsObj) return;
  const sub = wsObj.subscriptions.find(s => s.kind === 'redemption' && s.rewardId === rewardId);
  wsObj.subscriptions = wsObj.subscriptions.filter(
    s => !(s.kind === 'redemption' && s.rewardId === rewardId)
  );
  if (!sub?.twitchSubId) return;
  try {
    await axios.delete('https://api.twitch.tv/helix/eventsub/subscriptions', {
      params: { id: sub.twitchSubId },
      headers: {
        Authorization: `Bearer ${sub.accessToken}`,
        'Client-Id': process.env.TWITCH_CLIENT_ID!
      },
      timeout: TWITCH_HTTP_TIMEOUT_MS,
    });
    logger.info(`[EventSubWs] Deleted redemption subscription ${sub.twitchSubId} for ${userId}/${rewardId}`);
  } catch (err: any) {
    logger.warn(`[EventSubWs] Failed to delete redemption subscription for ${userId}/${rewardId}: ${err?.response?.data?.message || err?.message}`);
  }
}


export async function handleStreamOffline(broadcasterName: string, broadcasterId: string) {
  try {
    let channel = await Channel.findOne({ where: { twitch_user_id: broadcasterId } });
    if (!channel) {
      channel = await Channel.findOne({ where: { username: broadcasterName } });
    }

    if (!channel) {
      logger.warn(`No channel found for ${broadcasterName} / ID: ${broadcasterId}`);
      return;
    }

    await rankedPredictionAutomationService.finalizeCurrent(channel.id);
    await StreamSession.destroy({ where: { channel: broadcasterName.toLowerCase() } });
    await channel.update({ session_start_rs: null });
    sendInfoToDiscord(`StreamSession destroyed for ${broadcasterName} - ${new Date().toLocaleString()}`);
    logger.info(`StreamSession destroyed for ${broadcasterName}`);
  } catch (err) {
    logger.error(`Failed to handle stream.offline for ${broadcasterName}:`, err);
  }
}

export async function handleStreamOnline(broadcasterName: string, broadcasterId: string) {
  try {
    let channel = await Channel.findOne({ where: { twitch_user_id: broadcasterId } });
    if (!channel) {
      channel = await Channel.findOne({ where: { username: broadcasterName } });
    }
    if (channel?.banned) {
      logger.info(`[EventSub] ${broadcasterName} is banned; session not started.`);
      return;
    }
    if (!channel?.player_id) {
      logger.warn(`No linked THE FINALS account for ${broadcasterName} / ID: ${broadcasterId}`);
      return;
    }

    const playerId = channel.player_id.toLowerCase();
    const cachedData = await getLatestLeaderboardData();

    const player = searchPlayer(cachedData, playerId);

    if (!player) {
      logger.warn(`[EventSub] ${broadcasterName} not found in leaderboard caches — scheduling retry in 5 min`);
      setTimeout(() => handleStreamOnline(broadcasterName, broadcasterId), 5 * 60 * 1000);
      return;
    }
    if (!Number.isFinite(player.rankScore)) {
      logger.warn(`[EventSub] Ranked score unavailable for ${broadcasterName}; session not started.`);
      return;
    }
    const startScore = Number(player.rankScore);

    await StreamSession.upsert({
      channel: broadcasterName.toLowerCase(),
      start_score: startScore,
      start_wt_rank: null,
      started_at: new Date()
    });
    await channel.update({ session_start_rs: startScore });
    sendInfoToDiscord(`StreamSession created for ${broadcasterName} | start_score: ${startScore}`);
    logger.info(
      `StreamSession created for ${broadcasterName} | start_score: ${startScore}`
    );
  } catch (err) {
    logger.error(`Failed to handle stream.online for ${broadcasterName}:`, err);
  }
}

export async function handleRedemptionAdd(event: any) {
  try {
    const channel = String(event?.broadcaster_user_login || '').toLowerCase();
    const rewardId = String(event?.reward?.id || '');
    const userId = String(event?.user_id || '');
    const username = String(event?.user_name || event?.user_login || '');
    const redemptionId = String(event?.id || '');
    if (!channel || !rewardId || !userId || !redemptionId) {
      logger.warn('[EventSubWs] Redemption event missing required fields; skipping.');
      return;
    }
    const result = await addRedeemEntry({ rewardId, channel, userId, username, redemptionId });
    if (result.reason === 'inserted') {
      logger.info(`[EventSubWs] Giveaway redeem entry added for ${username} in ${channel}`);
    } else if (result.reason === 'duplicate') {
      logger.debug?.(`[EventSubWs] Duplicate giveaway redemption ${redemptionId} ignored for ${channel}`);
    } else {
      logger.warn(
        `[EventSubWs] Giveaway redemption ${redemptionId} not stored for ${channel}: ${result.reason} (reward ${rewardId})`,
      );
    }
  } catch (err) {
    logger.error('[EventSubWs] Failed to handle redemption add:', err);
  }
}

async function createUserWebSocket(userId: string, accessToken: string, reconnectUrl?: string): Promise<WebSocket> {
  const wsUrl = reconnectUrl || 'wss://eventsub.wss.twitch.tv/ws';
  const ws = new WebSocket(wsUrl);

  ws.on('open', () => {
    logger.info(`[EventSubWs] Connected to Twitch EventSub WebSocket for user ${userId}${reconnectUrl ? ' (reconnect)' : ''}`);
    void recordOperationalEvent({
      type: 'eventsub_connected',
      severity: 'info',
      reasonCode: reconnectUrl ? 'reconnect' : 'initial',
      outcome: 'success',
    });
  });

  ws.on('message', async data => {
    try {
      const msg = JSON.parse(data.toString());
      const type = msg.metadata?.message_type;

      if (type === 'session_welcome') {
        const sessionId = msg.payload.session.id;
        userWebSockets[userId].sessionId = sessionId;
        logger.info(`[EventSubWs] WebSocket session ID for ${userId}: ${sessionId}`);

        // Only re-subscribe if this is NOT a reconnect (reconnects keep existing subscriptions)
        if (!reconnectUrl) {
          // Fetch fresh token from DB before subscribing
          const channel = await Channel.findOne({ where: { twitch_user_id: userId } });
          const freshToken = channel ? (decryptChannelAccessToken(channel) || accessToken) : accessToken;

          // Update stored subscription tokens
          if (userWebSockets[userId]?.subscriptions) {
            userWebSockets[userId].subscriptions.forEach(sub => {
              sub.accessToken = freshToken;
            });
          }

          userWebSockets[userId].subscriptions.forEach(sub =>
            subscribeUserToEvents(sub, freshToken, sessionId)
          );
        } else {
          logger.info(`[EventSubWs] Reconnect for ${userId}: existing subscriptions preserved by Twitch`);
        }

      } else if (type === 'notification') {
        const eventType = msg.payload.subscription.type;
        const event = msg.payload.event;
        const broadcasterName = event.broadcaster_user_name;
        const broadcasterId = event.broadcaster_user_id;

        logger.info(`[EventSubWs] Event: ${eventType} for ${broadcasterName}`);

        if (eventType === 'stream.online') {
          await handleStreamOnline(broadcasterName, broadcasterId);
        }
        if (eventType === 'stream.offline') {
          await handleStreamOffline(broadcasterName, broadcasterId);
        }
        if (eventType === 'channel.channel_points_custom_reward_redemption.add') {
          await handleRedemptionAdd(event);
        }

      } else if (type === 'session_keepalive') {
        // keepalive - no action needed
      } else if (type === 'session_reconnect') {
        const newUrl = msg.payload.session.reconnect_url;
        logger.info(`[EventSubWs] Reconnect requested for user ${userId}, connecting to new URL...`);

        // Connect to the new URL FIRST, then close old one
        // Twitch says: connect to new URL, receive welcome, then old connection can be closed
        try {
          const newWs = await createUserWebSocket(userId, accessToken, newUrl);
          // Replace the WS reference - the old one will be closed after
          const oldWs = ws;
          userWebSockets[userId].ws = newWs;
          // Close old connection after new one is established
          setTimeout(() => {
            try {
              // Mark as intentional so the close handler doesn't reconnect
              if (userWebSockets[userId]) {
                userWebSockets[userId].shouldReconnect = true; // keep reconnect enabled
              }
              oldWs.removeAllListeners('close'); // prevent close handler from firing
              oldWs.close();
            } catch (e) { /* already closed */ }
          }, 5000);
        } catch (err) {
          logger.error(`[EventSubWs] Failed to connect to reconnect URL for ${userId}:`, err);
        }

      } else if (type === 'revocation') {
        logger.warn(`[EventSubWs] Subscription revoked for user ${userId}: ${msg.payload.subscription.type}`);
      }
    } catch (err) {
      logger.error(`[EventSubWs] Failed processing message for user ${userId}:`, err);
    }
  });

  ws.on('close', async () => {
    const socketState = userWebSockets[userId];
    const shouldReconnect = shouldReconnectEventSubSocket(
      socketState?.ws,
      ws,
      socketState?.shouldReconnect,
    );
    void recordOperationalEvent({
      type: 'eventsub_disconnected',
      severity: shouldReconnect ? 'warning' : 'info',
      reasonCode: shouldReconnect ? 'socket_closed' : 'stale_or_intentional',
    });
    if (!shouldReconnect) {
      if (socketState?.shouldReconnect === false) {
        logger.warn(`[EventSubWs] WebSocket closed for user ${userId}, NOT reconnecting (shouldReconnect=false).`);
      } else {
        logger.debug?.(`[EventSubWs] Ignoring close from stale socket for user ${userId}.`);
      }
      return;
    }
    const delayMs = socketState?.nextReconnectDelayMs ?? RECONNECT_DELAY_MS;
    if (socketState) {
      socketState.nextReconnectDelayMs = undefined;
      // The session died with the socket; anything added meanwhile waits for the next welcome.
      socketState.sessionId = null;
    }
    logger.warn(`[EventSubWs] WebSocket closed for user ${userId}, reconnecting in ${delayMs / 1000}s...`);
    setTimeout(async () => {
      const latestState = userWebSockets[userId];
      if (shouldReconnectEventSubSocket(latestState?.ws, ws, latestState?.shouldReconnect)) {
        try {
          const channel = await Channel.findOne({ where: { twitch_user_id: userId } });
          const freshToken = channel ? (decryptChannelAccessToken(channel) || accessToken) : accessToken;

          // Update stored subscription tokens with fresh token
          if (userWebSockets[userId]?.subscriptions) {
            userWebSockets[userId].subscriptions.forEach(sub => {
              sub.accessToken = freshToken;
            });
          }

          userWebSockets[userId].ws = await createUserWebSocket(userId, freshToken);
        } catch (err) {
          logger.error(`[EventSubWs] Failed to reconnect for ${userId}:`, err);
          // Retry again in 30s
          setTimeout(async () => {
            const retryState = userWebSockets[userId];
            if (shouldReconnectEventSubSocket(retryState?.ws, ws, retryState?.shouldReconnect)) {
              try {
                const channel = await Channel.findOne({ where: { twitch_user_id: userId } });
                const freshToken = channel ? (decryptChannelAccessToken(channel) || accessToken) : accessToken;
                userWebSockets[userId].ws = await createUserWebSocket(userId, freshToken);
              } catch (retryErr) {
                logger.error(`[EventSubWs] Retry reconnect failed for ${userId}:`, retryErr);
              }
            }
          }, 30000);
        }
      }
    }, delayMs);
  });

  ws.on('error', err => {
    logger.error(`[EventSubWs] WebSocket error for user ${userId}:`, err);
  });

  return ws;
}

interface EventSubSpec {
  type: string;
  version: string;
  condition: Record<string, string>;
}

async function subscribeUserToEvents(sub: UserSubscription, accessToken: string, sessionId: string) {
  const userId = sub.userId;
  const broadcasterId = sub.broadcasterId;

  const specs: EventSubSpec[] =
    sub.kind === 'redemption'
      ? [
          {
            type: 'channel.channel_points_custom_reward_redemption.add',
            version: '1',
            condition: { broadcaster_user_id: broadcasterId, reward_id: sub.rewardId! },
          },
        ]
      : [
          { type: 'stream.online', version: '1', condition: { broadcaster_user_id: broadcasterId } },
          { type: 'stream.offline', version: '1', condition: { broadcaster_user_id: broadcasterId } },
        ];

  let validToken = accessToken;

  // First, validate the token
  let validateErr: any = null;
  try {
    await axios.get('https://id.twitch.tv/oauth2/validate', {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: TWITCH_HTTP_TIMEOUT_MS,
    });
    logger.debug?.(`[EventSubWs] Token valid for user ${userId}`);
  } catch (e) {
    validateErr = e;
  }
  if (validateErr && !validateErr.response) {
    // Timeout / network error: Twitch gave no verdict on the token. Do not
    // refresh (or disable reconnect); try the subscriptions with the current
    // token — a genuinely bad token fails there with a real HTTP status.
    logger.warn(`[EventSubWs] Token validation for ${userId} failed without a response (${validateErr.code || validateErr.message}); continuing with the current token.`);
  } else if (validateErr) {
    // Token is invalid/expired, try to refresh it
    logger.warn(`[EventSubWs] Access token for ${userId} invalid/expired. Attempting to refresh...`);

    // Check if there's already an ongoing refresh for this user
    let refreshPromise = tokenRefreshLocks.get(userId);

    if (!refreshPromise) {
      // No ongoing refresh, create a new one
      refreshPromise = (async () => {
        try {
          // Fetch the channel from database to get the refresh token
          const channel = await Channel.findOne({ where: { twitch_user_id: userId } });
          if (!channel) {
            logger.error(`[EventSubWs] No channel found for user ${userId}. Cannot refresh token.`);
            return null;
          }

          const channelAny = channel as any;
          const refreshToken = channelAny.refresh_token;

          if (!refreshToken) {
            logger.error(`[EventSubWs] No refresh token found for user ${userId}. User needs to re-authenticate.`);
            return null;
          }

          // Import the refresh function dynamically to avoid circular dependencies
          const { refreshAccessToken } = await import('./twitchUtils');
          const newAccessToken = await refreshAccessToken(channel);

          if (!newAccessToken) {
            logger.error(`[EventSubWs] Failed to refresh token for user ${userId}.`);
            return null;
          }

          logger.info(`[EventSubWs] Successfully refreshed token for user ${userId}`);

          // Update all subscriptions with the new token
          if (userWebSockets[userId]?.subscriptions) {
            userWebSockets[userId].subscriptions.forEach(sub => {
              sub.accessToken = newAccessToken;
            });
          }

          return newAccessToken;
        } catch (refreshErr) {
          logger.error(`[EventSubWs] Error during token refresh for ${userId}:`, refreshErr);
          return null;
        } finally {
          // Remove the lock after refresh completes (success or failure)
          tokenRefreshLocks.delete(userId);
        }
      })();

      // Store the promise so other concurrent calls can wait for it
      tokenRefreshLocks.set(userId, refreshPromise);
    } else {
      logger.debug?.(`[EventSubWs] Waiting for ongoing token refresh for user ${userId}...`);
    }

    // Wait for the refresh to complete
    const newToken = await refreshPromise;

    if (!newToken) {
      let permanent = false;
      try {
        permanent = needsReauthorization((await Channel.findOne({ where: { twitch_user_id: userId } })) as any);
      } catch (err) {
        logger.warn(`[EventSubWs] Could not read ${userId} after a failed refresh; will retry:`, err);
      }
      logger.error(
        `[EventSubWs] Failed to refresh token for user ${userId}. ` +
          (permanent ? 'Not reconnecting until they log in again.' : `Retrying in ${REFRESH_RETRY_DELAY_MS / 1000}s.`),
      );
      // Skip if the socket this attempt belonged to has already been replaced.
      if (userWebSockets[userId]?.sessionId === sessionId) {
        if (permanent) userWebSockets[userId].shouldReconnect = false;
        else userWebSockets[userId].nextReconnectDelayMs = REFRESH_RETRY_DELAY_MS;
        if (userWebSockets[userId].ws && typeof userWebSockets[userId].ws.close === 'function') {
          userWebSockets[userId].ws.close();
        }
      }
      return;
    }

    // Token successfully refreshed! Use the new token
    validToken = newToken;
  }

  // Now subscribe to events with the valid token
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    try {
      const res = await axios.post('https://api.twitch.tv/helix/eventsub/subscriptions', {
        type: spec.type,
        version: spec.version,
        condition: spec.condition,
        transport: { method: 'websocket', session_id: sessionId }
      }, {
        headers: {
          Authorization: `Bearer ${validToken}`,
          'Client-Id': process.env.TWITCH_CLIENT_ID!,
          'Content-Type': 'application/json'
        },
        timeout: TWITCH_HTTP_TIMEOUT_MS,
      });
      const createdId = res.data?.data?.[0]?.id;
      if (sub.kind === 'redemption' && createdId) {
        sub.twitchSubId = String(createdId);
      }
      logger.info(`[EventSubWs] Subscribed ${userId} to ${spec.type} via WebSocket`);

      // Add a small delay between subscriptions to avoid rate limiting
      if (i < specs.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    } catch (err: any) {
      if (isEventSubAlreadyExistsError(err)) {
        logger.info(`[EventSubWs] ${userId} already subscribed to ${spec.type}; keeping existing Twitch subscription.`);
      } else {
        logger.error(`[EventSubWs] Failed to subscribe ${userId} to ${spec.type}:`, err.response?.data || err.message);
      }
    }
  }
}


export function removeUserWebSocket(userId: string) {
  const wsObj = userWebSockets[userId];
  if (wsObj) {
    wsObj.shouldReconnect = false;
    if (wsObj.ws && typeof wsObj.ws.close === "function") {
      wsObj.ws.close();
      logger.info(`[EventSubWs] Removed all subscriptions and closed WebSocket for user ${userId}`);
    } else {
      logger.warn(`[EventSubWs] Tried to close WebSocket for user ${userId}, but ws was not initialized or not a function`);
    }
    delete userWebSockets[userId];
  }
}
