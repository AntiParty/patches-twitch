import { strict as assert } from 'assert';
import { buildSetupChecklist } from '@/services/setupChecklist.service';

const ready = { playerId: 'Lamp#5944', botEnabled: true, authRevoked: false, chatReadinessCode: null, successfulCommands: 3 };
const done = (input: Parameters<typeof buildSetupChecklist>[0]) =>
  Object.fromEntries(buildSetupChecklist(input).steps.map((s) => [s.id, s.done]));

describe('buildSetupChecklist', () => {
  it('is complete when linked, live and a command has been answered', () => {
    assert.equal(buildSetupChecklist(ready).complete, true);
  });

  it('does not report the bot ready until it is enabled', () => {
    const result = done({ ...ready, botEnabled: false });
    assert.equal(result.bot, false);
    assert.equal(buildSetupChecklist({ ...ready, botEnabled: false }).complete, false);
  });

  it('does not report the bot ready while Twitch is blocking its messages', () => {
    assert.equal(done({ ...ready, chatReadinessCode: 'followers_only' }).bot, false);
  });

  it('flags revoked auth on the Twitch and bot steps', () => {
    const result = done({ ...ready, authRevoked: true });
    assert.equal(result.twitch, false);
    assert.equal(result.bot, false);
  });

  it('needs a linked Embark id and a successful command', () => {
    const result = done({ ...ready, playerId: null, successfulCommands: 0 });
    assert.equal(result.embark, false);
    assert.equal(result.command, false);
  });
});
