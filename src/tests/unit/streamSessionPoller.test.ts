import { strict as assert } from 'assert';
import {
  Channel,
  PredictionAutomationRun,
  StreamSession,
  dbReady,
} from '../../db';
import * as twitchUtils from '../../util/twitchUtils';
import * as recordCommand from '../../commands/record';
import * as discordHandler from '../../handlers/discordHandler';
import { rankedPredictionAutomationService } from '../../services/rankedPredictionAutomation.service';
import { runPollCycle } from '../../jobs/streamSessionPoller';
import { updatePeakRanks } from '../../jobs/peakUpdater';
import { updateRankProgress } from '../../services/rankGoal.service';
import { handleStreamOnline } from '../../util/twitchEventSubWs';

describe('stream session poller', () => {
  const username = 'tagless_session_test';
  const originalChannelFindAll = Channel.findAll;
  const originalRunFindAll = PredictionAutomationRun.findAll;
  const originalGetLiveStreams = twitchUtils.getLiveStreamsForUsers;
  const originalRefreshToken = twitchUtils.refreshToken;
  const originalGetLeaderboard = recordCommand.getLatestLeaderboardData;
  const originalSendDiscordAlert = discordHandler.sendDiscordAlert;
  const originalEvaluateStream = rankedPredictionAutomationService.evaluateStream;
  const originalAppToken = process.env.TWITCH_APP_ACCESS_TOKEN;

  before(async () => {
    await dbReady;
  });

  beforeEach(async () => {
    await StreamSession.destroy({ where: { channel: username } });
    await Channel.destroy({ where: { username } });
    const channel = await Channel.create({
      username,
      player_id: 'keylo',
      is_live: false,
    });

    (Channel.findAll as any) = async (options: any) => {
      if (options?.attributes?.length === 1 && options.attributes[0] === 'username') {
        await channel.reload();
        return options.where?.banned === false && channel.banned ? [] : [channel];
      }
      return (originalChannelFindAll as any).call(Channel, options);
    };
    (PredictionAutomationRun.findAll as any) = async () => [];
    (twitchUtils.getLiveStreamsForUsers as any) = async (usernames: string[]) => usernames.map((username) => ({
      id: 'stream-1',
      username,
      gameId: 'game-1',
      gameName: 'THE FINALS',
      startedAt: '2026-07-28T22:38:00Z',
    }));
    (twitchUtils.refreshToken as any) = async () => 'test-app-token';
    (recordCommand.getLatestLeaderboardData as any) = async () => [
      { name: 'Keylo#7159', rank: 602, rankScore: 44123 },
      { name: 'KeylosKuckKhair#5119', rank: 2836, rankScore: 37817 },
    ];
    (discordHandler.sendDiscordAlert as any) = async () => undefined;
    (rankedPredictionAutomationService.evaluateStream as any) = async () => undefined;
    process.env.TWITCH_APP_ACCESS_TOKEN = 'test-app-token';
  });

  afterEach(async () => {
    (Channel.findAll as any) = originalChannelFindAll;
    (PredictionAutomationRun.findAll as any) = originalRunFindAll;
    (twitchUtils.getLiveStreamsForUsers as any) = originalGetLiveStreams;
    (twitchUtils.refreshToken as any) = originalRefreshToken;
    (recordCommand.getLatestLeaderboardData as any) = originalGetLeaderboard;
    (discordHandler.sendDiscordAlert as any) = originalSendDiscordAlert;
    (rankedPredictionAutomationService.evaluateStream as any) = originalEvaluateStream;
    if (originalAppToken === undefined) delete process.env.TWITCH_APP_ACCESS_TOKEN;
    else process.env.TWITCH_APP_ACCESS_TOKEN = originalAppToken;
    await StreamSession.destroy({ where: { channel: username } });
    await Channel.destroy({ where: { username } });
  });

  it('creates a session for a tagless linked player id', async () => {
    await runPollCycle();

    const session = await StreamSession.findOne({ where: { channel: username } }) as any;
    assert.equal(session?.start_score, 44123);
  });

  it('marks a channel live once and writes nothing while it stays live', async () => {
    const read = () => Channel.findOne({ where: { username } }) as Promise<any>;
    await runPollCycle();
    await runPollCycle();
    const first = await read();
    assert.equal(first.is_live, true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await runPollCycle();
    assert.deepEqual((await read()).updatedAt, first.updatedAt);

    (twitchUtils.getLiveStreamsForUsers as any) = async () => [];
    await runPollCycle();
    const offline = await read();
    assert.equal(offline.is_live, false);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await runPollCycle();
    assert.deepEqual((await read()).updatedAt, offline.updatedAt);
  });

  it('ignores a banned channel that is live', async () => {
    let alerts = 0;
    let evaluations = 0;
    (discordHandler.sendDiscordAlert as any) = async () => { alerts++; };
    (rankedPredictionAutomationService.evaluateStream as any) = async () => { evaluations++; };
    await Channel.update({ banned: true, is_live: true }, { where: { username } });

    await runPollCycle();

    assert.equal(await StreamSession.count({ where: { channel: username } }), 0);
    assert.equal(alerts, 0);
    assert.equal(evaluations, 0);
    const channel = await Channel.findOne({ where: { username } });
    assert.equal(channel?.is_live, false);
  });

  it('ends the running session of a channel that gets banned', async () => {
    await StreamSession.create({ channel: username, start_score: 1, started_at: new Date(Date.now() - 10 * 60 * 1000) });
    await Channel.update({ banned: true, session_start_rs: 1 }, { where: { username } });

    await runPollCycle();

    assert.equal(await StreamSession.count({ where: { channel: username } }), 0);
    const channel = await Channel.findOne({ where: { username } });
    assert.equal(channel?.session_start_rs, null);
  });

  it('does not start a session for a banned channel from the stream.online event', async () => {
    await Channel.update({ banned: true, twitch_user_id: 'banned-test-id' }, { where: { username } });

    await handleStreamOnline(username, 'banned-test-id');

    assert.equal(await StreamSession.count({ where: { channel: username } }), 0);
  });

  it('leaves banned channels out of peak and rank progress updates', async () => {
    const wheres: any[] = [];
    (Channel.findAll as any) = async (options: any) => {
      wheres.push(options?.where);
      return [];
    };

    await updatePeakRanks();
    await updateRankProgress([], 1);

    assert.deepEqual(wheres.map((where) => where?.banned), [false, false]);
  });
});
