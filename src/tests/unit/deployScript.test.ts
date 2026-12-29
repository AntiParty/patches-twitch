import { strict as assert } from 'assert';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// mocha runs from the repo root, and __dirname is missing if this file loads as ESM
const worker = path.resolve('scripts/deploy-run.sh');

const SERVER = 'finalsrr-server';
const BOT = 'finalsrr-bot';
const CONTROL_SECRET = 'control-secret-value';
const WEBHOOK = 'https://discord.test/api/webhooks/1/webhook-token-value';

// Stand-ins read their behaviour from files in $STUB. A = the old commit, B = the new one.
const npmStub = `#!/usr/bin/env bash
echo "\${PWD#"$APP_ROOT"}|$*" >>"$STUB/npm.log"
version=$(cat "$APP_ROOT/version.txt")
if [ "$1" = ci ]; then
  [ -e "$STUB/fail-ci-$version" ] && exit 1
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
if [ -e "$STUB/restarted" ]; then
  file="$STUB/$app-$(cat "$APP_ROOT/version.txt")"
  if [ "$app" = bot ] && [ -e "$STUB/blip" ]; then
    n=$(($(cat "$STUB/blip") + 1))
    echo "$n" >"$STUB/blip"
    if [ "$n" = 3 ]; then echo "curl: (7) refused $input" >&2; exit 7; fi
  fi
fi
case $(cat "$file" 2>/dev/null) in
  failing) echo '{"status":"error","note":"health-body-secret"}' ;;
  starting) echo '{"status":"ok","note":"health-body-secret","checks":[{"name":"bot","detail":"starting"}]}' ;;
  *) echo '{"status":"ok","note":"health-body-secret","checks":[{"name":"bot","detail":"12/12"}]}' ;;
esac
`;

describe('deploy-run.sh', () => {
  let root: string;
  let app: string;
  let stub: string;
  let statusFile: string;
  let env: NodeJS.ProcessEnv;
  let A: string;
  let B: string;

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
      DEPLOY_STARTUP_TIMEOUT: '2',
      DEPLOY_WATCH_SECONDS: '2',
      DEPLOY_POLL_SECONDS: '0.2',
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
    const source = path.join(root, 'source');
    git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
    git(root, 'clone', '--quiet', origin, source);
    git(source, 'checkout', '--quiet', '-B', 'main');
    write(source, '.gitignore', '.env\n/data\nnode_modules\ndist\ndist.next\ndist.previous\n');
    for (const dir of ['.', 'frontend-react']) {
      write(source, `${dir}/package.json`, '{}\n');
      write(source, `${dir}/package-lock.json`, '{"v":1}\n');
    }
    const commit = (version: string) => {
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

  it('deploys B: new build, both apps restarted, Discord told', function () {
    this.timeout(30000);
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
    it(`refuses when ${name}`, function () {
      this.timeout(30000);
      arrange();
      const before = head();
      deploy(B, 10);
      assert.equal(head(), before);
      assert.deepEqual(npmCalls(), []);
      assert.deepEqual(restarts(), []);
    });
  }

  it('ignores untracked files', function () {
    this.timeout(30000);
    write(app, 'notes.txt', 'mine');
    deploy();
    assert.equal(head(), B);
  });

  it('deploys over an app that had already crashed', function () {
    this.timeout(30000);
    flag(`status-${BOT}`, 'errored');
    deploy();
    assert.equal(head(), B);
    assert.match(read(statusFile), /was already failing/);
  });

  it('refuses while another deploy holds the lock', function () {
    this.timeout(30000);
    fs.mkdirSync(path.join(app, 'data'), { recursive: true });
    const result = exec('bash', ['-c', 'exec 8>"$APP_ROOT/data/.deploy.lock"; flock -n 8 || exit 99; "$0" "$1" 8>&-', worker, B]);
    assert.equal(result.code, 10, result.output);
    assert.equal(head(), A);
    assert.deepEqual(npmCalls(), []);
    assert.deepEqual(restarts(), []);
  });

  it('refuses a commit that is not on origin/main', function () {
    this.timeout(30000);
    const stray = git(app, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'stray');
    deploy(stray, 10);
    assert.equal(head(), A);
    assert.deepEqual(npmCalls(), []);
    assert.deepEqual(restarts(), []);
  });

  for (const [name, sha] of [['older than', () => A], ['equal to', () => B]] as const) {
    it(`does nothing for a commit ${name} HEAD`, function () {
      this.timeout(30000);
      moveAppToB();
      deploy(sha(), 0);
      assert.equal(head(), B);
      assert.deepEqual(npmCalls(), []);
      assert.deepEqual(restarts(), []);
    });
  }

  for (const step of ['ci', 'build']) {
    it(`rolls back without restarting when the ${step === 'ci' ? 'npm ci' : 'frontend build'} fails`, function () {
      this.timeout(30000);
      flag(`fail-${step}-B`);
      deploy(B, 20);
      assert.equal(head(), A);
      assert.equal(dist(), 'A');
      assert.deepEqual(restarts(), []);
      assert.match(discord(), /Rolled back/);
      assert.equal(fs.existsSync(marker()), false);
    });
  }

  it('skips npm ci for a package whose lockfile did not change', function () {
    this.timeout(30000);
    deploy();
    assert.deepEqual(ciCalls(), ['|ci --include=dev']);
  });

  it('installs dev dependencies even with NODE_ENV=production', function () {
    this.timeout(30000);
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
    it(`rolls back when ${name}`, function () {
      this.timeout(30000);
      arrange();
      deploy(B, 20);
      assertRolledBack();
    });
  }

  it('tolerates one failed health request during the watch', function () {
    this.timeout(30000);
    flag('blip', '0');
    deploy();
    assert.equal(head(), B);
    assert.ok(Number(read(path.join(stub, 'blip'))) > 3, 'the failed request never happened');
  });

  it('does not roll back for a check that was already failing', function () {
    this.timeout(30000);
    flag('bot', 'failing');
    flag('bot-B', 'failing');
    deploy();
    assert.equal(head(), B);
    assert.match(read(statusFile), /was already failing/);
  });

  it('gives up after one rollback when the old commit is unhealthy too', function () {
    this.timeout(30000);
    flag('bot-B', 'failing');
    flag('bot-A', 'failing');
    deploy(B, 30);
    assert.equal(head(), A);
    assert.deepEqual(restarts(), bothTwice);
    assert.match(discord(), /ROLLBACK FAILED/);
    assert.equal(read(marker()).trim(), A);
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

    it('redoes the install, build and restart', function () {
      this.timeout(30000);
      deploy();
      assert.equal(head(), B);
      assert.equal(ciCalls().length, 2);
      assert.ok(npmCalls().some(line => line.includes('run build')));
      assert.deepEqual(restarts(), bothOnce);
      assert.equal(fs.existsSync(marker()), false);
    });

    it('rolls back to the commit and frontend from before it', function () {
      this.timeout(30000);
      flag('bot-B', 'failing');
      deploy(B, 20);
      assertRolledBack();
    });

    it('restarts the old commit even if the retry fails before its restart', function () {
      this.timeout(30000);
      flag('fail-build-B');
      deploy(B, 20);
      assert.equal(head(), A);
      assert.equal(dist(), 'A');
      assert.deepEqual(restarts(), bothOnce);
    });
  });

  it('keeps the lock free of processes PM2 leaves behind', function () {
    this.timeout(30000);
    flag('linger');
    deploy();
    // exit 0 "nothing to do" is only reachable after taking the lock
    deploy();
  });

  it('keeps the same exit code when Discord is unreachable', function () {
    this.timeout(30000);
    flag('fail-discord');
    flag('fail-ci-B');
    deploy(B, 20);
    fs.rmSync(path.join(stub, 'fail-ci-B'));
    deploy(B, 0);
  });

  it('never prints secrets, health bodies or the PM2 list', function () {
    this.timeout(30000);
    flag('fail-discord');
    flag('blip', '0');
    flag('bot-B', 'failing');
    const { output } = deploy(B, 20);
    const printed = output + read(statusFile);
    for (const secret of [CONTROL_SECRET, WEBHOOK, 'webhook-token-value', 'jlist-secret', 'health-body-secret']) {
      assert.ok(!printed.includes(secret), `printed ${secret}`);
    }
  });
});
