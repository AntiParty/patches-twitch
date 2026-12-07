import { strict as assert } from 'assert';
import { chatBlockReason } from '@/chat/chatBlockReason';

describe('chatBlockReason', () => {
  const ok = { bot_enabled: true, auth_revoked: false, banned: false };

  it('lets an enabled channel run', () => assert.equal(chatBlockReason(ok), null));
  it('blocks a banned channel even when its bot is enabled', () =>
    assert.equal(chatBlockReason({ ...ok, banned: true }), 'banned'));
  it('blocks a disabled channel', () => assert.equal(chatBlockReason({ ...ok, bot_enabled: false }), 'disabled'));
  it('blocks a channel whose auth was revoked', () =>
    assert.equal(chatBlockReason({ ...ok, auth_revoked: true }), 'auth_revoked'));
});
