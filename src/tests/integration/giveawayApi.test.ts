/**
 * The dashboard routes talking over HTTP to the bot's giveaway control routes,
 * with the real database and an in-memory Twitch.
 */
import { strict as assert } from 'assert';
import type { AddressInfo } from 'net';
import http from 'http';
import express from 'express';
import session from 'express-session';
import { Op } from 'sequelize';
import { Channel, Giveaway, GiveawayEntry, dbReady } from '@/db';
import { createGiveawayControlRouter } from '@/control/giveawayControl.routes';
import giveawayRoutes, { giveawayTimeouts } from '@/routes/user/giveaway.routes';
import { csrfErrorHandler, csrfProtection } from '@/middleware/csrf.middleware';
import { createGiveawayRewardCleanup } from '@/jobs/giveawayRewardCleanup';
import {
  addRedeemEntry,
  addTicketEntry,
  clearRewardCleanup,
  getActiveGiveaway,
  listRewardCleanups,
  parseRerolls,
  parseWinners,
} from '@/services/giveaway.service';
import type { ChatSendResult } from '@/util/chatSendOutcome';

const SUFFIX = ' · previous';
const PREFIX = 'giveaway-test-api-';

/** Holds calls to one operation until released. */
function createGate() {
  let release!: () => void;
  let entered!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const reached = new Promise<void>((resolve) => { entered = resolve; });
  return { release, reached, wait: () => { entered(); return released; } };
}

interface FakeReward { title: string; cost: number; enabled: boolean; paused: boolean }

function createFakeTwitch() {
  const rewards = new Map<string, FakeReward>();
  const subscriptions = new Set<string>();
  const failures: Record<string, number> = {};
  const undeletable = new Set<string>();
  const chat = {
    messages: [] as string[],
    result: { status: 'sent' } as ChatSendResult,
    gate: null as ReturnType<typeof createGate> | null,
  };
  const gates: { create: ReturnType<typeof createGate> | null } = { create: null };
  let nextId = 0;

  const fails = (operation: string) => {
    if (!failures[operation]) return false;
    failures[operation] -= 1;
    return true;
  };
  const titleTaken = (title: string, except?: string) =>
    [...rewards].some(([id, r]) => id !== except && r.title.toLowerCase() === title.toLowerCase());

  return {
    rewards,
    subscriptions,
    failures,
    undeletable,
    chat,
    gates,
    reset() {
      rewards.clear();
      subscriptions.clear();
      undeletable.clear();
      for (const key of Object.keys(failures)) delete failures[key];
      Object.assign(chat, { messages: [], result: { status: 'sent' }, gate: null });
      gates.create = null;
    },
    twitch: {
      checkRedemptionsScope: async () => true,
      async createReward(_channelId: number, input: { title: string; cost: number; enabled?: boolean }) {
        await gates.create?.wait();
        if (fails('create')) return { ok: false as const, reason: 'error' as const, message: 'create failed' };
        if (titleTaken(input.title)) return { ok: false as const, reason: 'error' as const, message: 'duplicate title' };
        nextId += 1;
        const rewardId = `reward-${process.pid}-${Date.now()}-${nextId}`;
        rewards.set(rewardId, { title: input.title, cost: input.cost, enabled: input.enabled !== false, paused: false });
        if (fails('createTimeout')) return { ok: false as const, reason: 'error' as const, message: 'timeout' };
        return { ok: true as const, rewardId };
      },
      async readReward(_channelId: number, rewardId: string) {
        if (fails('read')) return { state: 'unknown' as const };
        const reward = rewards.get(rewardId);
        if (!reward) return { state: 'missing' as const };
        return { state: 'found' as const, snapshot: { title: reward.title, cost: reward.cost } };
      },
      async openReward(_channelId: number, rewardId: string) {
        const reward = rewards.get(rewardId);
        if (!reward || fails('open')) return false;
        Object.assign(reward, { enabled: true, paused: false });
        return true;
      },
      async updateReward(_channelId: number, rewardId: string, input: { title?: string; cost?: number }) {
        const reward = rewards.get(rewardId);
        if (!reward || fails('update')) return false;
        if (input.title?.endsWith(SUFFIX) && fails('rename')) return false;
        if (input.title && titleTaken(input.title, rewardId)) return false;
        if (input.title) reward.title = input.title;
        if (input.cost) reward.cost = input.cost;
        return true;
      },
      async deleteReward(_channelId: number, rewardId: string) {
        if (undeletable.has(rewardId)) return false;
        rewards.delete(rewardId);
        return true;
      },
      async setRewardPaused(_channelId: number, rewardId: string, paused: boolean) {
        if (paused && fails('pause')) return false;
        const reward = rewards.get(rewardId);
        if (!reward) return paused;
        reward.paused = paused;
        return true;
      },
      async findManageableRewardByTitle(_channelId: number, title: string) {
        return [...rewards].find(([, r]) => r.title.toLowerCase() === title.toLowerCase())?.[0] ?? null;
      },
      async getRewardDiagnostics(_channelId: number, rewardId: string) {
        const reward = rewards.get(rewardId);
        return reward ? ({ isPaused: reward.paused } as any) : null;
      },
    },
    async subscribeRedemption(_channel: unknown, rewardId: string) {
      if (fails('subscribe')) throw new Error('subscribe failed');
      subscriptions.add(rewardId);
    },
    async unsubscribeRedemption(_channel: unknown, rewardId: string) {
      subscriptions.delete(rewardId);
    },
    async sendMessage(message: string) {
      chat.messages.push(message);
      const result = chat.result;
      await chat.gate?.wait();
      return result;
    },
  };
}

function listen(app: express.Express): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    });
  });
}

describe('giveaway API', function () {
  this.timeout(30000);

  const fake = createFakeTwitch();
  const run = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const originalEnv = { url: process.env.BOT_CONTROL_URL, secret: process.env.BOT_CONTROL_SECRET };
  const originalTimeout = giveawayTimeouts.announceMs;
  const originalUpdate = Giveaway.update;
  const originalCreate = Giveaway.create;
  const servers: http.Server[] = [];
  let webUrl = '';
  let botUrl = '';
  let channelNumber = 0;

  before(async () => {
    await dbReady;
    await cleanup();
    process.env.BOT_CONTROL_SECRET = originalEnv.secret || 'giveaway-test-secret';

    const bot = express();
    bot.use(express.json());
    bot.use(createGiveawayControlRouter(fake as any));
    const web = express();
    web.use(express.json());
    web.use(session({ secret: 'giveaway-test', resave: false, saveUninitialized: false }));
    web.post('/test/login', (req: any, res) => {
      Object.assign(req.session, { twitchUsername: req.body.username, isUser: true });
      res.json({});
    });
    web.get('/test/csrf', csrfProtection, (req, res) => { res.json({ token: req.csrfToken() }); });
    web.use(giveawayRoutes);
    web.use(csrfErrorHandler);

    const [botServer, webServer] = [await listen(bot), await listen(web)];
    servers.push(botServer.server, webServer.server);
    botUrl = botServer.url;
    webUrl = webServer.url;
  });

  beforeEach(() => {
    fake.reset();
    process.env.BOT_CONTROL_URL = botUrl;
  });

  afterEach(() => {
    Giveaway.update = originalUpdate;
    Giveaway.create = originalCreate;
    giveawayTimeouts.announceMs = originalTimeout;
    fake.gates.create?.release();
    fake.chat.gate?.release();
  });

  after(async () => {
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
    if (originalEnv.url === undefined) delete process.env.BOT_CONTROL_URL;
    else process.env.BOT_CONTROL_URL = originalEnv.url;
    if (originalEnv.secret === undefined) delete process.env.BOT_CONTROL_SECRET;
    else process.env.BOT_CONTROL_SECRET = originalEnv.secret;
    await cleanup();
  });

  async function cleanup() {
    const rows = await Giveaway.findAll({ where: { channel: { [Op.like]: `${PREFIX}%` } } });
    const ids = rows.map((r) => r.id);
    if (ids.length) {
      await GiveawayEntry.destroy({ where: { giveaway_id: ids } });
      await Giveaway.destroy({ where: { id: ids } });
    }
    await Channel.destroy({ where: { username: { [Op.like]: `${PREFIX}%` } } });
  }

  // --- helpers ---

  async function signIn() {
    channelNumber += 1;
    const channel = `${PREFIX}${run}-${channelNumber}`;
    await Channel.create({ username: channel, twitch_user_id: `tid-${channel}` });

    let cookie = '';
    const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(`${webUrl}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      const text = await res.text();
      return { status: res.status, body: (text.startsWith('{') ? JSON.parse(text) : text) as any };
    };
    await request('POST', '/test/login', { username: channel });
    const token = (await request('GET', '/test/csrf')).body.token as string;
    const post = (path: string, body: unknown = {}) =>
      request('POST', `/api/user/giveaways${path}`, body, { 'x-csrf-token': token });
    const get = (path: string) => request('GET', `/api/user/giveaways${path}`);
    const active = async () => (await getActiveGiveaway(channel))!;
    return { channel, post, get, request, active };
  }

  type User = Awaited<ReturnType<typeof signIn>>;

  const entryCount = (id: number) => GiveawayEntry.count({ where: { giveaway_id: id } });

  async function startRedeem() {
    const user = await signIn();
    const res = await user.post('/redeem/start', { prize: 'Key', cost: 100, winnerCount: 2 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const giveaway = await user.active();
    for (const viewer of ['a', 'b', 'c', 'd']) {
      await addRedeemEntry({
        rewardId: giveaway.reward_id!,
        channel: user.channel,
        userId: viewer,
        username: viewer.toUpperCase(),
        redemptionId: `${user.channel}-${viewer}`,
      });
    }
    return { ...user, first: giveaway.id, firstReward: giveaway.reward_id! };
  }

  async function startTicketWithWinner() {
    const user = await signIn();
    assert.equal((await user.post('', { prize: 'Skin' })).status, 200);
    const { id } = await user.active();
    for (const viewer of ['a', 'b', 'c']) {
      await addTicketEntry({ channel: user.channel, userId: viewer, username: viewer.toUpperCase() });
    }
    assert.equal((await user.post('/lock', { giveawayId: id })).status, 200);
    const draw = await user.post('/draw', { giveawayId: id, winnerCount: 0 });
    assert.equal(draw.status, 200, JSON.stringify(draw.body));
    return { ...user, id, winner: draw.body.winner.userId as string };
  }

  const nextRound = async (user: User) => user.post('/reset', { giveawayId: (await user.active()).id });

  async function runCleanup(channel: string) {
    await createGiveawayRewardCleanup({
      listCleanups: () => listRewardCleanups(channel),
      getChannel: (username) => Channel.findOne({ where: { username } }),
      unsubscribe: fake.unsubscribeRedemption,
      deleteReward: fake.twitch.deleteReward,
      clear: clearRewardCleanup,
    }).runOnce();
  }

  /** After a failed or partial round change: nothing lost, a retry works, no rewards are left over. */
  async function assertRecoverable(user: User & { first: number }) {
    const before = await user.active();
    assert.ok(fake.rewards.has(before.reward_id!), 'the active giveaway still has its reward');
    assert.equal(await entryCount(user.first), 4);

    const retry = await nextRound(user);
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    const after = await user.active();
    assert.equal(after.round_number, before.round_number + 1);
    assert.deepEqual(
      fake.rewards.get(after.reward_id!),
      { title: 'Key', cost: 100, enabled: true, paused: false },
    );
    await runCleanup(user.channel);
    assert.deepEqual([...fake.rewards.keys()], [after.reward_id]);
    assert.deepEqual([...fake.subscriptions], [after.reward_id]);
    assert.deepEqual(await listRewardCleanups(user.channel), []);
    assert.equal(await entryCount(user.first), 4);
  }

  /** The giveaway is still on round one with its reward redeemable under its own name. */
  async function assertRolledBack(user: User & { first: number; firstReward: string }) {
    const giveaway = await user.active();
    assert.equal(giveaway.id, user.first);
    assert.equal(giveaway.reward_id, user.firstReward);
    assert.deepEqual([...fake.rewards.keys()], [user.firstReward]);
    assert.deepEqual(fake.rewards.get(user.firstReward), { title: 'Key', cost: 100, enabled: true, paused: false });
  }

  async function snapshot(channel: string) {
    const rows = await Giveaway.findAll({ where: { channel }, order: [['id', 'ASC']] });
    return {
      rows: rows.map((r) => r.toJSON()),
      entries: await Promise.all(rows.map((r) => entryCount(r.id))),
      rewards: [...fake.rewards].map(([id, r]) => [id, { ...r }]),
      chat: fake.chat.messages.length,
    };
  }

  const mutations = (giveawayId: number | undefined, userId = 'a') => {
    const id = giveawayId === undefined ? {} : { giveawayId };
    return [
      ['/draw', { ...id, winnerCount: 1 }],
      ['/update', { ...id, prize: 'Changed', cost: 5 }],
      ['/lock', id],
      ['/pause', id],
      ['/resume', id],
      ['/reset', id],
      ['/close', id],
      ['/redeem/close', id],
      ['/entries/remove', { ...id, userId }],
    ] as [string, unknown][];
  };

  // --- ownership, sessions and stale requests ---

  it("refuses another channel's giveaway id on every route that takes one", async () => {
    const owner = await startRedeem();
    await owner.post('/draw', { giveawayId: owner.first, winnerCount: 0 });
    const winner = parseWinners(await owner.active())[0].userId;
    const other = await startTicketWithWinner();
    const before = [await snapshot(owner.channel), await snapshot(other.channel)];

    const calls: [string, unknown][] = [
      [`/${owner.first}/reroll`, { userId: winner }],
      [`/${owner.first}/claim`, { userId: winner, claimed: true }],
      ['/announce', { giveawayId: owner.first, userId: winner }],
      ...mutations(owner.first, winner),
    ];
    for (const [path, body] of calls) {
      const res = await other.post(path, body);
      assert.ok([404, 409].includes(res.status), `${path}: ${res.status}`);
    }
    assert.equal((await other.get(`/${owner.first}/entries`)).status, 404);
    for (const path of ['/giveaway/redeem/pause', '/giveaway/redeem/update', '/giveaway/redeem/stop', '/giveaway/redeem/reset', '/giveaway/announce']) {
      const res = await fetch(`${botUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel: other.channel, giveawayId: owner.first, userId: winner }),
      });
      assert.ok([404, 409].includes(res.status), `bot ${path}: ${res.status}`);
    }

    assert.deepEqual([await snapshot(owner.channel), await snapshot(other.channel)], before);
  });

  it('needs a session and a CSRF token', async () => {
    const user = await startTicketWithWinner();
    const paths = [
      `/${user.id}/reroll`,
      `/${user.id}/claim`,
      '/announce',
      ...mutations(user.id).map(([path]) => path),
      '',
      '/redeem/start',
    ];
    const before = await snapshot(user.channel);
    for (const path of paths) {
      const noToken = await user.request('POST', `/api/user/giveaways${path}`, { giveawayId: user.id });
      assert.equal(noToken.status, 403, path);
      const signedOut = await fetch(`${webUrl}/api/user/giveaways${path}`, { method: 'POST' });
      assert.equal(signedOut.status, 401, path);
    }
    assert.deepEqual(await snapshot(user.channel), before);
  });

  it('refuses every mutation with an old or missing giveaway id', async () => {
    const user = await startRedeem();
    await user.post('/draw', { giveawayId: user.first, winnerCount: 0 });
    assert.equal((await nextRound(user)).status, 200);
    const current = await user.active();
    await addRedeemEntry({
      rewardId: current.reward_id!, channel: user.channel, userId: 'a', username: 'A',
      redemptionId: `${user.channel}-second`,
    });
    const before = await snapshot(user.channel);

    const calls = [...mutations(user.first), ...mutations(undefined), ['/announce', { userId: 'a' }] as [string, unknown]];
    for (const [path, body] of calls) {
      const res = await user.post(path, body);
      assert.equal(res.status, 409, `${path} ${JSON.stringify(body)}`);
      assert.equal(res.body.reason, 'changed', path);
    }
    for (const giveawayId of [user.first, undefined]) {
      for (const path of ['/giveaway/redeem/pause', '/giveaway/redeem/update', '/giveaway/redeem/stop', '/giveaway/redeem/reset', '/giveaway/announce']) {
        if (path === '/giveaway/announce' && giveawayId !== undefined) continue; // ended giveaways can be announced
        const res = await fetch(`${botUrl}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ channel: user.channel, giveawayId, userId: 'a', paused: true, settings: { title: 'Changed' } }),
        });
        assert.equal(res.status, 409, `bot ${path} ${giveawayId}`);
        assert.equal(((await res.json()) as any).reason, 'changed');
      }
    }

    assert.deepEqual(await snapshot(user.channel), before);
    assert.ok(fake.rewards.has(current.reward_id!));
  });

  it('pauses, resumes, closes entries and ends a channel-point giveaway', async () => {
    const user = await startRedeem();
    const giveawayId = user.first;
    const reward = () => fake.rewards.get(user.firstReward)!;

    assert.equal((await user.post('/pause', { giveawayId })).status, 200);
    assert.deepEqual([(await user.active()).status, reward().paused], ['paused', true]);
    assert.equal((await user.post('/resume', { giveawayId })).status, 200);
    assert.deepEqual([(await user.active()).status, reward().paused], ['open', false]);
    assert.equal((await user.post('/update', { giveawayId, prize: 'Gold key' })).body.giveaway.prize, 'Gold key');
    assert.equal(reward().title, 'Gold key');
    assert.equal((await user.post('/entries/remove', { giveawayId, userId: 'a' })).status, 200);
    assert.equal((await user.post('/lock', { giveawayId })).status, 200);
    assert.deepEqual([(await user.active()).status, reward().paused], ['locked', true]);
    assert.equal((await user.post('/redeem/close', { giveawayId })).status, 200);
    assert.equal(await getActiveGiveaway(user.channel), null);
    assert.equal(fake.rewards.size, 0);
    assert.equal(await entryCount(giveawayId), 3);
  });

  it('saves settings on Twitch and in the database, or in neither', async () => {
    const user = await startRedeem();
    const giveawayId = user.first;
    const before = await snapshot(user.channel);
    fake.failures.update = 1;
    const rejected = await user.post('/update', { giveawayId, prize: 'Gold', cost: 5, maxPerStream: 9 });
    assert.equal(rejected.status, 502);
    assert.match(rejected.body.error, /rejected/);
    assert.deepEqual(await snapshot(user.channel), before);

    const saved = await user.post('/update', { giveawayId, prize: 'Gold', cost: 5, winnerCount: 3, maxPerStream: 9 });
    assert.equal(saved.status, 200);
    assert.deepEqual(
      [saved.body.giveaway.prize, saved.body.giveaway.rewardCost, saved.body.giveaway.targetWinnerCount, saved.body.giveaway.maxPerStream],
      ['Gold', 5, 3, 9],
    );
    assert.deepEqual(fake.rewards.get(user.firstReward), { title: 'Gold', cost: 5, enabled: true, paused: false });
    const cleared = await user.post('/update', { giveawayId, maxPerStream: 0 });
    assert.deepEqual([cleared.body.giveaway.maxPerStream, cleared.body.giveaway.prize], [null, 'Gold']);
  });

  it('does not end a channel-point giveaway without removing its reward', async () => {
    const user = await startRedeem();
    assert.equal((await user.post('/close', { giveawayId: user.first })).status, 400);
    await assertRolledBack(user);
  });

  it('does not open another round while a giveaway has no reward', async () => {
    const user = await signIn();
    const gate = (fake.gates.create = createGate());
    const starting = user.post('/redeem/start', { prize: 'Key', cost: 100 });
    await gate.reached;
    const { id } = await user.active();
    assert.equal((await user.post('/reset', { giveawayId: id })).status, 409);
    gate.release();
    assert.equal((await starting).status, 200);
    const giveaway = await user.active();
    assert.equal(giveaway.id, id);
    assert.ok(fake.rewards.has(giveaway.reward_id!));
    assert.equal(await Giveaway.count({ where: { channel: user.channel } }), 1);
  });

  // --- reward transitions ---

  for (const step of ['read', 'pause', 'rename', 'create']) {
    it(`keeps round one running when the ${step} step fails`, async () => {
      const user = await startRedeem();
      fake.failures[step] = 1;
      const res = await nextRound(user);
      assert.equal(res.status, 502);
      await assertRolledBack(user);
      await assertRecoverable(user);
    });
  }

  it('replaces a reward whose creation timed out after succeeding', async () => {
    const user = await startRedeem();
    fake.failures.createTimeout = 1;
    assert.equal((await nextRound(user)).status, 200);
    assert.equal(fake.rewards.size, 1);
    await assertRecoverable(user);
  });

  it('recovers when creation keeps timing out', async () => {
    const user = await startRedeem();
    fake.failures.createTimeout = 2;
    assert.equal((await nextRound(user)).status, 502);
    assert.equal((await user.active()).id, user.first);
    await assertRecoverable(user);
  });

  it('keeps round one running when the next round cannot be saved', async () => {
    const user = await startRedeem();
    Giveaway.create = (async () => { throw new Error('database is locked'); }) as any;
    assert.equal((await nextRound(user)).status, 502);
    Giveaway.create = originalCreate;
    await assertRolledBack(user);
    await assertRecoverable(user);
  });

  it('keeps the new round when its reward cannot be opened, and resume opens it', async () => {
    const user = await startRedeem();
    fake.failures.open = 2;
    const res = await nextRound(user);
    assert.equal(res.status, 502);
    assert.match(res.body.error, /Press Resume/);
    const current = await user.active();
    assert.deepEqual([current.round_number, current.status], [2, 'paused']);
    assert.deepEqual([...fake.rewards.keys()], [current.reward_id]);

    assert.equal((await user.post('/resume', { giveawayId: current.id })).status, 200);
    assert.deepEqual(fake.rewards.get(current.reward_id!), { title: 'Key', cost: 100, enabled: true, paused: false });
    await assertRecoverable(user);
  });

  it('deletes the old reward later when it cannot be deleted at once', async () => {
    const user = await startRedeem();
    fake.undeletable.add(user.firstReward);
    assert.equal((await nextRound(user)).status, 200);
    await runCleanup(user.channel);
    assert.equal(fake.rewards.get(user.firstReward)!.paused, true);
    assert.deepEqual((await listRewardCleanups(user.channel)).map((c) => c.rewardId), [user.firstReward]);

    fake.undeletable.clear();
    await runCleanup(user.channel);
    assert.equal(fake.rewards.has(user.firstReward), false);
    await assertRecoverable(user);
  });

  it('recovers from a crash after the old reward was renamed', async () => {
    const user = await startRedeem();
    Object.assign(fake.rewards.get(user.firstReward)!, { title: `Key${SUFFIX}`, paused: true });
    await assertRecoverable(user);
  });

  it('recovers from a crash after the new reward was created', async () => {
    const user = await startRedeem();
    Object.assign(fake.rewards.get(user.firstReward)!, { title: `Key${SUFFIX}`, paused: true });
    fake.rewards.set('leftover', { title: 'Key', cost: 1, enabled: false, paused: false });
    await assertRecoverable(user);
  });

  it('rebuilds a reward that was removed on Twitch', async () => {
    const user = await startRedeem();
    fake.rewards.clear();
    assert.equal((await nextRound(user)).status, 200);
    const current = await user.active();
    assert.equal(current.round_number, 2);
    assert.deepEqual(fake.rewards.get(current.reward_id!), { title: 'Key', cost: 100, enabled: true, paused: false });
    await assertRecoverable(user);
  });

  it('can end again after closing failed once the reward was gone', async () => {
    const user = await startRedeem();
    Giveaway.update = (async () => { throw new Error('database is locked'); }) as any;
    assert.equal((await user.post('/redeem/close', { giveawayId: user.first })).status, 502);
    Giveaway.update = originalUpdate;
    assert.equal((await user.active()).id, user.first);

    assert.equal((await user.post('/redeem/close', { giveawayId: user.first })).status, 200);
    assert.equal(await getActiveGiveaway(user.channel), null);
    assert.equal(fake.rewards.size, 0);
    assert.equal(await entryCount(user.first), 4);
  });

  it('leaves no giveaway or reward behind when starting fails after the reward exists', async () => {
    const user = await signIn();
    fake.failures.subscribe = 1;
    assert.equal((await user.post('/redeem/start', { prize: 'Key', cost: 100 })).status, 502);
    assert.equal(await getActiveGiveaway(user.channel), null);
    assert.equal(fake.rewards.size, 0);

    assert.equal((await user.post('/redeem/start', { prize: 'Key', cost: 100 })).status, 200);
    assert.ok(fake.rewards.has((await user.active()).reward_id!));
  });

  it('runs one of two simultaneous next rounds', async () => {
    const user = await startRedeem();
    const gate = (fake.gates.create = createGate());
    const running = user.post('/reset', { giveawayId: user.first });
    await gate.reached;

    const second = await user.post('/reset', { giveawayId: user.first });
    assert.equal(second.status, 409);
    assert.equal(second.body.reason, 'in_progress');
    assert.match(second.body.error, /still finishing/);
    const ending = await user.post('/redeem/close', { giveawayId: user.first });
    assert.equal(ending.body.reason, 'in_progress');
    const editing = await user.post('/update', { giveawayId: user.first, prize: 'Other', cost: 5 });
    assert.equal(editing.body.reason, 'in_progress');

    gate.release();
    assert.equal((await running).status, 200);
    assert.equal(await Giveaway.count({ where: { channel: user.channel } }), 2);
    assert.equal(fake.rewards.size, 1);
  });

  // --- announcements ---

  const announce = (user: User & { id: number; winner: string }, repeat: boolean) =>
    user.post('/announce', { giveawayId: user.id, userId: user.winner, repeat });
  const announcement = async (user: User) => parseWinners(await user.active())[0].announcement;

  it('records a rejected message as not announced, and sends it again when asked', async () => {
    const user = await startTicketWithWinner();
    fake.chat.result = { status: 'rejected', code: 'filtered' };
    const res = await announce(user, false);
    assert.equal(res.status, 502);
    assert.equal(res.body.outcome, 'failed');
    assert.equal(res.body.message, 'The chat filter blocked it.');
    assert.equal((await announcement(user))!.status, 'failed');

    fake.chat.result = { status: 'sent' };
    assert.equal((await announce(user, false)).body.outcome, 'sent');
    assert.equal(fake.chat.messages.length, 2);
  });

  it('does not resend an unconfirmed message by itself, only from the button', async () => {
    const user = await startTicketWithWinner();
    fake.chat.result = { status: 'unknown' };
    const first = await announce(user, false);
    assert.deepEqual([first.status, first.body.outcome], [202, 'unknown']);
    const retry = await announce(user, false);
    assert.deepEqual([retry.status, retry.body.outcome], [202, 'unknown']);
    assert.equal(fake.chat.messages.length, 1);

    fake.chat.result = { status: 'sent' };
    assert.equal((await announce(user, true)).body.outcome, 'sent');
    assert.equal(fake.chat.messages.length, 2);
    assert.equal((await announce(user, false)).body.outcome, 'already_sent');
    assert.equal((await announce(user, true)).status, 409);
    assert.equal(fake.chat.messages.length, 2);
  });

  it("counts Twitch's duplicate drop as sent", async () => {
    const user = await startTicketWithWinner();
    fake.chat.result = { status: 'rejected', code: 'msg_duplicate' };
    const res = await announce(user, false);
    assert.deepEqual([res.status, res.body.outcome], [200, 'sent']);
    assert.equal((await announcement(user))!.status, 'sent');
  });

  it('records a delivery that finishes after the dashboard stopped waiting', async () => {
    const user = await startTicketWithWinner();
    const gate = (fake.chat.gate = createGate());
    giveawayTimeouts.announceMs = 200;
    const res = await announce(user, false);
    assert.deepEqual([res.status, res.body.outcome], [202, 'unknown']);

    gate.release();
    for (let i = 0; i < 100 && (await announcement(user))!.status === 'sending'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal((await announcement(user))!.status, 'sent');
    assert.equal((await announce(user, false)).body.outcome, 'already_sent');
    assert.equal(fake.chat.messages.length, 1);
  });

  it('reports a failure when the bot cannot be reached', async () => {
    const user = await startTicketWithWinner();
    const closed = await listen(express());
    await new Promise((resolve) => closed.server.close(resolve));
    process.env.BOT_CONTROL_URL = closed.url;

    const res = await announce(user, false);
    assert.deepEqual([res.status, res.body.outcome], [502, 'failed']);
    assert.equal(await announcement(user), undefined);
    assert.equal(fake.chat.messages.length, 0);
  });

  it('sends once when two announcements arrive together', async () => {
    const user = await startTicketWithWinner();
    const gate = (fake.chat.gate = createGate());
    const first = announce(user, false);
    await gate.reached;

    const second = await announce(user, false);
    assert.deepEqual([second.status, second.body.outcome], [202, 'sending']);
    assert.equal((await announce(user, true)).status, 409);

    gate.release();
    assert.equal((await first).body.outcome, 'sent');
    assert.equal(fake.chat.messages.length, 1);
  });

  it('leaves the replacement unannounced when a winner is rerolled while sending', async () => {
    const user = await startTicketWithWinner();
    const gate = (fake.chat.gate = createGate());
    const sending = announce(user, false);
    await gate.reached;

    assert.equal((await user.post(`/${user.id}/reroll`, { userId: user.winner })).status, 200);
    gate.release();
    assert.equal((await sending).body.outcome, 'sent');

    const row = await user.active();
    assert.equal(parseRerolls(row)[0].userId, user.winner);
    assert.notEqual(parseWinners(row)[0].userId, user.winner);
    assert.equal(parseWinners(row)[0].announcement, undefined);
  });
});
