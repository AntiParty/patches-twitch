import { strict as assert } from 'assert';
import { spawn, spawnSync } from 'child_process';
import path from 'path';

// mocha runs from the repo root, and __dirname is missing if this file loads as ESM
const helper = path.resolve('scripts/deploy-status.mjs');

function exec(args: string[], input: string) {
  return spawnSync(process.execPath, [helper, ...args], { input, encoding: 'utf8' });
}

function run(args: string[], input: string): string {
  const result = exec(args, input);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

describe('deploy-status pm2', () => {
  const jlist = JSON.stringify([{ name: 'finalsrr-bot', pm2_env: { status: 'online', restart_time: 4 } }]);

  it('prints status and restart count, skipping PM2 log lines', () => {
    assert.equal(run(['pm2', 'finalsrr-bot'], jlist), 'online 4');
    assert.equal(run(['pm2', 'finalsrr-bot'], `[PM2] Spawning daemon\n${jlist}`), 'online 4');
  });

  it('reports missing for an unknown app or unreadable list', () => {
    assert.equal(run(['pm2', 'finalsrr-server'], jlist), 'missing 0');
    assert.equal(run(['pm2', 'finalsrr-bot'], 'garbage'), 'missing 0');
    assert.equal(run(['pm2', 'finalsrr-bot'], '[null]'), 'missing 0');
  });
});

describe('deploy-status health', () => {
  const bot = (status: string, detail: string) =>
    JSON.stringify({ status, checks: [{ name: 'bot', status: 'ok', detail }] });

  it('reports a starting bot whatever the overall status', () => {
    assert.equal(run(['health', 'bot'], bot('ok', 'starting')), 'starting');
    assert.equal(run(['health', 'bot'], bot('error', 'starting')), 'starting');
  });

  it('follows the overall status otherwise', () => {
    assert.equal(run(['health', 'bot'], bot('ok', '12/12 channels connected')), 'ok');
    assert.equal(run(['health', 'bot'], bot('error', '0/12 channels connected')), 'failing');
    assert.equal(run(['health', 'web'], '{"status":"ok"}'), 'ok');
  });

  it('reports failing for empty or malformed input', () => {
    assert.equal(run(['health', 'web'], ''), 'failing');
    assert.equal(run(['health', 'bot'], 'null'), 'failing');
    assert.equal(run(['health', 'bot'], '{"status":"error","checks":"x"}'), 'failing');
  });
});

describe('deploy-status env', () => {
  it('prints the parsed value, or an empty line', () => {
    assert.equal(run(['env', 'A'], 'A="x=1 #y"\nB=2'), 'x=1 #y');
    assert.equal(run(['env', 'NOPE'], 'A=1'), '');
    assert.equal(run(['env', 'constructor'], 'A=1'), '');
  });
});

describe('deploy-status message', () => {
  it('builds a Discord payload that pings nobody', () => {
    assert.deepEqual(JSON.parse(run(['message', 'hi "x"'], '')), {
      content: 'hi "x"', username: 'Deploy', allowed_mentions: { parse: [] },
    });
  });

  it('does not wait on stdin', done => {
    // stdin is deliberately left open
    const child = spawn(process.execPath, [helper, 'message', 'hi']);
    child.on('exit', code => done(code === 0 ? undefined : new Error(`exit ${code}`)));
  });
});

describe('deploy-status usage', () => {
  it('rejects bad arguments without echoing them or stdin', () => {
    for (const args of [['secret-arg'], [], ['health', 'secret-arg'], ['env']]) {
      const result = exec(args, 'TOKEN=secret-input');
      assert.notEqual(result.status, 0);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^usage: [^\n]*\n$/);
      assert.doesNotMatch(result.stderr, /secret/);
    }
  });
});
