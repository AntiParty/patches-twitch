import { strict as assert } from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Cheater, CheaterBoardEvent, dbReady } from '@/db';
import {
  applyBoardState,
  checkCheaterNow,
  loadCachedBoard,
  trackCheaterPresence,
  type Board,
} from '@/services/cheaterTracking.service';
import type { LeaderboardPlayer } from '@/services/embarkLeaderboard.service';

function player(name: string, rank: number): LeaderboardPlayer {
  return {
    rank, change: 0, name, steamName: '', psnName: '', xboxName: '',
    clubTag: '', leagueNumber: 20, league: 'Diamond 1', rankScore: 48000,
  };
}

// A board big enough to trust absences, plus the named players.
function fullBoard(...named: LeaderboardPlayer[]): LeaderboardPlayer[] {
  return [...named, ...Array.from({ length: 9000 }, (_, i) => player(`filler${i}#0000`, 100 + i))];
}

const at = (minute: number) => new Date(Date.UTC(2026, 9, 23, 20, minute));

async function add(name: string, extra: Record<string, unknown> = {}) {
  return Cheater.create({ player_key: name.toLowerCase(), player_name: name, ...extra });
}

async function events() {
  const rows = await CheaterBoardEvent.findAll({ order: [['id', 'ASC']] });
  return rows.map(e => [e.type, e.rank, e.season]);
}

describe('cheater board tracking', () => {
  before(async () => {
    await dbReady;
  });

  beforeEach(async () => {
    await CheaterBoardEvent.destroy({ where: {} });
    await Cheater.destroy({ where: {} });
  });

  after(async () => {
    await CheaterBoardEvent.destroy({ where: {} });
    await Cheater.destroy({ where: {} });
  });

  it('stores the first check without an event', async () => {
    const on = await add('On#0001');
    const off = await add('Off#0001');
    assert.equal(await trackCheaterPresence(12, fullBoard(player('On#0001', 7)), at(0)), 0);

    await on.reload();
    await off.reload();
    assert.deepEqual([on.on_board, on.board_season, on.last_rank], [true, 12, 7]);
    assert.deepEqual(on.last_seen_at, at(0));
    assert.deepEqual([off.on_board, off.board_season, off.last_rank, off.last_seen_at], [false, 12, null, null]);
  });

  it('records leaving once with the last rank, and returning once', async () => {
    const c = await add('Foo#1234');
    await trackCheaterPresence(12, fullBoard(player('Foo#1234', 7)), at(0));
    await trackCheaterPresence(12, fullBoard(player('Foo#1234', 9)), at(15));

    assert.equal(await trackCheaterPresence(12, fullBoard(), at(30)), 1);
    assert.equal(await trackCheaterPresence(12, fullBoard(), at(45)), 0);
    await c.reload();
    assert.deepEqual([c.on_board, c.last_rank, c.last_seen_at], [false, 9, at(15)]);

    assert.equal(await trackCheaterPresence(12, fullBoard(player('Foo#1234', 50)), at(60)), 1);
    assert.equal(await trackCheaterPresence(12, fullBoard(player('Foo#1234', 50)), at(75)), 0);
    assert.deepEqual(await events(), [['left', 9, 12], ['appeared', 50, 12]]);
  });

  it('never records leaving on a short board, but does record appearing', async () => {
    const c = await add('Foo#1234');
    const other = await add('Bar#1234');
    await trackCheaterPresence(12, [player('Foo#1234', 1)], at(0));

    assert.equal(await trackCheaterPresence(12, [player('Bar#1234', 2)], at(15)), 1);
    await c.reload();
    await other.reload();
    assert.equal(c.on_board, true);
    assert.equal(other.on_board, true);
    assert.deepEqual(await events(), [['appeared', 2, 12]]);
  });

  it('does not treat a new season as leaving', async () => {
    const c = await add('Foo#1234');
    await trackCheaterPresence(12, fullBoard(player('Foo#1234', 7)), at(0));

    assert.equal(await trackCheaterPresence(13, fullBoard(), at(15)), 0);
    await c.reload();
    assert.deepEqual([c.on_board, c.board_season, c.last_rank], [false, 13, null]);
    assert.deepEqual(await events(), []);
  });

  it('matches names whatever their letter case and keeps the listed spelling', async () => {
    const c = await add('FooBar#1234');
    await trackCheaterPresence(12, fullBoard(player('foobar#1234', 3)), at(0));
    await c.reload();
    assert.equal(c.on_board, true);
    assert.equal(c.player_name, 'FooBar#1234');
  });

  it('ignores removed names', async () => {
    const c = await add('Gone#1234', { removed_at: at(0) });
    await trackCheaterPresence(12, fullBoard(player('Gone#1234', 3)), at(0));
    await c.reload();
    assert.equal(c.on_board, null);
  });

  it('writes one event at most when two runs overlap', async () => {
    await add('Foo#1234', { on_board: true, board_season: 12, last_rank: 5 });
    const board: Board = { season: 12, players: new Map(), size: 10000 };
    const first = (await Cheater.findOne())!;
    const second = (await Cheater.findOne())!;

    assert.equal(await applyBoardState(first, board, at(0)), 1);
    assert.equal(await applyBoardState(second, board, at(0)), 0);
    assert.deepEqual(await events(), [['left', 5, 12]]);
  });

  it('records nothing for a name an admin renamed or removed during the run', async () => {
    const state = { on_board: true, board_season: 12, last_rank: 5 };
    const renamed = await add('Old#1234', state);
    const removed = await add('Bye#1234', state);
    const stale = await Cheater.findAll({ order: [['id', 'ASC']] });
    await Cheater.update({ player_key: 'new#1234', player_name: 'New#1234' }, { where: { id: renamed.id } });
    await Cheater.update({ removed_at: at(0) }, { where: { id: removed.id } });

    const board: Board = { season: 12, players: new Map(), size: 10000 };
    for (const cheater of stale) assert.equal(await applyBoardState(cheater, board, at(1)), 0);
    assert.deepEqual(await events(), []);
    await renamed.reload();
    assert.equal(renamed.on_board, true);
  });

  describe('cached board', () => {
    let dir: string;
    let previous: string | undefined;

    beforeEach(() => {
      previous = process.env.CHEATER_CACHE_DIR;
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cheater-cache-'));
      process.env.CHEATER_CACHE_DIR = dir;
    });

    afterEach(() => {
      if (previous === undefined) delete process.env.CHEATER_CACHE_DIR;
      else process.env.CHEATER_CACHE_DIR = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('leaves a new entry unchecked when the board is missing or unreadable', async () => {
      const c = await add('Foo#1234');
      const check = async () => {
        assert.equal(await loadCachedBoard(), null);
        await checkCheaterNow(c);
        await c.reload();
        assert.equal(c.on_board, null);
      };
      await check();
      fs.writeFileSync(path.join(dir, 'meta.json'), '{"season":12}');
      await check();
      fs.writeFileSync(path.join(dir, 'regular_s12.json'), '{ broken');
      await check();
      assert.deepEqual(await events(), []);
    });

    it('sets the first state from the cached board and notices a rewrite', async () => {
      fs.writeFileSync(path.join(dir, 'meta.json'), '{"season":12}');
      fs.writeFileSync(path.join(dir, 'regular_s12.json'), JSON.stringify([player('Foo#1234', 4)]));
      const c = await add('foo#1234');
      await checkCheaterNow(c);
      await c.reload();
      assert.deepEqual([c.on_board, c.last_rank, c.board_season], [true, 4, 12]);

      fs.writeFileSync(path.join(dir, 'regular_s12.json'), JSON.stringify([player('Foo#1234', 4), player('Bar#1234', 5)]));
      assert.equal((await loadCachedBoard())!.size, 2);
    });
  });
});
