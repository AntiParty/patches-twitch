import { strict as assert } from 'assert';
import express from 'express';
import session from 'express-session';
import fs from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import { createBatchWriter } from '@/util/batchWriter';
import { createJsonFileCache } from '@/util/jsonFileCache';
import { memoizeAsync } from '@/util/memoizeAsync';
import { throttleSessionTouch } from '@/util/throttledTouch';
import { RecentChatMessages } from '@/util/chatReplyTargets';
import { isIrcErrorNotice, isIrcPong } from '@/util/ircLoginResult';
import { lazyCsrfProtection } from '@/middleware/csrf.middleware';
import { getBlockedWords } from '@/util/messageFilter';

describe('createJsonFileCache', () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'json-cache-'));
    file = path.join(dir, 'a.json');
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('parses once per rewrite, also for concurrent callers', async () => {
    let parses = 0;
    const load = createJsonFileCache((data) => { parses++; return data.n; }, 2);
    await fs.writeFile(file, '{"n":1}');
    await Promise.all([load(file), load(file), load(file)]);
    assert.equal((await load(file)).value, 1);
    assert.equal(parses, 1);

    await fs.writeFile(`${file}.tmp`, '{"n":2}');
    await fs.rename(`${file}.tmp`, file);
    assert.equal((await load(file)).value, 2);
    assert.equal(parses, 2);
  });

  it('does not keep a failure or a deleted file', async () => {
    const load = createJsonFileCache((data) => data.n, 2);
    await assert.rejects(load(file));
    await fs.writeFile(file, '{ broken');
    await assert.rejects(load(file));
    await fs.writeFile(file, '{"n":3}');
    assert.equal((await load(file)).value, 3);
    await fs.rm(file);
    await assert.rejects(load(file));
  });
});

describe('createBatchWriter', () => {
  it('groups rows, flushes at the limit and on shutdown', async () => {
    const writes: number[][] = [];
    let onStop: (() => void | Promise<void>) | undefined;
    const writer = createBatchWriter<number>({
      name: 'test', maxBatch: 3, flushMs: 60_000,
      write: async (rows) => { writes.push(rows); },
      registerShutdown: (_name, fn) => { onStop = fn; },
    });
    [1, 2, 3, 4].forEach(writer.add);
    await onStop!();
    assert.deepEqual(writes, [[1, 2, 3], [4]]);
  });

  it('keeps writing after a failed batch', async () => {
    const writes: number[][] = [];
    const writer = createBatchWriter<number>({
      name: 'test', flushMs: 60_000, registerShutdown: () => undefined,
      write: async (rows) => { if (rows[0] === 1) throw new Error('locked'); writes.push(rows); },
    });
    writer.add(1);
    await writer.flush();
    writer.add(2);
    await writer.flush();
    assert.deepEqual(writes, [[2]]);
  });

  it('loses only the bad row of a batch, and does not retry rows on a locked database', async () => {
    const attempts: number[][] = [];
    let locked = false;
    const writer = createBatchWriter<number>({
      name: 'test', flushMs: 60_000, registerShutdown: () => undefined,
      write: async (rows) => {
        attempts.push(rows);
        if (locked) throw Object.assign(new Error('busy'), { name: 'SequelizeTimeoutError' });
        if (rows.includes(2)) throw new Error('constraint');
      },
    });
    [1, 2, 3].forEach((n) => writer.add(n));
    await writer.flush();
    assert.deepEqual(attempts, [[1, 2, 3], [1], [2], [3]]);

    attempts.length = 0;
    locked = true;
    [4, 5].forEach((n) => writer.add(n));
    await writer.flush();
    assert.deepEqual(attempts, [[4, 5]]);
  });
});

describe('memoizeAsync', () => {
  it('shares a load until it expires and retries after a failure', async () => {
    let at = 0;
    let calls = 0;
    const get = memoizeAsync(async () => { calls++; if (calls === 3) throw new Error('x'); return calls; }, 100, () => at);
    assert.deepEqual(await Promise.all([get(), get()]), [1, 1]);
    at = 99;
    assert.equal(await get(), 1);
    at = 100;
    assert.equal(await get(), 2);
    at = 200;
    await assert.rejects(get());
    assert.equal(await get(), 4);
  });
});

describe('throttleSessionTouch', () => {
  it('touches each session once per interval and always calls back', () => {
    let at = 0;
    const touched: string[] = [];
    const store = { touch: (sid: string, _session: unknown, done?: () => void) => { touched.push(sid); done?.(); } };
    throttleSessionTouch(store, 100, () => at);
    let callbacks = 0;
    const touch = (sid: string) => store.touch(sid, {}, () => { callbacks++; });
    touch('a'); touch('a'); touch('b');
    at = 100;
    touch('a');
    assert.deepEqual(touched, ['a', 'b', 'a']);
    assert.equal(callbacks, 4);
  });
});

describe('RecentChatMessages expiry', () => {
  it('drops expired messages and keeps one refreshed later', () => {
    const messages = new RecentChatMessages(100);
    messages.remember('c', 'old', 'm1', 0);
    messages.remember('c', 'busy', 'm2', 1);
    messages.remember('c', 'busy', 'm3', 90);
    assert.equal(messages.replyTarget('c', '!rank @old', 120), undefined);
    assert.equal(messages.replyTarget('c', '!rank @busy', 120), 'm3');
  });
});

describe('IRC server lines', () => {
  it('recognises a PONG but not a chat message containing the word', () => {
    assert.equal(isIrcPong(':tmi.twitch.tv PONG tmi.twitch.tv :tmi.twitch.tv'), true);
    assert.equal(isIrcPong('@id=1 :a!a@a.tmi.twitch.tv PRIVMSG #c :!rank pingpong#1234'), false);
  });

  it('recognises an error notice but not a chat message quoting one', () => {
    assert.equal(isIrcErrorNotice('@msg-id=msg_banned :tmi.twitch.tv NOTICE #c :You are permanently banned from talking in c.'), true);
    assert.equal(isIrcErrorNotice(':a!a@a.tmi.twitch.tv PRIVMSG #c :NOTICE you are banned'), false);
  });
});

describe('messageFilter loading', () => {
  it('does not grow BLOCKED_REGEX on repeated use', async () => {
    const original = process.cwd();
    const saved = process.env.BLOCKED_REGEX;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'filter-'));
    await fs.mkdir(path.join(dir, 'config'));
    await fs.writeFile(path.join(dir, 'config', 'blocked.json'), '{"regex":"badlink"}');
    // A private copy of the module, so lists loaded by other tests are not involved.
    const file = require.resolve('@/util/messageFilter');
    const cached = require.cache[file];
    delete require.cache[file];
    try {
      process.chdir(dir);
      delete process.env.BLOCKED_REGEX;
      const fresh = require('@/util/messageFilter') as { getBlockedWords: typeof getBlockedWords };
      const first = fresh.getBlockedWords().regex;
      for (let i = 0; i < 5; i++) fresh.getBlockedWords();
      assert.equal(first, 'badlink');
      assert.equal(fresh.getBlockedWords().regex, first);
    } finally {
      process.chdir(original);
      require.cache[file] = cached;
      if (saved === undefined) delete process.env.BLOCKED_REGEX;
      else process.env.BLOCKED_REGEX = saved;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('lazyCsrfProtection', () => {
  let server: http.Server;
  let base: string;
  let store: session.MemoryStore;

  before((done) => {
    store = new session.MemoryStore();
    const app = express();
    app.use(session({ secret: 'test', resave: false, saveUninitialized: false, store }));
    app.use(lazyCsrfProtection);
    app.get('/data', (_req, res) => { res.json({ ok: true }); });
    app.get('/token', (req, res) => { res.json({ token: req.csrfToken(), again: req.csrfToken() }); });
    app.post('/write', (_req, res) => { res.json({ ok: true }); });
    app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.status ?? 500).json({ code: err.code });
    });
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
  after((done) => { server.close(() => done()); });

  it('creates no session for a request that needs no token', async () => {
    const res = await fetch(`${base}/data`);
    assert.equal(res.headers.get('set-cookie'), null);
    assert.equal(Object.keys((store as any).sessions).length, 0);
  });

  it('accepts an issued token and rejects a missing or foreign one', async () => {
    const issued = await fetch(`${base}/token`);
    const cookie = issued.headers.get('set-cookie')!.split(';')[0];
    const { token, again } = await issued.json() as { token: string; again: string };
    assert.equal(again, token);
    const post = (headers: Record<string, string>) => fetch(`${base}/write`, { method: 'POST', headers }).then((r) => r.status);
    assert.equal(await post({ cookie, 'x-csrf-token': token }), 200);
    assert.equal(await post({ cookie }), 403);
    assert.equal(await post({ 'x-csrf-token': token }), 403);
  });
});
