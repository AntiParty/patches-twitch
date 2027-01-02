import crypto from 'crypto';
import { promisify } from 'util';
import zlib from 'zlib';
import { getLatestBoard, readCacheMeta } from '@/util/leaderboardCache';

const gzip = promisify(zlib.gzip);
const brotli = promisify(zlib.brotliCompress);

export type LeaderboardEncoding = 'br' | 'gzip' | 'identity';

export interface LeaderboardResponse {
  etag: string;
  encode(encoding: LeaderboardEncoding): Promise<Buffer>;
}

function buildResponse(payload: unknown): LeaderboardResponse {
  const body = Buffer.from(JSON.stringify(payload));
  const encoded: Partial<Record<LeaderboardEncoding, Promise<Buffer>>> = { identity: Promise.resolve(body) };
  return {
    // Weak: the same tag covers every encoding of this body.
    etag: `W/"${crypto.createHash('sha1').update(body).digest('base64url')}"`,
    encode: (encoding) => encoded[encoding] ??= encoding === 'br'
      // Quality 5 is close to gzip's speed; the default of 11 takes seconds on this body.
      ? brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } })
      : gzip(body),
  };
}

let current: { key: string; response: LeaderboardResponse } | null = null;

/** The /api/leaderboard body, rebuilt only when the board or its check times change. */
export async function getLeaderboardResponse(): Promise<LeaderboardResponse | null> {
  const board = await getLatestBoard();
  if (!board) return null;

  // Check times are written by the bot's cache updater; absent until its first poll.
  const meta = await readCacheMeta().catch(() => null);
  const lastCheckedAt = typeof meta?.lastCheckedAt === 'string' ? meta.lastCheckedAt : null;
  const nextCheckAt = typeof meta?.nextCheckAt === 'string' ? meta.nextCheckAt : null;

  const key = JSON.stringify([board.season, board.stamp, lastCheckedAt, nextCheckAt]);
  if (current?.key !== key) {
    current = {
      key,
      response: buildResponse({
        season: board.season,
        mode: 'ranked',
        updated: board.mtime.toISOString(),
        lastCheckedAt,
        nextCheckAt,
        data: board.players,
      }),
    };
  }
  return current.response;
}
