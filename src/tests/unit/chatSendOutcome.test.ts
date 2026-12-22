import { strict as assert } from 'assert';
import axios from 'axios';
import { TWITCH_HTTP_TIMEOUT_MS } from '@/util/httpTimeouts';

// ircBot's chat dispatcher imports the whole web server, which sending doesn't need.
const dispatcherPath = require.resolve('@/chat/dispatchChatMessage');
const realDispatcher = require.cache[dispatcherPath];
require.cache[dispatcherPath] = { id: dispatcherPath, filename: dispatcherPath, loaded: true, exports: {} } as any;
const { sendChatMessage } = require('@/util/ircBot') as typeof import('@/util/ircBot');
if (realDispatcher) require.cache[dispatcherPath] = realDispatcher;
else delete require.cache[dispatcherPath];
const twitchUtils = require('@/util/twitchUtils');

describe('sendChatMessage outcome', () => {
  const originalPost = axios.post;
  const originalRefresh = twitchUtils.refreshToken;
  // Each send uses its own broadcaster so the rate limiter never makes a test wait.
  let broadcaster = 0;
  let configs: any[] = [];

  afterEach(() => {
    axios.post = originalPost;
    twitchUtils.refreshToken = originalRefresh;
    configs = [];
  });

  type Reply = { data: any } | { status: number } | { code: string };

  function answer(...replies: Reply[]) {
    axios.post = (async (_url: string, _body: unknown, config: any) => {
      configs.push(config);
      const reply = replies.shift()!;
      if ('data' in reply) return { data: reply.data };
      if ('status' in reply) throw Object.assign(new Error('http'), { response: { status: reply.status, headers: {} } });
      throw Object.assign(new Error(reply.code), { code: reply.code });
    }) as typeof axios.post;
  }

  const send = (replyTo?: string) => {
    broadcaster += 1;
    return sendChatMessage(`outcome-test-${broadcaster}`, 'hello', replyTo, true, {
      botUserId: 'bot',
      accessToken: 'token',
      clientId: 'client',
    });
  };

  const sent = { data: { data: [{ is_sent: true }] } };
  const dropped = (code: string) => ({ data: { data: [{ is_sent: false, drop_reason: { code } }] } });

  it('is sent only when Twitch says so, and the request has a timeout', async () => {
    answer(sent);
    assert.deepEqual(await send(), { status: 'sent' });
    assert.equal(configs[0].timeout, TWITCH_HTTP_TIMEOUT_MS);
  });

  const cases: [string, Reply, { status: string; code?: string }][] = [
    ['a dropped message', dropped('msg_duplicate'), { status: 'rejected', code: 'msg_duplicate' }],
    ['a 400', { status: 400 }, { status: 'rejected', code: 'http_400' }],
    ['a refused connection', { code: 'ECONNREFUSED' }, { status: 'rejected', code: 'unreachable' }],
    ['a failed lookup', { code: 'ENOTFOUND' }, { status: 'rejected', code: 'unreachable' }],
    ['a temporary lookup failure', { code: 'EAI_AGAIN' }, { status: 'rejected', code: 'unreachable' }],
    ['a timeout', { code: 'ECONNABORTED' }, { status: 'unknown', code: 'ECONNABORTED' }],
    ['a reset connection', { code: 'ECONNRESET' }, { status: 'unknown', code: 'ECONNRESET' }],
    ['a 503', { status: 503 }, { status: 'unknown', code: 'http_503' }],
    ['a response without a result', { data: {} }, { status: 'unknown' }],
  ];
  for (const [name, reply, expected] of cases) {
    it(`reports ${name} as ${expected.status}`, async () => {
      answer(reply);
      assert.deepEqual(await send(), expected);
      assert.equal(configs.length, 1, 'never retried');
    });
  }

  it('uses the outcome of the retry without the reply', async () => {
    answer(dropped('other'), sent);
    assert.deepEqual(await send('parent'), { status: 'sent' });
    answer(dropped('other'), { code: 'ECONNABORTED' });
    assert.deepEqual(await send('parent'), { status: 'unknown', code: 'ECONNABORTED' });
  });

  it('uses the outcome of the retry after a token refresh', async () => {
    twitchUtils.refreshToken = async () => 'fresh';
    answer({ status: 401 }, sent);
    assert.deepEqual(await send(), { status: 'sent' });
    answer({ status: 401 }, { code: 'ECONNABORTED' });
    assert.deepEqual(await send(), { status: 'unknown', code: 'ECONNABORTED' });
  });

  it('is rejected when the token cannot be refreshed', async () => {
    twitchUtils.refreshToken = async () => { throw new Error('no network'); };
    answer({ status: 401 });
    assert.deepEqual(await send(), { status: 'rejected', code: 'http_401' });
  });

  it('is rejected without a request when credentials are missing', async () => {
    answer();
    const result = await sendChatMessage('', 'hello', undefined, true, {
      botUserId: 'bot',
      accessToken: 'token',
      clientId: 'client',
    });
    assert.deepEqual(result, { status: 'rejected', code: 'missing_credentials' });
    assert.equal(configs.length, 0);
  });
});
