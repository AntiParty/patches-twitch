import logger from "../util/logger";
import { fetchTimeoutSignal } from "../util/httpTimeouts";

const BASE_URL = "https://api.finals.id/v1/profiles/";
const TIMEOUT_MS = 3_000;
const ACTIVE_TTL_MS = 60_000;
const INACTIVE_TTL_MS = 30 * 60_000;
const STALE_LIMIT_MS = 10 * 60_000;
const MAX_PLAYERS = 500;
const BUDGET = 60;
const BUDGET_WINDOW_MS = 60_000;
const AUTH_PAUSE_MS = 30 * 60_000;
const BASE_PAUSE_MS = 60_000;
const MAX_PAUSE_MS = 15 * 60_000;

export interface FinalsIdSession { startRS: number; currentRS: number }
export interface FinalsIdClient {
  /** Current ranked RS when the player actively uses Finals.ID, else null. */
  getCurrentRS(player: string): Promise<number | null>;
  /** RS at `startedAt` and now, or null when Finals.ID cannot supply both. */
  getSession(player: string, startedAt: Date): Promise<FinalsIdSession | null>;
}

/** `score` is null when the player is not actively using Finals.ID. */
interface Profile { at: number; score: number | null; until: number }
interface Entry {
  profile?: Profile;
  start?: { at: number; score: number | null };
}

type ActiveProfile = Omit<Profile, "at">;
const INACTIVE: ActiveProfile = { score: null, until: 0 };

/** undefined means the response does not have the expected shape. */
function parseProfile(body: any, now: number): ActiveProfile | undefined {
  if (typeof body?.tracked !== "boolean") return undefined;
  const until = Date.parse(body.trackingUntil);
  const score = body.ranked?.score;
  const active =
    body.tracked && until > now && !body.publicUpdates?.paused && !body.rankScoreHidden && Number.isFinite(score);
  return active ? { score, until } : INACTIVE;
}

/** Score of the latest point at or before `startedAt`, or null if there is none. */
function parseStartScore(body: any, startedAt: number): number | null | undefined {
  if (!Array.isArray(body?.points)) return undefined;
  let latest = -Infinity;
  let score: number | null = null;
  for (const point of body.points) {
    const at = Date.parse(point?.capturedAt);
    if (at <= startedAt && at > latest && Number.isFinite(point.score)) {
      latest = at;
      score = point.score;
    }
  }
  return score;
}

export function createFinalsIdClient(deps: {
  apiKey: () => string | undefined;
  fetch: typeof globalThis.fetch;
  now: () => number;
}): FinalsIdClient {
  const players = new Map<string, Entry>(); // least recently used first
  const inflight = new Map<string, Promise<unknown>>();
  const sent: number[] = []; // request times within the budget window
  let pausedUntil = 0;
  let authErrorUntil = 0;
  let failures = 0;

  function entryFor(key: string): Entry {
    const entry = players.get(key) ?? {};
    players.delete(key);
    players.set(key, entry);
    if (players.size > MAX_PLAYERS) players.delete(players.keys().next().value!);
    return entry;
  }

  function share<T>(key: string, run: () => Promise<T>): Promise<T> {
    let pending = inflight.get(key) as Promise<T> | undefined;
    if (!pending) {
      pending = run().finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    return pending;
  }

  function pause(ms: number): void {
    pausedUntil = Math.max(pausedUntil, deps.now() + ms);
  }

  function backOff(): void {
    // Requests already in flight when a pause began must not escalate it.
    if (deps.now() < pausedUntil) return;
    pause(Math.min(BASE_PAUSE_MS * 2 ** failures++, MAX_PAUSE_MS));
  }

  function retryAfterMs(header: string | null): number {
    if (header && /^\d+$/.test(header)) return Number(header) * 1000;
    const date = Date.parse(header ?? "");
    return Number.isNaN(date) ? BASE_PAUSE_MS : date - deps.now();
  }

  /**
   * Resolves `{ data: null }` when Finals.ID has nothing for this player, and
   * null when no answer was obtained (no key, paused, over budget or failed).
   */
  async function request<T>(
    player: string,
    suffix: string,
    parse: (body: unknown) => T | undefined
  ): Promise<{ data: T | null } | null> {
    const key = deps.apiKey();
    const now = deps.now();
    if (!key || now < pausedUntil) return null;
    while (sent.length && now - sent[0] >= BUDGET_WINDOW_MS) sent.shift();
    if (sent.length >= BUDGET) return null;
    sent.push(now);

    try {
      const res = await deps.fetch(`${BASE_URL}${encodeURIComponent(player)}${suffix}`, {
        headers: { Authorization: `Bearer ${key}` },
        redirect: "error",
        signal: fetchTimeoutSignal(TIMEOUT_MS),
      });
      const { status } = res;
      if (res.ok) {
        const data = parse(await res.json());
        if (data === undefined) {
          backOff();
          return null;
        }
        failures = 0;
        return { data };
      }
      if (status === 401) {
        pause(AUTH_PAUSE_MS);
        if (deps.now() >= authErrorUntil) {
          authErrorUntil = deps.now() + AUTH_PAUSE_MS;
          logger.error("[finals.id] API key rejected (401); pausing requests for 30 minutes");
        }
      } else if (status === 429) {
        pause(retryAfterMs(res.headers.get("retry-after")));
      } else if (status >= 400 && status < 500 && status !== 408) {
        failures = 0;
        return { data: null };
      } else {
        backOff();
      }
    } catch {
      backOff();
    }
    return null;
  }

  async function getCurrentRS(player: string): Promise<number | null> {
    const name = player.trim();
    const key = name.toLowerCase();
    if (!key || !deps.apiKey()) return null;

    let { profile } = entryFor(key);
    const ttl = profile?.score === null ? INACTIVE_TTL_MS : ACTIVE_TTL_MS;
    if (!profile || deps.now() - profile.at >= ttl) {
      const fresh = await share(`profile:${key}`, async () => {
        const res = await request(name, "?season=current", (body) => parseProfile(body, deps.now()));
        if (!res) return undefined;
        const next: Profile = { at: deps.now(), ...(res.data ?? INACTIVE) };
        entryFor(key).profile = next;
        return next;
      });
      profile = fresh ?? profile; // a failed refresh falls back to the old profile
    }

    const now = deps.now();
    if (!profile || profile.until <= now || now - profile.at > STALE_LIMIT_MS) return null;
    return profile.score;
  }

  async function getStartRS(player: string, startedAt: number): Promise<number | null> {
    const name = player.trim();
    const key = name.toLowerCase();
    const known = entryFor(key).start;
    if (known?.at === startedAt) return known.score;

    return share(`history:${startedAt}:${key}`, async () => {
      const res = await request(name, "/rank-history?season=current&limit=5000", (body) =>
        parseStartScore(body, startedAt)
      );
      if (!res) return null;
      entryFor(key).start = { at: startedAt, score: res.data };
      return res.data;
    });
  }

  return {
    getCurrentRS,
    async getSession(player, startedAt) {
      const at = startedAt.getTime();
      const known = players.get(player.trim().toLowerCase())?.start;
      if (known?.at === at && known.score === null) return null;

      const currentRS = await getCurrentRS(player);
      if (currentRS === null) return null;
      const startRS = await getStartRS(player, at);
      return startRS === null ? null : { startRS, currentRS };
    },
  };
}

export const finalsId = createFinalsIdClient({
  apiKey: () => process.env.FINALS_ID_API_KEY?.trim(),
  fetch: (input, init) => globalThis.fetch(input, init),
  now: Date.now,
});
