import { strict as assert } from 'assert';
import { createFinalsIdClient } from '../../services/finalsId.service';
import logger from '../../util/logger';

const T0 = Date.parse('2027-01-02T12:00:00Z');
const STARTED = new Date(T0 - 60 * 60_000);
const MIN = 60_000;

const iso = (ms: number) => new Date(ms).toISOString();
const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers });

const profile = (over: Record<string, unknown> = {}) => ({
  tracked: true,
  trackingUntil: iso(T0 + 24 * 60 * MIN),
  publicUpdates: { paused: false },
  rankScoreHidden: false,
  ranked: { score: 52840 },
  ...over,
});
const history = (points: unknown[] = [{ capturedAt: iso(STARTED.getTime() - MIN), score: 51600 }]) => ({
  points,
});

type Reply = (url: string) => Response | Promise<Response>;

const isHistory = (url: string) => url.includes('/rank-history');
const ok: Reply = (url) => json(isHistory(url) ? history() : profile());

function setup(initial: Reply = ok, key: string | undefined = 'secret') {
  const state = { now: T0, reply: initial };
  const calls: { url: string; init: RequestInit }[] = [];
  const client = createFinalsIdClient({
    apiKey: () => key,
    now: () => state.now,
    fetch: (async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return state.reply(String(url));
    }) as typeof fetch,
  });
  return {
    client,
    calls,
    state,
    advance: (ms: number) => { state.now += ms; },
  };
}

const full = { startRS: 51600, currentRS: 52840 };

describe('Finals.ID service', () => {
  let errors: unknown[][];
  let originalError: typeof logger.error;

  beforeEach(() => {
    errors = [];
    originalError = logger.error;
    (logger as any).error = (...args: unknown[]) => { errors.push(args); };
  });
  afterEach(() => { logger.error = originalError; });

  describe('requests and caching', () => {
    it('sends the key, encodes # and asks for the full history', async () => {
      const { client, calls } = setup();

      assert.deepEqual(await client.getSession(' Player#1234 ', STARTED), full);

      assert.deepEqual(calls.map((c) => c.url), [
        'https://api.finals.id/v1/profiles/Player%231234?season=current',
        'https://api.finals.id/v1/profiles/Player%231234/rank-history?season=current&limit=5000',
      ]);
      assert.deepEqual(calls[0].init.headers, { Authorization: 'Bearer secret' });
      assert.equal(calls[0].init.redirect, 'error');
      assert.ok(calls[0].init.signal);
    });

    it('makes no request without a key', async () => {
      const { client, calls } = setup(ok, '');

      assert.equal(await client.getSession('Player#1234', STARTED), null);
      assert.equal(await client.getCurrentRS('Player#1234'), null);
      assert.equal(calls.length, 0);
    });

    it('reuses an active profile for 60 s and the starting RS for the whole stream', async () => {
      const { client, calls, advance } = setup();

      await client.getSession('Player#1234', STARTED);
      assert.equal(calls.length, 2);
      advance(MIN - 1);
      assert.deepEqual(await client.getSession('PLAYER#1234', STARTED), full);
      assert.equal(calls.length, 2);
      advance(1);
      await client.getSession('Player#1234', STARTED);
      assert.equal(calls.length, 3);
    });

    it('fetches the history again for a new stream', async () => {
      const { client, calls } = setup();

      await client.getSession('Player#1234', STARTED);
      await client.getSession('Player#1234', new Date(T0));

      assert.equal(calls.length, 3);
    });

    it('asks about an inactive player once per 30 minutes', async () => {
      const { client, calls, advance } = setup(() => json(profile({ tracked: false })));

      assert.equal(await client.getSession('Player#1234', STARTED), null);
      advance(29 * MIN);
      assert.equal(await client.getSession('Player#1234', STARTED), null);
      assert.equal(calls.length, 1);
      advance(2 * MIN);
      await client.getSession('Player#1234', STARTED);
      assert.equal(calls.length, 2);
    });

    it('shares simultaneous profile and history requests', async () => {
      const { client, calls } = setup();

      const results = await Promise.all(
        Array.from({ length: 20 }, () => client.getSession('Player#1234', STARTED)),
      );

      assert.equal(calls.length, 2);
      results.forEach((result) => assert.deepEqual(result, full));
    });

    it('holds 500 players and drops the least recently used', async () => {
      const { client, calls, advance } = setup(() => json(profile({ tracked: false })));

      await client.getCurrentRS('first#1');
      await client.getCurrentRS('second#1');
      for (let i = 0; i < 498; i++) {
        if (i % 50 === 0) advance(MIN);
        await client.getCurrentRS(`p${i}#1`);
      }
      await client.getCurrentRS('first#1'); // touch
      await client.getCurrentRS('extra#1'); // evicts second
      const before = calls.length;
      await client.getCurrentRS('first#1');
      assert.equal(calls.length, before);
      await client.getCurrentRS('second#1');
      assert.equal(calls.length, before + 1);
    });

    it('finishes an in-flight lookup whose player is evicted', async () => {
      let release!: (res: Response) => void;
      const { client, calls, state } = setup(
        () => new Promise<Response>((resolve) => { release = resolve; }),
      );

      const first = client.getCurrentRS('Player#1234');
      const releaseFirst = release;
      state.reply = () => json(profile({ tracked: false }));
      for (let i = 0; i < 500; i++) {
        if (i % 50 === 0) state.now += MIN;
        await client.getCurrentRS(`p${i}#1`);
      }
      const second = client.getCurrentRS('Player#1234');
      releaseFirst(json(profile()));

      assert.equal(await first, 52840);
      assert.equal(await second, 52840);
      assert.equal(calls.filter((c) => c.url.includes('Player')).length, 1);
    });

    it('sends at most 60 requests per rolling minute', async () => {
      const { client, calls, advance } = setup(() => json(profile()));

      for (let i = 0; i < 60; i++) await client.getCurrentRS(`p${i}#1`);
      assert.equal(await client.getCurrentRS('p60#1'), null);
      assert.equal(calls.length, 60);
      advance(MIN);
      assert.equal(await client.getCurrentRS('p60#1'), 52840);
      assert.equal(calls.length, 61);
    });
  });

  describe('eligibility', () => {
    const cases: [string, Record<string, unknown>][] = [
      ['untracked', { tracked: false }],
      ['expired', { trackingUntil: iso(T0 - 1) }],
      ['without an expiry', { trackingUntil: null }],
      ['paused', { publicUpdates: { paused: true } }],
      ['hidden', { rankScoreHidden: true }],
      ['unscored', { ranked: { score: null } }],
      ['unranked', { ranked: undefined }],
    ];
    for (const [name, over] of cases) {
      it(`ignores a player who is ${name}`, async () => {
        const { client, calls } = setup(() => json(profile(over)));

        assert.equal(await client.getSession('Player#1234', STARTED), null);
        assert.equal(calls.length, 1);
      });
    }

    it('accepts a score of 0 and a profile without publicUpdates', async () => {
      const { client } = setup((url) =>
        json(
          isHistory(url)
            ? history([{ capturedAt: iso(STARTED.getTime()), score: 0 }])
            : profile({ publicUpdates: undefined, ranked: { score: 0 } }),
        ),
      );

      assert.deepEqual(await client.getSession('Player#1234', STARTED), { startRS: 0, currentRS: 0 });
    });

    it('stops counting tracking that expires while cached', async () => {
      const { client, calls, advance } = setup(() =>
        json(profile({ trackingUntil: iso(T0 + 30_000) })),
      );

      assert.equal(await client.getCurrentRS('Player#1234'), 52840);
      advance(40_000);
      assert.equal(await client.getCurrentRS('Player#1234'), null);
      assert.equal(calls.length, 1);
    });
  });

  describe('starting RS', () => {
    const at = STARTED.getTime();
    const run = (points: unknown[]) =>
      setup((url) => json(isHistory(url) ? history(points) : profile()));

    it('takes the latest scored point at or before the start, in any order', async () => {
      const { client } = run([
        { capturedAt: iso(at + 1), score: 4 },
        { capturedAt: iso(at - MIN), score: 2 },
        { capturedAt: iso(at - 2 * MIN), score: 1 },
        { capturedAt: iso(at), score: null },
      ]);

      assert.equal((await client.getSession('Player#1234', STARTED))?.startRS, 2);
    });

    it('accepts a point exactly at the start', async () => {
      const { client } = run([
        { capturedAt: iso(at - MIN), score: 1 },
        { capturedAt: iso(at), score: 3 },
      ]);

      assert.equal((await client.getSession('Player#1234', STARTED))?.startRS, 3);
    });

    it('remembers that no point exists and then asks nothing', async () => {
      const { client, calls, advance } = run([{ capturedAt: iso(at + 1), score: 4 }]);

      assert.equal(await client.getSession('Player#1234', STARTED), null);
      assert.equal(calls.length, 2);
      advance(5 * MIN);
      assert.equal(await client.getSession('Player#1234', STARTED), null);
      assert.equal(calls.length, 2);
    });

    it('does not remember a failed history request', async () => {
      const { client, calls, state, advance } = setup((url) =>
        isHistory(url) ? json({}, 500) : json(profile()),
      );

      assert.equal(await client.getSession('Player#1234', STARTED), null);
      state.reply = ok;
      advance(MIN);
      assert.deepEqual(await client.getSession('Player#1234', STARTED), full);
      assert.equal(calls.length, 4);
    });

    it('treats a 404 history as no point, without pausing', async () => {
      const { client, calls } = setup((url) =>
        isHistory(url) ? json({}, 404) : json(profile()),
      );

      assert.equal(await client.getSession('Player#1234', STARTED), null);
      assert.equal(await client.getSession('Player#1234', STARTED), null);
      assert.equal(calls.length, 2);
      assert.equal(await client.getCurrentRS('Other#1'), 52840);
    });
  });

  describe('failures', () => {
    // True when a request for a new player goes out.
    let next = 0;
    async function sends(t: ReturnType<typeof setup>) {
      const before = t.calls.length;
      await t.client.getCurrentRS(`probe${next++}#1`);
      return t.calls.length > before;
    }

    async function assertPause(t: ReturnType<typeof setup>, ms: number) {
      t.advance(ms - 1);
      assert.equal(await sends(t), false, `still paused before ${ms} ms`);
      t.advance(1);
      assert.equal(await sends(t), true, `resumes after ${ms} ms`);
    }

    for (const status of [400, 403, 404, 410]) {
      it(`treats ${status} as an inactive player without pausing`, async () => {
        const t = setup(() => json({}, status));

        assert.equal(await t.client.getCurrentRS('Player#1234'), null);
        assert.equal(await t.client.getCurrentRS('Player#1234'), null);
        assert.equal(t.calls.length, 1);
        assert.equal(await sends(t), true);
      });
    }

    it('pauses 30 minutes on 401 and logs one error without the key', async () => {
      const t = setup(() => json({}, 401));

      await Promise.all([t.client.getCurrentRS('a#1'), t.client.getCurrentRS('b#1')]);
      assert.equal(errors.length, 1);
      assert.doesNotMatch(JSON.stringify(errors), /secret/);
      t.state.reply = ok;
      await assertPause(t, 30 * MIN);
    });

    const retryAfter: [string, Record<string, string> | undefined, number][] = [
      ['seconds', { 'Retry-After': '120' }, 2 * MIN],
      ['an HTTP date', { 'Retry-After': new Date(T0 + 5 * MIN).toUTCString() }, 5 * MIN],
      ['nothing', undefined, MIN],
    ];
    for (const [name, headers, ms] of retryAfter) {
      it(`pauses on 429 with Retry-After as ${name}`, async () => {
        const t = setup(() => json({}, 429, headers));

        await t.client.getCurrentRS('Player#1234');
        t.state.reply = ok;
        await assertPause(t, ms);
      });
    }

    const broken: [string, Reply][] = [
      ['408', () => json({}, 408)],
      ['500', () => json({}, 500)],
      ['a network error', () => { throw new TypeError('fetch failed'); }],
      ['a timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
      ['invalid JSON', () => new Response('<html>')],
      ['an invalid shape', () => json({ nope: true })],
    ];
    for (const [name, reply] of broken) {
      it(`pauses one minute after ${name}`, async () => {
        const t = setup(reply);

        assert.equal(await t.client.getCurrentRS('Player#1234'), null);
        t.state.reply = ok;
        await assertPause(t, MIN);
      });
    }

    it('pauses on a history response of the wrong shape', async () => {
      const t = setup((url) => json(isHistory(url) ? {} : profile()));

      assert.equal(await t.client.getSession('Player#1234', STARTED), null);
      assert.equal(await sends(t), false);
    });

    it('doubles up to 15 minutes and resets on success', async () => {
      const down: Reply = () => json({}, 503);
      const t = setup(down);

      await t.client.getCurrentRS('Player#1234');
      for (const minutes of [1, 2, 4, 8, 15]) {
        await assertPause(t, minutes * MIN); // the probe that resumes also fails
      }
      t.state.reply = ok;
      await assertPause(t, 15 * MIN);
      t.state.reply = down;
      assert.equal(await sends(t), true);
      t.state.reply = ok;
      await assertPause(t, MIN);
    });

    it('escalates once for parallel failures', async () => {
      const t = setup(() => json({}, 500));

      await Promise.all(['a#1', 'b#1', 'c#1'].map((p) => t.client.getCurrentRS(p)));
      await assertPause(t, MIN);
    });

    it('never shortens a running pause', async () => {
      const t = setup((url) =>
        url.includes('a%231')
          ? json({}, 429, { 'Retry-After': '600' })
          : json({}, 429, { 'Retry-After': '1' }),
      );

      await Promise.all([t.client.getCurrentRS('a#1'), t.client.getCurrentRS('b#1')]);
      t.state.reply = ok;
      await assertPause(t, 10 * MIN);
    });

    it('uses an active profile up to 10 minutes old while refreshing fails', async () => {
      const t = setup();

      await t.client.getSession('Player#1234', STARTED);
      t.state.reply = () => json({}, 500);
      t.advance(2 * MIN);
      assert.deepEqual(await t.client.getSession('Player#1234', STARTED), full);
      assert.equal(t.calls.length, 3);
      // Paused now: still served from cache, no request.
      assert.equal(await t.client.getCurrentRS('Player#1234'), 52840);
      assert.equal(t.calls.length, 3);
      t.advance(8 * MIN);
      assert.equal(await t.client.getCurrentRS('Player#1234'), 52840);
      t.advance(1);
      assert.equal(await t.client.getCurrentRS('Player#1234'), null);
    });

    it('uses a cached profile when over budget', async () => {
      const t = setup();

      await t.client.getCurrentRS('Player#1234');
      t.advance(MIN);
      for (let i = 0; i < 60; i++) await t.client.getCurrentRS(`p${i}#1`);
      const before = t.calls.length;
      assert.equal(await t.client.getCurrentRS('Player#1234'), 52840);
      assert.equal(t.calls.length, before);
    });
  });
});
