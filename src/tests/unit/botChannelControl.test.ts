import { strict as assert } from 'assert';
import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { setBotInChannel } from '@/services/botChannelControl.service';

describe('setBotInChannel', () => {
  const originalPost = axios.post;
  const originalSecret = process.env.BOT_CONTROL_SECRET;
  const channel = { username: 'streamer', twitch_user_id: '42' };
  let calls: Array<{ url: string; body: any; headers: any }> = [];

  beforeEach(() => {
    calls = [];
    process.env.BOT_CONTROL_SECRET = 'test-secret';
    (axios as any).post = async (url: string, body: any, options: any) => {
      calls.push({ url, body, headers: options.headers });
      return { data: { success: true } };
    };
  });

  afterEach(() => {
    (axios as any).post = originalPost;
    if (originalSecret === undefined) delete process.env.BOT_CONTROL_SECRET;
    else process.env.BOT_CONTROL_SECRET = originalSecret;
  });

  it('asks the bot process to leave', async () => {
    assert.equal(await setBotInChannel(channel, false), true);
    assert.match(calls[0].url, /\/remove-channel$/);
    assert.deepEqual(calls[0].body, channel);
    assert.equal(calls[0].headers['x-bot-control-secret'], 'test-secret');
  });

  it('asks the bot process to join', async () => {
    assert.equal(await setBotInChannel(channel, true), true);
    assert.match(calls[0].url, /\/add-channel$/);
  });

  it('reports false when the bot process cannot be reached', async () => {
    (axios as any).post = async () => { throw new Error('ECONNREFUSED'); };
    assert.equal(await setBotInChannel(channel, false), false);
  });

  it('keeps the bot manager out of the web admin routes', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src/routes/admin/api.routes.ts'), 'utf8');
    assert.doesNotMatch(source, /botManager|twitchEventSubWs/);
  });
});
