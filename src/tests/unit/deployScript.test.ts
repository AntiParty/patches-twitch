import { strict as assert } from 'assert';
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// mocha runs from the repo root, and __dirname is missing if this file loads as ESM
const worker = path.resolve('scripts/deploy-run.sh');
const helper = path.resolve('scripts/deploy-status.mjs');
const entry = path.resolve('deploy.sh');

const SERVER = 'finalsrr-server';
const BOT = 'finalsrr-bot';
const CONTROL_SECRET = 'control-secret-value';
const WEBHOOK = 'https://discord.test/api/webhooks/1/webhook-token-value';

// Stand-ins read their behaviour from files in $STUB. A = the old commit, B = the new one.
const npmStub = `#!/usr/bin/env bash
echo "\${PWD#"$APP_ROOT"}|$*" >>"$STUB/npm.log"
version=$(cat "$APP_ROOT/version.txt")
if [ "$1" = ci ]; then
  if [ -e "$STUB/fail-ci-$version" ]; then
    # PM2 restarting a crashed bot while packages are being replaced
    [ -e "$STUB/crash-during-ci" ] && echo 1 >"$STUB/count-${BOT}"
    exit 1
  fi
  mkdir -p node_modules && touch node_modules/.package-lock.json
  exit 0
fi
[ -e "$STUB/fail-build-$version" ] && exit 1
while [ $# -gt 0 ]; do
  [ "$1" = --outDir ] && out="$APP_ROOT/frontend-react/$2"
  shift
done
mkdir -p "$out" && echo "$version" >"$out/index.html"
`;

const pm2Stub = `#!/usr/bin/env bash
echo "$*" >>"$STUB/pm2.log"
if [ -e "$STUB/linger" ]; then
  sleep 20 </dev/null >/dev/null 2>&1 &
  echo $! >>"$STUB/pids"
fi
version=$(cat "$APP_ROOT/version.txt")
if [ "$1" = restart ]; then
  touch "$STUB/restarted"
  rm -f "$STUB/status-$2"
  exit 0
fi
# one empty jlist: the very first call, or the first one of the watch
if [ -e "$STUB/blank-first" ]; then
  rm "$STUB/blank-first"
  exit 0
fi
if [ -e "$STUB/restarted" ] && [ -e "$STUB/blank-watch" ]; then
  n=$(($(cat "$STUB/blank-watch") + 1))
  echo "$n" >"$STUB/blank-watch"
  [ "$n" = 5 ] && exit 0
fi
list=""
for app in ${SERVER} ${BOT}; do
  [ -e "$STUB/missing-$app" ] && continue
  status=$(cat "$STUB/status-$app" 2>/dev/null || echo online)
  count=$(cat "$STUB/count-$app" 2>/dev/null || echo 0)
  if [ -e "$STUB/restarted" ] && [ -e "$STUB/crashloop-$version" ]; then
    count=$((count + 1))
    echo "$count" >"$STUB/count-$app"
  fi
  list="$list\${list:+,}{\\"name\\":\\"$app\\",\\"pm2_env\\":{\\"status\\":\\"$status\\",\\"restart_time\\":$count,\\"TOKEN\\":\\"jlist-secret\\"}}"
done
echo "[$list]"
`;

// $STUB/<app> is the health before any restart; $STUB/<app>-<version> the health after one.
const curlStub = `#!/usr/bin/env bash
echo "$*" >>"$STUB/curl.log"
input=""
case " $* " in *" @- "*|*" --config - "*) input=$(cat); echo "$input" >>"$STUB/curl.stdin" ;; esac
case "$* $input" in
  *discord.test*)
    while [ $# -gt 0 ]; do
      case "$1" in --data-binary|--data|-d) echo "$2" >>"$STUB/discord.log" ;; esac
      shift
    done
    if [ -e "$STUB/fail-discord" ]; then echo "curl: failed for $input" >&2; exit 22; fi
    exit 0 ;;
  *127.0.0.1:3000/health*) app=web ;;
  *127.0.0.1:4000/health*)
    app=bot
    if [ "$input" != "x-bot-control-secret: ${CONTROL_SECRET}" ]; then echo '{"error":"unauthorized"}'; exit 0; fi ;;
  *) exit 7 ;;
esac
file="$STUB/$app"
# $STUB/drop: B's bot answers once after the restart, then keeps failing
if [ "$app" = bot ] && [ -e "$STUB/drop" ] && [ -e "$STUB/restarted" ] && [ "$(cat "$APP_ROOT/version.txt")" = B ]; then
  echo poll >>"$STUB/drop"
  if [ "$(wc -l <"$STUB/drop")" -gt 1 ]; then echo '{"status":"error"}'; exit 0; fi
fi
if [ -e "$STUB/restarted" ]; then
  file="$STUB/$app-$(cat "$APP_ROOT/version.txt")"
  if [ "$app" = bot ] && [ -e "$STUB/blip" ]; then
    n=$(($(cat "$STUB/blip") + 1))
    echo "$n" >"$STUB/blip"
    if [ "$n" = 2 ]; then echo "curl: (7) refused $input" >&2; exit 7; fi
  fi
fi
case $(cat "$file" 2>/dev/null) in
  failing) echo "curl: $input" >&2; echo '{"status":"error","note":"health-body-secret"}' ;;
  starting) echo '{"status":"ok","note":"health-body-secret","checks":[{"name":"bot","detail":"starting"}]}' ;;
  *) echo '{"status":"ok","note":"health-body-secret","checks":[{"name":"bot","detail":"12/12"}]}' ;;
esac
`;

// Stands in for deploy-run.sh: records how it was started, then does what $STUB says.
const workerStub = `#!/usr/bin/env bash
printf '[%s]' "$@" >>"$STUB/worker.args"
echo "$APP_ROOT" >"$STUB/worker.root"
dirname "$0" >"$STUB/worker.dir"
umask >"$STUB/worker.umask"
echo worker-stdout-text
echo worker-stderr-text >&2
echo "First status line" >>"$DEPLOY_STATUS_FILE"
if [ -e "$STUB/hold" ]; then
  touch "$STUB/running"
  for _ in $(seq 200); do
    [ -e "$STUB/go" ] && break
    sleep 0.05
  done
fi
echo "Last status line" >>"$DEPLOY_STATUS_FILE"
touch "$STUB/done"
exit "$(cat "$STUB/exit" 2>/dev/null || echo 0)"
`;

describe('deploy-run.sh', function () {
  this.timeout(30000);

  let root: string;
  let app: string;
  let stub: string;
  let statusFile: string;
  let env: NodeJS.ProcessEnv;
  let A: string;
  let B: string;
  let source: string;
  let commit: (version: string) => string;

  before(function () {
    // needs flock and real process semantics; CI runs these on Linux
    if (process.platform === 'win32') this.skip();
  });

  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };

  const write = (dir: string, name: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  };
  const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  const flag = (name: string, content = '') => write(stub, name, content);

  beforeEach(function () {
    if (process.platform === 'win32') return;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-run-'));
    app = path.join(root, 'app');
    stub = path.join(root, 'stub');
    statusFile = path.join(root, 'status');
    const bin = path.join(root, 'bin');
    env = {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root,
      STUB: stub,
      APP_ROOT: app,
      DEPLOY_STATUS_FILE: statusFile,
      // short is safe: healthy apps pass on the first try, and the watch follows any open failure
      DEPLOY_STARTUP_TIMEOUT: '1',
      DEPLOY_WATCH_SECONDS: '0.5',
      DEPLOY_POLL_SECONDS: '0.1',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };

    fs.mkdirSync(stub);
    for (const [name, body] of Object.entries({ npm: npmStub, pm2: pm2Stub, curl: curlStub })) {
      write(bin, name, body);
      fs.chmodSync(path.join(bin, name), 0o755);
    }

    const origin = path.join(root, 'origin.git');
    source = path.join(root, 'source');
    git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
    git(root, 'clone', '--quiet', origin, source);
    git(source, 'checkout', '--quiet', '-B', 'main');
    write(source, '.gitignore', '.env\n/data\nnode_modules\ndist\ndist.next\ndist.previous\n');
    for (const dir of ['.', 'frontend-react']) {
      write(source, `${dir}/package.json`, '{}\n');
      write(source, `${dir}/package-lock.json`, '{"v":1}\n');
    }
    commit = (version: string) => {
      write(source, 'version.txt', `${version}\n`);
      git(source, 'add', '-A');
      git(source, 'commit', '--quiet', '-m', version);
      git(source, 'push', '--quiet', 'origin', 'main');
      return git(source, 'rev-parse', 'HEAD');
    };
    A = commit('A');
    git(root, 'clone', '--quiet', origin, app);
    // only the root lockfile changes in B
    write(source, 'package-lock.json', '{"v":2}\n');
    B = commit('B');

    write(app, '.env', `ADMIN_LOG_WEBHOOK="${WEBHOOK}"\nBOT_CONTROL_SECRET=${CONTROL_SECRET}\n`);
    write(app, 'node_modules/.package-lock.json', '{}');
    write(app, 'frontend-react/node_modules/.package-lock.json', '{}');
    write(app, 'frontend-react/dist/index.html', 'A\n');
  });

  afterEach(() => {
    if (process.platform === 'win32') return;
    for (const pid of read(path.join(stub, 'pids')).split('\n').filter(Boolean)) {
      try {
        process.kill(Number(pid));
      } catch {
        // already gone
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  function exec(command: string, args: string[]) {
    const result = spawnSync(command, args, { env, encoding: 'utf8', timeout: 25000 });
    if (result.error) throw result.error;
    return { code: result.status, output: result.stdout + result.stderr };
  }

  function deploy(sha = B, expected = 0) {
    const result = exec(worker, [sha]);
    assert.equal(result.code, expected, `${result.output}\n--- status ---\n${read(statusFile)}`);
    return result;
  }

  const head = () => git(app, 'rev-parse', 'HEAD');
  const lines = (name: string) => read(path.join(stub, name)).split('\n').filter(Boolean);
  const npmCalls = () => lines('npm.log');
  const ciCalls = () => npmCalls().filter(line => line.split('|')[1].startsWith('ci'));
  const restarts = () => lines('pm2.log').filter(line => line.startsWith('restart '));
  const discord = () => lines('discord.log').map(line => JSON.parse(line).content as string).join('\n');
  const dist = () => read(path.join(app, 'frontend-react/dist/index.html')).trim();
  const marker = () => path.join(app, 'data/.deploy-in-progress');
  const bothOnce = [`restart ${SERVER}`, `restart ${BOT}`];
  const bothTwice = [...bothOnce, ...bothOnce];

  function moveAppToB() {
    git(app, 'fetch', '--quiet', 'origin', 'main');
    git(app, 'reset', '--quiet', '--hard', B);
  }

  function assertRolledBack() {
    assert.equal(head(), A);
    assert.equal(dist(), 'A');
    assert.deepEqual(restarts(), bothTwice);
    assert.match(discord(), /Rolled back/);
    assert.equal(fs.existsSync(marker()), false);
  }

  it('deploys B: new build, both apps restarted, Discord told', () => {
    deploy();
    assert.equal(head(), B);
    assert.equal(dist(), 'B');
    assert.deepEqual(restarts(), bothOnce);
    assert.match(discord(), /Deployed/);
    assert.equal(fs.existsSync(marker()), false);
    // secrets reach curl on stdin only
    assert.ok(read(path.join(stub, 'curl.stdin')).includes(CONTROL_SECRET));
    assert.ok(read(path.join(stub, 'curl.stdin')).includes(WEBHOOK));
    assert.ok(!read(path.join(stub, 'curl.log')).includes(CONTROL_SECRET));
    assert.ok(!read(path.join(stub, 'curl.log')).includes(WEBHOOK));
    assert.ok(lines('curl.log').every(line => line.includes('--max-time')));
  });

  const refusals: [string, () => void][] = [
    ['data/.STANDBY exists', () => write(app, 'data/.STANDBY', '')],
    ['an app is stopped', () => flag(`status-${BOT}`, 'stopped')],
    ['an app is missing', () => flag(`missing-${SERVER}`)],
    ['a tracked file is edited', () => write(app, 'package.json', '{"edited":true}\n')],
    ['the branch is not main', () => git(app, 'checkout', '--quiet', '-b', 'other')],
    ['HEAD is not on origin/main', () => git(app, 'commit', '--quiet', '--allow-empty', '-m', 'local')],
  ];
  for (const [name, arrange] of refusals) {
    it(`refuses when ${name}`, () => {
      arrange();
      const before = head();
      deploy(B, 10);
      assert.equal(head(), before);
      assert.deepEqual(npmCalls(), []);
      assert.deepEqual(restarts(), []);
    });
  }

  for (const [name, line] of [['missing', ''], ['empty', 'BOT_CONTROL_SECRET=\n']]) {
    it(`refuses when BOT_CONTROL_SECRET is ${name}`, () => {
      write(app, '.env', `ADMIN_LOG_WEBHOOK="${WEBHOOK}"\n${line}`);
      deploy(B, 10);
      assert.equal(head(), A);
      assert.deepEqual(npmCalls(), []);
      assert.deepEqual(restarts(), []);
      assert.equal(fs.existsSync(marker()), false);
      assert.match(read(statusFile), /BOT_CONTROL_SECRET is not set in \.env/);
    });
  }

  it('retries an empty PM2 list before refusing', () => {
    flag('blank-first');
    deploy();
    assert.equal(head(), B);
    assert.equal(fs.existsSync(path.join(stub, 'blank-first')), false);
  });

  it('retries an empty PM2 list during the watch', () => {
    flag('blank-watch', '0');
    deploy();
    assert.equal(head(), B);
    assert.ok(Number(read(path.join(stub, 'blank-watch'))) > 5, 'the empty list never happened');
  });

  it('restarts both apps if one restarted while the failed install ran', () => {
    flag('fail-ci-B');
    flag('crash-during-ci');
    deploy(B, 20);
    assert.equal(head(), A);
    assert.equal(dist(), 'A');
    assert.deepEqual(restarts(), bothOnce);
  });

  it('ignores untracked files', () => {
    write(app, 'notes.txt', 'mine');
    deploy();
    assert.equal(head(), B);
  });

  it('deploys over an app that had already crashed', () => {
    flag(`status-${BOT}`, 'errored');
    deploy();
    assert.equal(head(), B);
    assert.match(read(statusFile), /was already failing/);
  });

  it('refuses while another deploy holds the lock', () => {
    fs.mkdirSync(path.join(app, 'data'), { recursive: true });
    const result = exec('bash', ['-c', 'exec 8>"$APP_ROOT/data/.deploy.lock"; flock -n 8 || exit 99; "$0" "$1" 8>&-', worker, B]);
    assert.equal(result.code, 10, result.output);
    assert.equal(head(), A);
    assert.deepEqual(npmCalls(), []);
    assert.deepEqual(restarts(), []);
  });

  it('refuses a commit that is not on origin/main', () => {
    const stray = git(app, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'stray');
    deploy(stray, 10);
    assert.equal(head(), A);
    assert.deepEqual(npmCalls(), []);
    assert.deepEqual(restarts(), []);
  });

  for (const [name, sha] of [['older than', () => A], ['equal to', () => B]] as const) {
    it(`does nothing for a commit ${name} HEAD`, () => {
      moveAppToB();
      deploy(sha(), 0);
      assert.equal(head(), B);
      assert.deepEqual(npmCalls(), []);
      assert.deepEqual(restarts(), []);
    });
  }

  for (const step of ['ci', 'build']) {
    it(`rolls back without restarting when the ${step === 'ci' ? 'npm ci' : 'frontend build'} fails`, () => {
      flag(`fail-${step}-B`);
      deploy(B, 20);
      assert.equal(head(), A);
      assert.equal(dist(), 'A');
      assert.deepEqual(restarts(), []);
      assert.match(discord(), /Rolled back/);
      assert.equal(fs.existsSync(marker()), false);
    });
  }

  it('skips npm ci for a package whose lockfile did not change', () => {
    deploy();
    assert.deepEqual(ciCalls(), ['|ci --include=dev']);
  });

  it('installs dev dependencies even with NODE_ENV=production', () => {
    env.NODE_ENV = 'production';
    fs.rmSync(path.join(app, 'frontend-react/node_modules/.package-lock.json'));
    deploy();
    assert.equal(ciCalls().length, 2);
    assert.ok(ciCalls().every(line => line.includes('--include=dev')), ciCalls().join('\n'));
  });

  const unhealthy: [string, () => void][] = [
    ['the bot fails health after the restart', () => flag('bot-B', 'failing')],
    ['a restart count rises during the watch', () => flag('crashloop-B')],
    ['the bot stays starting', () => flag('bot-B', 'starting')],
  ];
  for (const [name, arrange] of unhealthy) {
    it(`rolls back when ${name}`, () => {
      arrange();
      deploy(B, 20);
      assertRolledBack();
    });
  }

  it('tolerates one failed health request during the watch', () => {
    flag('blip', '0');
    deploy();
    assert.equal(head(), B);
    assert.ok(Number(read(path.join(stub, 'blip'))) > 2, 'the failed request never happened');
  });

  it('does not roll back for a check that was already failing', () => {
    flag('bot', 'failing');
    flag('bot-B', 'failing');
    deploy();
    assert.equal(head(), B);
    assert.match(read(statusFile), /was already failing/);
  });

  it('gives up after one rollback when the old commit is unhealthy too', () => {
    flag('bot-B', 'failing');
    flag('bot-A', 'failing');
    deploy(B, 30);
    assert.equal(head(), A);
    assert.deepEqual(restarts(), bothTwice);
    assert.match(discord(), /ROLLBACK FAILED/);
    assert.equal(read(marker()).trim(), A);
  });

  it('rolls back when the bot fails 3 health polls in a row during the watch', () => {
    flag('drop');
    deploy(B, 20);
    assert.match(read(statusFile), /Watching the apps\n.*finalsrr-bot health is failing/);
    assertRolledBack();
  });

  describe('after an interrupted deploy', () => {
    beforeEach(() => {
      if (process.platform === 'win32') return;
      // stopped after the frontend swap, before the checks finished
      moveAppToB();
      write(app, 'data/.deploy-in-progress', `${A}\n`);
      write(app, 'frontend-react/dist/index.html', 'B\n');
      write(app, 'frontend-react/dist.previous/index.html', 'A\n');
    });

    it('redoes the install, build and restart', () => {
      deploy();
      assert.equal(head(), B);
      assert.equal(ciCalls().length, 2);
      assert.ok(npmCalls().some(line => line.includes('run build')));
      assert.deepEqual(restarts(), bothOnce);
      assert.equal(fs.existsSync(marker()), false);
    });

    it('rolls back to the commit and frontend from before it', () => {
      flag('bot-B', 'failing');
      deploy(B, 20);
      assertRolledBack();
    });

    it('counts a check that is already failing when the retry starts', () => {
      flag('bot', 'failing');
      flag('bot-B', 'failing');
      deploy(B, 20);
      assertRolledBack();
    });

    it('refuses an older commit and keeps the marker', () => {
      deploy(A, 10);
      assert.equal(head(), B);
      assert.equal(read(marker()).trim(), A);
      assert.deepEqual(npmCalls(), []);
      assert.deepEqual(restarts(), []);
    });

    it('restarts the old commit even if the retry fails before its restart', () => {
      flag('fail-build-B');
      deploy(B, 20);
      assert.equal(head(), A);
      assert.equal(dist(), 'A');
      assert.deepEqual(restarts(), bothOnce);
    });
  });

  it('keeps the lock free of processes PM2 leaves behind', () => {
    flag('linger');
    deploy();
    // exit 0 "nothing to do" is only reachable after taking the lock
    deploy();
  });

  it('keeps the same exit code when Discord is unreachable', () => {
    flag('fail-discord');
    flag('fail-ci-B');
    deploy(B, 20);
    fs.rmSync(path.join(stub, 'fail-ci-B'));
    deploy(B, 0);
  });

  it('never prints secrets, health bodies or the PM2 list', () => {
    flag('fail-discord');
    flag('blip', '0');
    flag('bot-B', 'failing');
    const { output } = deploy(B, 20);
    const printed = output + read(statusFile);
    for (const secret of [CONTROL_SECRET, WEBHOOK, 'webhook-token-value', 'jlist-secret', 'health-body-secret']) {
      assert.ok(!printed.includes(secret), `printed ${secret}`);
    }
  });

  describe('deploy.sh', () => {
    const sha = 'a1b2c3d4e5'.repeat(4);
    let script: string;

    const install = (from: string, to: string) => {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      fs.chmodSync(to, 0o755);
    };

    beforeEach(() => {
      if (process.platform === 'win32') return;
      script = path.join(app, 'deploy.sh');
      install(entry, script);
      install(helper, path.join(app, 'scripts/deploy-status.mjs'));
      write(app, 'scripts/deploy-run.sh', workerStub);
      fs.chmodSync(path.join(app, 'scripts/deploy-run.sh'), 0o755);
    });

    const logDir = () => path.join(app, 'logs/deploy');
    const logFiles = (ext: string) =>
      (fs.existsSync(logDir()) ? fs.readdirSync(logDir()) : []).filter(name => name.endsWith(ext)).sort();
    const workerArgs = () => read(path.join(stub, 'worker.args'));
    const workerDir = () => read(path.join(stub, 'worker.dir')).trim();

    async function until(done: () => boolean, what: string) {
      for (let tries = 0; !done(); tries++) {
        assert.ok(tries < 400, `timed out waiting for ${what}`);
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }

    it('is executable', () => {
      assert.ok(fs.statSync(entry).mode & 0o100);
    });

    const rejected: [string, string | undefined][] = [
      ['no SHA', undefined],
      ['an empty command', ''],
      ['a branch name', 'main'],
      ['39 characters', sha.slice(1)],
      ['41 characters', `${sha}a`],
      ['uppercase', sha.toUpperCase()],
      ['a SHA followed by a command', `${sha}; id`],
      ['a SHA followed by a new line', `${sha}\nid`],
    ];
    for (const [name, value] of rejected) {
      for (const via of ['argument', 'SSH command']) {
        it(`rejects ${name} as ${via === 'argument' ? 'an' : 'the'} ${via}`, () => {
          if (via === 'SSH command' && value !== undefined) env.SSH_ORIGINAL_COMMAND = value;
          const result = exec(script, via === 'argument' && value !== undefined ? [value] : []);
          assert.equal(result.code, 10, result.output);
          // the fixed message only, so nothing of the input is echoed
          assert.equal(result.output, 'Refused: expected a full commit SHA\n');
          assert.equal(workerArgs(), '');
        });
      }
    }

    it('gives the worker the SHA from the argument and the app folder', () => {
      const result = exec(script, [sha]);
      assert.equal(result.code, 0, result.output);
      assert.equal(workerArgs(), `[${sha}]`);
      assert.equal(read(path.join(stub, 'worker.root')).trim(), fs.realpathSync(app));
    });

    it('prefers the SHA in SSH_ORIGINAL_COMMAND to the argument', () => {
      env.SSH_ORIGINAL_COMMAND = sha;
      const result = exec(script, ['b'.repeat(40)]);
      assert.equal(result.code, 0, result.output);
      assert.equal(workerArgs(), `[${sha}]`);
    });

    it('rejects an empty SSH_ORIGINAL_COMMAND even with a valid argument', () => {
      env.SSH_ORIGINAL_COMMAND = '';
      const result = exec(script, [sha]);
      assert.equal(result.code, 10, result.output);
      assert.equal(workerArgs(), '');
    });

    for (const code of [0, 10, 20, 30]) {
      it(`exits ${code} like the worker and prints every status line`, () => {
        flag('exit', String(code));
        const result = exec(script, [sha]);
        assert.equal(result.code, code, result.output);
        assert.equal(result.output, 'First status line\nLast status line\n');
      });
    }

    it('keeps the worker exit code when nobody reads the output', () => {
      flag('exit', '20');
      const result = exec('bash', ['-c', '"$0" "$1" | true; exit "${PIPESTATUS[0]}"', script, sha]);
      assert.equal(result.code, 20, result.output);
    });

    it('logs the worker output in owner-only files without printing it', () => {
      const result = exec(script, [sha]);
      assert.doesNotMatch(result.output, /worker-std/);

      const [log] = logFiles('.log');
      assert.match(log, /^\d{8}T[\d.]+Z-a1b2c3d\.log$/);
      const text = read(path.join(logDir(), log));
      assert.match(text, /worker-stdout-text/);
      assert.match(text, /worker-stderr-text/);

      for (const name of [log, log.replace(/log$/, 'status')]) {
        assert.equal(fs.statSync(path.join(logDir(), name)).mode & 0o077, 0, name);
      }
      // the checkout and the build must not inherit the owner-only umask
      assert.equal(read(path.join(stub, 'worker.umask')), exec('bash', ['-c', 'umask']).output);
    });

    it('keeps the newest 20 logs and status files', () => {
      const old = Array.from({ length: 25 }, (_, i) => `20200101T0000${String(i).padStart(2, '0')}Z-0000000`);
      for (const name of old) {
        write(logDir(), `${name}.log`, '');
        write(logDir(), `${name}.status`, '');
      }
      exec(script, [sha]);
      for (const ext of ['.log', '.status']) {
        const kept = logFiles(ext);
        assert.equal(kept.length, 20, ext);
        assert.deepEqual(kept.slice(0, 19), old.slice(6).map(name => name + ext));
      }
    });

    it('runs a copy of the worker and removes it afterwards', () => {
      flag('exit', '20');
      exec(script, [sha]);
      assert.ok(workerDir(), 'the worker never ran');
      assert.notEqual(workerDir(), path.join(app, 'scripts'));
      assert.equal(fs.existsSync(workerDir()), false);
    });

    it('lets the worker finish after SIGHUP hits its process group', async () => {
      flag('hold');
      // detached gives deploy.sh its own process group, as sshd does
      const child = spawn(script, [sha], { env, detached: true, stdio: 'ignore' });
      const exited = new Promise(resolve => child.on('exit', (_code, signal) => resolve(signal)));
      try {
        await until(() => fs.existsSync(path.join(stub, 'running')), 'the worker to start');
        process.kill(-child.pid!, 'SIGHUP');
        assert.equal(await exited, 'SIGHUP');
        flag('go');
        await until(() => fs.existsSync(path.join(stub, 'done')), 'the worker to finish');
        await until(() => !fs.existsSync(workerDir()), 'the copy to be removed');
      } finally {
        flag('go');
      }
    });

    it('finishes with the original worker when the deployed commit changes it', () => {
      // here the real worker is part of the checkout, and the new commit breaks every deploy file
      install(entry, path.join(source, 'deploy.sh'));
      install(worker, path.join(source, 'scripts/deploy-run.sh'));
      install(helper, path.join(source, 'scripts/deploy-status.mjs'));
      commit('with-scripts');
      fs.rmSync(script);
      fs.rmSync(path.join(app, 'scripts'), { recursive: true });
      git(app, 'pull', '--quiet', '--ff-only', 'origin', 'main');
      write(source, 'deploy.sh', 'exit 99\n');
      write(source, 'scripts/deploy-run.sh', 'exit 99\n');
      write(source, 'scripts/deploy-status.mjs', 'process.exit(99);\n');
      const next = commit('C');

      const result = exec(script, [next]);
      assert.equal(result.code, 0, result.output);
      assert.equal(head(), next);
      assert.match(result.output, /Deployed/);
      assert.match(discord(), /Deployed/);
      assert.equal(read(path.join(app, 'scripts/deploy-run.sh')), 'exit 99\n');
    });
  });
});
