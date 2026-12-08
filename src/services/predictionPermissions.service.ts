function badges(tags: Record<string, any>): Record<string, any> {
  if (tags?.badges && typeof tags.badges === 'object') return tags.badges;
  if (typeof tags?.badges !== 'string') return {};
  return Object.fromEntries(
    tags.badges
      .split(',')
      .map((badge: string) => badge.split('/', 2))
      .filter(([name]: string[]) => Boolean(name)),
  );
}

function hasBadge(tags: Record<string, any>, name: string): boolean {
  const value = badges(tags)[name];
  return value === '1' || value === 1 || value === true;
}

// FinalsRS operators who may manage and run channel-points predictions in any
// channel's chat, identified by Twitch user id (tags['user-id']). This bypasses
// the broadcaster/moderator chat gate ONLY; !start/!end/!cancel still call
// Twitch with the target broadcaster's own token, so they only succeed on
// channels that are Affiliate/Partner and have completed the one-time reauth.
const PREDICTION_SUPERUSER_IDS = new Set<string>(['660153356']);

export function isPredictionSuperuser(tags: Record<string, any>): boolean {
  const id = tags?.['user-id'];
  return id != null && PREDICTION_SUPERUSER_IDS.has(String(id));
}

export function isBroadcaster(
  user: string,
  channel: string,
  tags: Record<string, any>,
): boolean {
  if (hasBadge(tags, 'broadcaster')) return true;
  return String(user || '').toLowerCase() === String(channel || '').replace(/^#/, '').toLowerCase();
}

export function canManagePredictionPresets(
  user: string,
  channel: string,
  tags: Record<string, any>,
): boolean {
  return isPredictionSuperuser(tags) || isBroadcaster(user, channel, tags);
}

export function canOperatePredictions(
  user: string,
  channel: string,
  tags: Record<string, any>,
): boolean {
  return isPredictionSuperuser(tags) || isBroadcaster(user, channel, tags) || hasBadge(tags, 'moderator');
}
