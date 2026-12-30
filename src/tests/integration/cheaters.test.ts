/** The public and admin cheater list routes over HTTP, with temporary databases and cache files. */
import { strict as assert } from 'assert';
import type { AddressInfo } from 'net';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import session from 'express-session';
import axios from 'axios';
import { Channel, Cheater, CheaterBoardEvent, CheaterClip, dbReady } from '@/db';
import { LeaderboardHistory } from '@/dbLeaderboardHistory';
import adminRoutes from '@/routes/admin/cheaters.routes';
import publicRoutes from '@/routes/cheaters.routes';
import { csrfErrorHandler, csrfProtection } from '@/middleware/csrf.middleware';
import { clearPublicCheaterCache } from '@/services/cheaters.service';
import { trackCheaterPresence } from '@/services/cheaterTracking.service';
import { recordLeaderboardHistory, resetHistoryStateForTests } from '@/services/leaderboardHistory.service';
import type { LeaderboardPlayer } from '@/services/embarkLeaderboard.service';

const SEASON = 12;
const ADMIN = 'cheater-test-admin';
const STAFF = 'cheater-test-staff';
const STEAM_URL = 'https://steamcommunity.com/profiles/76561198000000001';
const CLIP = { url: 'https://clips.twitch.tv/FunnyClipSlug', title: 'Wall tracking' };

function player(name: string, rank: number, rankScore = 48000): LeaderboardPlayer {
  return {
    rank, change: 0, name, steamName: '', psnName: '', xboxName: '',
    clubTag: '', leagueNumber: 20, league: 'Diamond 1', rankScore,
  };
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

interface Client {
  send(method: string, url: string, body?: unknown): Promise<{ status: number; body: any; text: string }>;
}

describe('cheater list API', function () {
  this.timeout(15000);

  let server: http.Server;
  let base: string;
  let dir: string;
  let previousDir: string | undefined;
  let admin: Client;
  let staff: Client;
  let visitor: Client;
  const realPost = axios.post;

  const writeBoard = (players: LeaderboardPlayer[]) => {
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ season: SEASON, updatedAt: '2026-10-23T21:00:00.000Z' }));
    fs.writeFileSync(path.join(dir, `regular_s${SEASON}.json`), JSON.stringify(players));
  };

  async function client(username: string | null): Promise<Client> {
    const res = await fetch(`${base}/_login${username ? `?user=${username}` : ''}`);
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    const { token } = await res.json() as { token: string };
    return {
      async send(method, url, body) {
        const response = await fetch(`${base}${url}`, {
          method,
          headers: { cookie, 'x-csrf-token': token, 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, text, body: JSON.parse(text) };
      },
    };
  }

  const add = async (body: Record<string, unknown>) => {
    const res = await admin.send('POST', '/admin/api/cheaters', body);
    assert.equal(res.status, 201, res.text);
    return res.body.cheater;
  };
  const publicList = async () => (await visitor.send('GET', '/api/cheaters')).body.cheaters as any[];

  before(async () => {
    await dbReady;
    // Never let the audit log reach a real Discord webhook from a developer's .env.
    axios.post = (async () => ({})) as typeof axios.post;
    for (const [username, role] of [[ADMIN, 'admin'], [STAFF, 'Staff']]) {
      await Channel.destroy({ where: { username } });
      await Channel.create({ username, role });
    }

    const app = express();
    app.use(express.json());
    app.use(session({ secret: 'test', resave: false, saveUninitialized: true }));
    app.get('/_login', csrfProtection, (req: any, res) => {
      const user = req.query.user;
      if (user) Object.assign(req.session, { isUser: true, twitchUsername: user });
      res.json({ token: req.csrfToken() });
    });
    app.use(publicRoutes);
    app.use('/admin/api', csrfProtection);
    app.use('/admin', adminRoutes);
    app.use(csrfErrorHandler);
    await new Promise<void>(resolve => { server = app.listen(0, resolve); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    admin = await client(ADMIN);
    staff = await client(STAFF);
    visitor = await client(null);
  });

  after(async () => {
    axios.post = realPost;
    await new Promise<void>(resolve => server.close(() => resolve()));
    await Channel.destroy({ where: { username: [ADMIN, STAFF] } });
  });

  beforeEach(async () => {
    previousDir = process.env.CHEATER_CACHE_DIR;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheater-api-'));
    process.env.CHEATER_CACHE_DIR = dir;
    await Promise.all([Cheater, CheaterClip, CheaterBoardEvent, LeaderboardHistory].map(m => (m as any).destroy({ where: {} })));
    resetHistoryStateForTests();
    clearPublicCheaterCache();
    writeBoard([player('Foo#1234', 412), player('Other#0001', 2)]);
  });

  afterEach(() => {
    if (previousDir === undefined) delete process.env.CHEATER_CACHE_DIR;
    else process.env.CHEATER_CACHE_DIR = previousDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses every write from visitors and Staff', async () => {
    const { id, clips } = await add({ name: 'Foo#1234', clips: [CLIP] });
    const writes: [string, string, unknown?][] = [
      ['POST', '/admin/api/cheaters', { name: 'New#1234' }],
      ['PATCH', `/admin/api/cheaters/${id}`, { status: 'banned' }],
      ['DELETE', `/admin/api/cheaters/${id}`],
      ['POST', `/admin/api/cheaters/${id}/restore`],
      ['POST', `/admin/api/cheaters/${id}/clips`, CLIP],
      ['DELETE', `/admin/api/cheaters/${id}/clips/${clips[0].id}`],
      ['GET', '/admin/api/cheaters'],
      ['GET', '/admin/api/cheaters/lookup?name=Foo%231234'],
    ];
    for (const who of [visitor, staff]) {
      for (const [method, url, body] of writes) {
        const res = await who.send(method, url, body);
        assert.equal(res.status, 403, `${method} ${url}: ${res.text}`);
        assert.notEqual(res.text, 'Forbidden: invalid CSRF token');
      }
    }
    const [entry] = await publicList();
    assert.deepEqual([entry.status, entry.clips.length, await Cheater.count()], ['suspected', 1, 1]);
  });

  it('adds a name to the public list at once, without any private field', async () => {
    fs.writeFileSync(path.join(dir, 'banned_players.json'), JSON.stringify([{ id: 'foo#1234' }]));
    assert.deepEqual(await publicList(), []); // primes the public cache
    const added = await add({ name: 'Foo#1234', note: 'Seen aiming through walls', adminNote: 'SECRET-NOTE', clips: [CLIP] });
    assert.deepEqual([added.adminNote, added.createdBy, added.onBanList, added.clips[0].addedBy], ['SECRET-NOTE', ADMIN, true, ADMIN]);

    const res = await visitor.send('GET', '/api/cheaters');
    for (const secret of ['SECRET-NOTE', ADMIN, 'adminNote', 'createdBy', 'addedBy', 'onBanList', 'removedAt', 'admin_note', 'created_by']) {
      assert.ok(!res.text.includes(secret), `public response leaks ${secret}`);
    }
    assert.equal(res.body.updatedAt, '2026-10-23T21:00:00.000Z');
    const [entry] = res.body.cheaters;
    assert.deepEqual(entry.board, { state: 'on', rank: 412, league: 'Diamond 1', rankScore: 48000, leftAt: null });
    assert.deepEqual(entry.activity, { playing: false, lastActiveAt: null });
    assert.deepEqual(entry.clips.map((c: any) => [c.url, c.title]), [[CLIP.url, CLIP.title]]);
    assert.ok(entry.lastSeenAt && entry.addedAt);
    assert.equal(entry.status, 'suspected'); // a ban list match never changes it
  });

  it('shows where a name that left was last ranked, and unknown for a new season', async () => {
    await add({ name: 'Foo#1234' });
    const filler = Array.from({ length: 9000 }, (_, i) => player(`filler${i}#0000`, i + 1));
    writeBoard(filler);
    const leftAt = new Date(Date.now() + 1000);
    assert.equal(await trackCheaterPresence(SEASON, filler, leftAt), 1);
    clearPublicCheaterCache();
    const [entry] = await publicList();
    assert.deepEqual(entry.board, { state: 'off', rank: 412, league: null, rankScore: null, leftAt: leftAt.toISOString() });

    fs.writeFileSync(path.join(dir, 'meta.json'), '{"season":13}');
    fs.writeFileSync(path.join(dir, 'regular_s13.json'), JSON.stringify(filler));
    clearPublicCheaterCache();
    const [next] = await publicList();
    assert.deepEqual(next.board, { state: 'unknown', rank: null, league: null, rankScore: null, leftAt: null });
  });

  it('still loads with the board unknown when the cache is missing or unreadable', async () => {
    await add({ name: 'Foo#1234' });
    for (const breakCache of [
      () => fs.writeFileSync(path.join(dir, `regular_s${SEASON}.json`), 'not json'),
      () => fs.rmSync(path.join(dir, `regular_s${SEASON}.json`)),
      () => fs.rmSync(path.join(dir, 'meta.json')),
    ]) {
      breakCache();
      clearPublicCheaterCache();
      const [entry] = await publicList();
      assert.equal(entry.name, 'Foo#1234');
      assert.equal(entry.board.state, 'unknown');
    }
    const added = await add({ name: 'Other#0001' });
    assert.equal(added.board.state, 'unknown');
    assert.equal(await CheaterBoardEvent.count(), 0);
    assert.equal((await admin.send('GET', '/admin/api/cheaters/lookup?name=Foo%231234')).status, 503);
  });

  it('looks a typed name up on the board and the ban list', async () => {
    fs.writeFileSync(path.join(dir, 'banned_players.json'), JSON.stringify([{ id: 'Foo#1234' }]));
    const lookup = (name: string) => admin.send('GET', `/admin/api/cheaters/lookup?name=${encodeURIComponent(name)}`);
    assert.deepEqual((await lookup(' FOO#1234 ')).body, { onBoard: true, rank: 412, league: 'Diamond 1', onBanList: true });
    assert.deepEqual((await lookup('Nobody#0000')).body, { onBoard: false, rank: null, league: null, onBanList: false });
    assert.equal((await lookup('Nobody')).status, 400);
  });

  it('accepts clip links only from the exact hosts over https', async () => {
    const { id } = await add({ name: 'Foo#1234' });
    const post = (url: unknown) => admin.send('POST', `/admin/api/cheaters/${id}/clips`, { url, title: 'Clip' });
    for (const url of [
      'https://clips.twitch.tv/Slug', 'https://www.twitch.tv/videos/123', 'https://www.twitch.tv/someone/clip/Slug',
      'https://www.youtube.com/watch?v=abc', 'https://youtu.be/abc', 'https://medal.tv/games/the-finals/clips/abc',
    ]) {
      assert.equal((await post(url)).status, 201, url);
    }
    for (const url of [
      'https://youtube.com.evil.com/watch?v=abc', 'https://evil.com/youtube.com', 'https://notyoutube.com/abc',
      'http://youtube.com/watch?v=abc', 'javascript:alert(1)', 'data:text/html,hi',
      'https://user:pw@youtube.com/abc', 'https://youtube.com@evil.com/abc', 'https://youtube.com:8443/abc',
      'https://youtube.com:443/abc', 'https://youtube.com\\@evil.com/abc', 'https://youtube.com./abc',
      'https://www.twitch.tv/someone', 'https://youtube.com/', 'youtube.com/abc', '', null,
    ]) {
      const res = await post(url);
      assert.equal(res.status, 400, `${url}: ${res.text}`);
    }
    assert.equal(await CheaterClip.count(), 6);
  });

  it('rejects bad names, statuses, lengths and clips without writing anything', async () => {
    for (const body of [
      {}, { name: 'NoTag' }, { name: 'two words#1234' }, { name: 'a#12345' }, { name: 'x'.repeat(33) + '#1234' },
      { name: 'Ok#1234', status: 'cheater' }, { name: 'Ok#1234', note: 'x'.repeat(501) },
      { name: 'Ok#1234', adminNote: 'x'.repeat(2001) }, { name: 'Ok#1234', clips: 'nope' },
      { name: 'Ok#1234', clips: [CLIP, { url: CLIP.url, title: 'x'.repeat(121) }] },
      { name: 'Ok#1234', clips: [{ url: CLIP.url, title: ' ' }] },
    ]) {
      const res = await admin.send('POST', '/admin/api/cheaters', body);
      assert.equal(res.status, 400, `${JSON.stringify(body).slice(0, 80)}: ${res.text}`);
      assert.ok(res.body.error);
    }
    assert.equal(await Cheater.count(), 0);
  });

  it('treats another letter case or surrounding spaces as the same player', async () => {
    const { id } = await add({ name: '  FooBar#1234  ' });
    const res = await admin.send('POST', '/admin/api/cheaters', { name: ' foobar#1234 ', status: 'banned' });
    assert.equal(res.status, 409);
    assert.equal(res.body.existingId, id);
    const [entry] = await publicList();
    assert.deepEqual([entry.name, entry.status], ['FooBar#1234', 'suspected']);
  });

  it('removes a name from the next public read and restores it on re-add', async () => {
    const { id } = await add({ name: 'Foo#1234', note: 'old note', adminNote: 'keep me', clips: [CLIP] });
    assert.equal((await publicList()).length, 1);

    assert.equal((await admin.send('DELETE', `/admin/api/cheaters/${id}`)).status, 200);
    assert.deepEqual(await publicList(), []);
    assert.equal((await visitor.send('GET', `/api/cheaters/${id}/timeline`)).status, 404);
    const { body } = await admin.send('GET', '/admin/api/cheaters');
    assert.ok(body.cheaters[0].removedAt);

    const restored = await add({ name: 'foo#1234', status: 'banned', clips: [{ url: 'https://youtu.be/abc', title: 'Second' }] });
    assert.deepEqual([restored.id, restored.status, restored.note, restored.adminNote, restored.removedAt], [id, 'banned', 'old note', 'keep me', null]);
    assert.deepEqual(restored.clips.map((c: any) => c.title), [CLIP.title, 'Second']);
    assert.equal((await publicList()).length, 1);

    await admin.send('DELETE', `/admin/api/cheaters/${id}`);
    const res = await admin.send('POST', `/admin/api/cheaters/${id}/restore`);
    assert.deepEqual([res.status, res.body.cheater.removedAt], [200, null]);
    assert.equal((await publicList()).length, 1);
    assert.equal(await CheaterBoardEvent.count(), 0);
  });

  it('refuses a rename onto a listed or removed name and changes nothing', async () => {
    const first = await add({ name: 'Foo#1234' });
    const gone = await add({ name: 'Gone#1234' });
    const second = await add({ name: 'Other#0001', note: 'before' });
    await admin.send('DELETE', `/admin/api/cheaters/${gone.id}`);

    for (const [name, existingId] of [['FOO#1234', first.id], ['gone#1234', gone.id]]) {
      const res = await admin.send('PATCH', `/admin/api/cheaters/${second.id}`, { name, note: 'after', status: 'banned' });
      assert.equal(res.status, 409);
      assert.equal(res.body.existingId, existingId);
    }
    const row = (await Cheater.findByPk(second.id))!;
    assert.deepEqual([row.player_name, row.public_note, row.status], ['Other#0001', 'before', 'suspected']);
  });

  it('starts board tracking again on a rename but keeps clips and notes', async () => {
    const { id } = await add({ name: 'Foo#1234', note: 'note', clips: [CLIP] });
    await CheaterBoardEvent.create({ cheater_id: id, type: 'appeared', season: SEASON, rank: 1, at: new Date() });

    const recased = await admin.send('PATCH', `/admin/api/cheaters/${id}`, { name: 'FOO#1234' });
    assert.equal(recased.status, 200);
    assert.equal(await CheaterBoardEvent.count(), 1);

    const res = await admin.send('PATCH', `/admin/api/cheaters/${id}`, { name: 'Missing#9999' });
    assert.equal(res.status, 200);
    const { cheater } = res.body;
    assert.deepEqual([cheater.name, cheater.note, cheater.clips.length, cheater.lastSeenAt], ['Missing#9999', 'note', 1, null]);
    assert.deepEqual(cheater.board, { state: 'off', rank: null, league: null, rankScore: null, leftAt: null });
    assert.equal(await CheaterBoardEvent.count(), 0);
  });

  it('publishes an admin-added Steam link and removes it when cleared', async () => {
    const { id, steamUrl } = await add({ name: 'Foo#1234', steamUrl: ` ${STEAM_URL}/games?tab=all ` });
    assert.equal(steamUrl, STEAM_URL); // only the ID is kept
    assert.equal((await publicList())[0].steamUrl, STEAM_URL);

    await admin.send('PATCH', `/admin/api/cheaters/${id}`, { note: 'unrelated edit' });
    assert.equal((await publicList())[0].steamUrl, STEAM_URL);

    assert.equal((await admin.send('PATCH', `/admin/api/cheaters/${id}`, { steamUrl: '' })).status, 200);
    assert.equal((await publicList())[0].steamUrl, null);
  });

  it('accepts only permanent Steam profile links', async () => {
    const { id } = await add({ name: 'Foo#1234', steamUrl: STEAM_URL });
    for (const steamUrl of [
      'https://steamcommunity.com/id/someone', 'https://steamcommunity.com/profiles/123',
      `${STEAM_URL}9`, 'https://steamcommunity.com/groups/76561198000000001',
      STEAM_URL.replace('https', 'http'), STEAM_URL.replace('.com', '.com.evil.example'),
      STEAM_URL.replace('steamcommunity.com', 'steamcommunity.com@evil.example'),
      `https://evil.example/?u=${STEAM_URL}`, 'javascript:alert(1)', 'lamp', 42, {},
    ]) {
      const res = await admin.send('PATCH', `/admin/api/cheaters/${id}`, { steamUrl });
      assert.equal(res.status, 400, `${JSON.stringify(steamUrl)}: ${res.text}`);
    }
    assert.equal((await publicList())[0].steamUrl, STEAM_URL);
  });

  it('drops the Steam link on a rename to another player unless a new one is sent', async () => {
    const { id } = await add({ name: 'Foo#1234', steamUrl: STEAM_URL });
    const rename = async (body: unknown) => (await admin.send('PATCH', `/admin/api/cheaters/${id}`, body)).body.cheater.steamUrl;
    assert.equal(await rename({ name: 'FOO#1234' }), STEAM_URL);
    assert.equal(await rename({ name: 'Missing#9999' }), null);
    assert.equal(await rename({ name: 'Third#0003', steamUrl: STEAM_URL }), STEAM_URL);
  });

  it('deletes only a clip that belongs to the entry', async () => {
    const one = await add({ name: 'Foo#1234', clips: [CLIP] });
    const two = await add({ name: 'Other#0001' });
    assert.equal((await admin.send('DELETE', `/admin/api/cheaters/${two.id}/clips/${one.clips[0].id}`)).status, 404);
    assert.equal((await admin.send('DELETE', `/admin/api/cheaters/${one.id}/clips/${one.clips[0].id}`)).status, 200);
    assert.equal(await CheaterClip.count(), 0);
    assert.equal((await admin.send('PATCH', '/admin/api/cheaters/999999', { note: 'x' })).status, 404);
  });

  it('counts a change in the last 30 minutes as playing', async () => {
    await recordLeaderboardHistory(SEASON, [player('Foo#1234', 412, 47000), player('Other#0001', 2, 47000)], minutesAgo(90));
    await recordLeaderboardHistory(SEASON, [player('Foo#1234', 412, 47100), player('Other#0001', 2, 47000)], minutesAgo(29));
    await recordLeaderboardHistory(SEASON, [player('Foo#1234', 412, 47100), player('Other#0001', 2, 47100)], minutesAgo(31));
    await add({ name: 'Foo#1234' });
    await add({ name: 'Other#0001' });

    const activity = Object.fromEntries((await publicList()).map(c => [c.name, c.activity]));
    assert.equal(activity['Foo#1234'].playing, true);
    assert.equal(activity['Other#0001'].playing, false);
    assert.ok(activity['Other#0001'].lastActiveAt);
  });

  it('gives a newest-first timeline of at most 50 games and board events', async () => {
    const { id } = await add({ name: 'Foo#1234' });
    for (let i = 0; i < 56; i++) {
      await recordLeaderboardHistory(SEASON, [player('Foo#1234', 412, 40000 + i * 10)], minutesAgo(600 - i * 10));
    }
    await CheaterBoardEvent.create({ cheater_id: id, type: 'left', season: SEASON, rank: 412, at: minutesAgo(5) });
    await CheaterBoardEvent.create({ cheater_id: id, type: 'appeared', season: SEASON - 1, rank: 1, at: minutesAgo(1) });

    const res = await visitor.send('GET', `/api/cheaters/${id}/timeline`);
    const items = res.body.items;
    assert.equal(items.length, 50);
    assert.deepEqual([items[0].type, items[0].rank], ['left', 412]);
    assert.deepEqual([items[1].type, items[1].rankScore, items[1].delta], ['played', 40550, 10]);
    const times = items.map((i: any) => i.at);
    assert.deepEqual(times, [...times].sort().reverse());
    assert.equal((await visitor.send('GET', '/api/cheaters/999999/timeline')).status, 404);
  });
});
