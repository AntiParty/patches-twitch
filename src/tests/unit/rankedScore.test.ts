import { strict as assert } from 'assert';
import { findRankedPlayer } from '@/services/rankedScore.service';

describe('findRankedPlayer', () => {
  const data = [
    { name: 'NinjaWarrior#9999', rankScore: 50000 },
    { name: 'Lamp#5944', rankScore: 30000 },
  ];

  it('never matches a longer name', () => assert.equal(findRankedPlayer(data, 'ninja#1234'), null));
  it('matches the exact id', () => assert.equal(findRankedPlayer(data, 'lamp#5944')?.rankScore, 30000));
  it('accepts the same name with a different tag', () =>
    assert.equal(findRankedPlayer(data, 'lamp#1111')?.rankScore, 30000));
  it('does not guess from an id without a tag', () => assert.equal(findRankedPlayer(data, 'lam'), null));
});
