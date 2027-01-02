import { strict as assert } from 'assert';
import fs from 'fs/promises';
import path from 'path';
import { execute as recordExecute } from '../../commands/record';
import { Channel, CustomResponse, StreamSession, dbReady, setCustomResponse } from '../../db';
import { finalsId, FinalsIdSession } from '../../services/finalsId.service';
import * as twitchUtils from '../../util/twitchUtils';

const cacheDir = path.join(process.cwd(), 'cache');
const regularFile = path.join(cacheDir, 'regular_s9999.json');
const STARTED_AT = '2027-01-02T10:00:00Z';

describe('!record with Finals.ID', () => {
  const originals = {
    getSession: finalsId.getSession,
    getCurrentRS: finalsId.getCurrentRS,
    live: twitchUtils.getLiveStreamsForUsers,
  };
  let channel: string;
  let run = 0;
  let result: FinalsIdSession | null;
  let currentRS: number | null;
  let sessionCalls: [string, Date][];
  let liveCalls: string[][];
  let twitchDown: boolean;

  before(async () => {
    await dbReady;
    await fs.mkdir(cacheDir, { recursive: true });
  });

  async function record() {
    const messages: string[] = [];
    const tags = { id: 'msg-1', 'display-name': 'Viewer' };
    const ctx = {
      say: async (message: string) => { messages.push(message); },
      raw: () => undefined,
      user: 'viewer',
      channel: `#${channel}`,
      message: '!record',
      tags,
    };
    await recordExecute(ctx, `#${channel}`, '!record', tags, []);
    assert.equal(messages.length, 1);
    return messages[0];
  }

  const clean = () =>
    Promise.all([
      Channel.destroy({ where: { username: channel } }),
      CustomResponse.destroy({ where: { channel } }),
      StreamSession.destroy({ where: { channel } }),
    ]);

  const startSession = () =>
    StreamSession.create({
      channel,
      start_score: 49000,
      start_wt_rank: null,
      started_at: new Date(STARTED_AT),
    });

  async function goLiveOffBoard() {
    await Channel.update(
      { is_live: true, player_id: 'Unranked#0001' },
      { where: { username: channel } },
    );
  }

  const offBoardMessage =
    '@Viewer, the stream is live, but the linked THE FINALS account is not currently found on the ranked leaderboard.';

  beforeEach(async () => {
    channel = `record_finals_id_test_${++run}`; // stream starts are cached per channel
    result = { startRS: 51600, currentRS: 52840 };
    currentRS = 52840;
    sessionCalls = [];
    liveCalls = [];
    twitchDown = false;
    finalsId.getSession = async (player, startedAt) => {
      sessionCalls.push([player, startedAt]);
      return result;
    };
    finalsId.getCurrentRS = async () => currentRS;
    (twitchUtils as any).getLiveStreamsForUsers = async (users: string[]) => {
      liveCalls.push(users);
      if (twitchDown) throw new Error('Twitch is down');
      return [{ id: '1', username: users[0], gameId: '', gameName: '', startedAt: STARTED_AT }];
    };

    await clean();
    await fs.writeFile(
      regularFile,
      JSON.stringify([{ rank: 42, name: 'Player#1234', league: 'Diamond 1', rankScore: 50123 }]),
      'utf8',
    );
    await Channel.create({ username: channel, player_id: 'Player#1234' });
  });

  afterEach(async () => {
    finalsId.getSession = originals.getSession;
    finalsId.getCurrentRS = originals.getCurrentRS;
    (twitchUtils as any).getLiveStreamsForUsers = originals.live;
    await clean();
    await fs.rm(regularFile, { force: true });
  });

  it('replies from Finals.ID for the session start time', async () => {
    await startSession();

    assert.equal(await record(), '@Viewer, session RS: +1,240 (52,840 RS) · via finals.id');
    assert.deepEqual(sessionCalls, [['Player#1234', new Date(STARTED_AT)]]);
  });

  it('shows a negative change', async () => {
    await startSession();
    result = { startRS: 52840, currentRS: 51600 };

    assert.equal(await record(), '@Viewer, session RS: -1,240 (51,600 RS) · via finals.id');
  });

  it('shows no change, including at 0 RS', async () => {
    await startSession();
    result = { startRS: 0, currentRS: 0 };

    assert.equal(await record(), '@Viewer, session RS: +/-0 (0 RS) · via finals.id');
  });

  it('falls back to Embark without a credit', async () => {
    await startSession();
    result = null;

    const reply = await record();

    assert.match(reply, /^@Viewer, session RS: \+1,123 \(50,123 RS\)/);
    assert.doesNotMatch(reply, /finals\.id/);
  });

  it('credits Finals.ID on a custom reply', async () => {
    await startSession();
    await setCustomResponse(channel, 'record', '{username} {gain} {sessionRS} {startRS} {currentRS} {score}');

    assert.equal(await record(), 'Viewer +1,240 +1,240 51,600 52,840 52,840 · via finals.id');
  });

  it('keeps the credit when a custom reply is close to the chat limit', async () => {
    await startSession();
    await setCustomResponse(channel, 'record', 'x'.repeat(495));

    const reply = await record();
    assert.equal(reply.length, 500);
    assert.ok(reply.endsWith('x · via finals.id'));
  });

  it('does not credit Finals.ID on an Embark custom reply', async () => {
    await startSession();
    await setCustomResponse(channel, 'record', 'Gain {gain}');
    result = null;

    assert.equal(await record(), 'Gain +1,123');
  });

  it('replies for a live streamer who is off the leaderboard without storing anything', async () => {
    await goLiveOffBoard();

    assert.equal(await record(), '@Viewer, session RS: +1,240 (52,840 RS) · via finals.id');
    await record();

    assert.deepEqual(sessionCalls[0], ['Unranked#0001', new Date(STARTED_AT)]);
    assert.deepEqual(liveCalls, [[channel]]);
    assert.equal(await StreamSession.findOne({ where: { channel } }), null);
    const stored = (await Channel.findOne({ where: { username: channel } })) as any;
    assert.equal(stored.session_start_rs ?? null, null);
  });

  it('also covers a listed player without a ranked score', async () => {
    await goLiveOffBoard();
    await fs.writeFile(regularFile, JSON.stringify([{ rank: 42, name: 'Unranked#0001' }]), 'utf8');

    assert.match(await record(), /via finals\.id$/);
  });

  it('keeps the off-leaderboard message and skips Twitch for non-users', async () => {
    await goLiveOffBoard();
    currentRS = null;

    assert.equal(await record(), offBoardMessage);
    assert.equal(liveCalls.length, 0);
  });

  it('keeps the off-leaderboard message when Finals.ID has no starting RS', async () => {
    await goLiveOffBoard();
    result = null;

    assert.equal(await record(), offBoardMessage);
  });

  it('keeps the off-leaderboard message when Twitch fails', async () => {
    await goLiveOffBoard();
    twitchDown = true;

    assert.equal(await record(), offBoardMessage);
  });
});
