import { strict as assert } from 'assert';
import { Channel } from '@/db';
import { refreshAccessToken } from '@/util/twitchUtils';

// Re-login happens in the web process, so the bot only learns of it from the DB row.
describe('refreshAccessToken after a revoked user logs in again', () => {
  const model = Channel as any;
  const original = { findOne: model.findOne, update: model.update, fetch: globalThis.fetch };
  const env = { id: process.env.TWITCH_CLIENT_ID, secret: process.env.TWITCH_CLIENT_SECRET };
  let row: any;
  let username = '';
  let requests = 0;
  let n = 0;

  const twitch = (status: number, body: any) => {
    (globalThis as any).fetch = async () => {
      requests += 1;
      return new Response(JSON.stringify(body), { status });
    };
  };
  const revokedReply = () => twitch(400, { message: 'Invalid refresh token' });
  const goodReply = () => twitch(200, { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 });

  beforeEach(() => {
    process.env.TWITCH_CLIENT_ID = 'id';
    process.env.TWITCH_CLIENT_SECRET = 'secret';
    requests = 0;
    username = `relogin-test-${n++}`;
    row = { username, auth_revoked: false, refresh_token: 'plain-refresh-token-longer-than-20', save: async () => {} };
    model.findOne = async () => row;
    model.update = async (values: any) => Object.assign(row, values);
  });

  afterEach(() => {
    model.findOne = original.findOne;
    model.update = original.update;
    globalThis.fetch = original.fetch;
    for (const [key, value] of [['TWITCH_CLIENT_ID', env.id], ['TWITCH_CLIENT_SECRET', env.secret]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('stops calling Twitch while the row says revoked', async () => {
    revokedReply();
    assert.equal(await refreshAccessToken(row), null);
    assert.equal(row.auth_revoked, true);
    goodReply();
    assert.equal(await refreshAccessToken(row), null);
    assert.equal(requests, 1);
  });

  it('asks Twitch again once the row is cleared by a login', async () => {
    revokedReply();
    await refreshAccessToken(row);
    row.auth_revoked = false;
    // Saving a good reply needs an encryption key, which CI doesn't have; reaching Twitch is the point.
    await refreshAccessToken(row);
    assert.equal(requests, 2);
  });

  it('stays blocked when the row cannot be read', async () => {
    revokedReply();
    await refreshAccessToken(row);
    model.findOne = async () => { throw new Error('db down'); };
    goodReply();
    assert.equal(await refreshAccessToken(row), null);
    assert.equal(requests, 1);
  });
});
