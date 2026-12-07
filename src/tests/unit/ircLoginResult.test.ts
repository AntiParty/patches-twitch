import { strict as assert } from 'assert';
import { getIrcLoginResult } from '@/util/ircLoginResult';

const chat = (text: string) =>
  `@badge-info=;display-name=Viewer;id=abc;room-id=1 :viewer!viewer@viewer.tmi.twitch.tv PRIVMSG #streamer :${text}`;

describe('getIrcLoginResult', () => {
  it('recognises the server welcome', () => {
    assert.equal(getIrcLoginResult(':tmi.twitch.tv 001 finalsrs :Welcome, GLHF!'), 'accepted');
  });

  for (const text of ['Login authentication failed', 'Login unsuccessful']) {
    it(`recognises the server notice "${text}"`, () => {
      assert.equal(getIrcLoginResult(`:tmi.twitch.tv NOTICE * :${text}`), 'rejected');
      assert.equal(getIrcLoginResult(`@msg-id=x :tmi.twitch.tv NOTICE * :${text}`), 'rejected');
    });
  }

  for (const text of [
    'Login authentication failed',
    'Login unsuccessful',
    'Welcome, GLHF!',
    'agent 001 reporting',
    ':tmi.twitch.tv NOTICE * :Login authentication failed',
    ':tmi.twitch.tv 001 finalsrs :Welcome, GLHF!',
  ]) {
    it(`ignores a viewer typing "${text}"`, () => {
      assert.equal(getIrcLoginResult(chat(text)), null);
      assert.equal(getIrcLoginResult(chat(text).replace(/^@\S+ /, '')), null);
    });
  }

  it('ignores other server lines', () => {
    assert.equal(getIrcLoginResult(':tmi.twitch.tv NOTICE #streamer :This room is in slow mode.'), null);
    assert.equal(getIrcLoginResult(':tmi.twitch.tv 002 finalsrs :Your host is tmi.twitch.tv'), null);
    assert.equal(getIrcLoginResult('PING :tmi.twitch.tv'), null);
  });
});
