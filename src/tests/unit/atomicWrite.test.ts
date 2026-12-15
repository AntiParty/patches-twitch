import { strict as assert } from 'assert';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createSerialRunner, writeFileAtomic } from '@/util/atomicWrite';

describe('writeFileAtomic', () => {
  it('writes the file and leaves no temp files behind', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
    const target = path.join(dir, 'board.json');
    await writeFileAtomic(target, '[1]');
    await writeFileAtomic(target, '[1,2]');
    assert.equal(await fs.readFile(target, 'utf8'), '[1,2]');
    assert.deepEqual(await fs.readdir(dir), ['board.json']);
    await fs.rm(dir, { recursive: true, force: true });
  });
});

describe('createSerialRunner', () => {
  it('never runs two tasks at once and collapses a burst into one follow-up', async () => {
    let active = 0;
    let maxActive = 0;
    let runs = 0;
    const run = createSerialRunner(async () => {
      runs += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 10));
      active -= 1;
      return runs;
    });

    await Promise.all([run(), run(), run(), run()]);
    assert.equal(maxActive, 1);
    assert.equal(runs, 2);
  });

  it('keeps running after a failed task', async () => {
    let calls = 0;
    const run = createSerialRunner(async () => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
      return calls;
    });
    await assert.rejects(run());
    assert.equal(await run(), 2);
  });
});
