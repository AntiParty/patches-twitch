// The repo is public, so .github/workflows/deploy.yml is a security boundary.
import { strict as assert } from 'assert';
import { spawnSync } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';

// a transitive dependency of mocha, without types
const yaml = createRequire(path.resolve('package.json'))('js-yaml');

const file = path.resolve('.github/workflows/deploy.yml');

const CONDITION = `
  (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main') ||
  (github.event_name == 'workflow_run' &&
   vars.DEPLOY_ENABLED == 'true' &&
   github.event.workflow_run.conclusion == 'success' &&
   github.event.workflow_run.event == 'push' &&
   github.event.workflow_run.head_branch == 'main' &&
   github.event.workflow_run.head_repository.full_name == github.repository)
`;
const SECRETS = ['DEPLOY_SSH_KEY', 'DEPLOY_HOST', 'DEPLOY_PORT', 'DEPLOY_USER', 'DEPLOY_KNOWN_HOSTS'];
const SHA = 'a'.repeat(40);

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

describe('deploy workflow', () => {
  let text: string;
  let workflow: any;
  let job: any;
  let step: any;

  before(() => {
    text = fs.readFileSync(file, 'utf8');
    workflow = yaml.load(text);
    job = workflow.jobs.deploy;
    step = job.steps[0];
  });

  it('keeps the safety settings', () => {
    for (const wanted of [
      'cancel-in-progress: false',
      'environment: production',
      'permissions: {}',
      'StrictHostKeyChecking=yes',
      ...CONDITION.split('\n').map(line => line.trim()).filter(Boolean),
    ]) {
      assert.ok(text.includes(wanted), `missing: ${wanted}`);
    }
    for (const banned of ['actions/checkout', 'pull_request', 'ssh-keyscan', 'set -x', 'uses:']) {
      assert.ok(!text.includes(banned), `must not contain: ${banned}`);
    }
  });

  it('runs only after CI on main or by hand', () => {
    assert.deepEqual(workflow.on, {
      workflow_run: { workflows: ['CI'], types: ['completed'], branches: ['main'] },
      workflow_dispatch: null,
    });
    assert.deepEqual(workflow.permissions, {});
  });

  it('has one gated job that is never cancelled', () => {
    assert.deepEqual(Object.keys(workflow.jobs), ['deploy']);
    assert.equal(oneLine(job.if), oneLine(CONDITION));
    assert.equal(job.environment, 'production');
    assert.equal(job['timeout-minutes'], 45);
    // on the job, so a run whose condition is false cannot replace a waiting deploy
    assert.equal(workflow.concurrency, undefined);
    assert.deepEqual(job.concurrency, { group: 'deploy-production', 'cancel-in-progress': false });
  });

  it('passes the commit and secrets through env only, and deletes the key', () => {
    assert.equal(step.env.DEPLOY_SHA, '${{ github.event.workflow_run.head_sha || github.sha }}');
    for (const name of SECRETS) assert.equal(step.env[name], `\${{ secrets.${name} }}`);
    for (const each of job.steps) assert.ok(!each.run.includes('${{'), 'expression inside a script');
    for (const option of ['BatchMode=yes', 'IdentitiesOnly=yes', 'ServerAliveInterval=30']) {
      assert.ok(step.run.includes(option), `missing: ${option}`);
    }
    assert.equal(job.steps[1].if, 'always()');
  });

  describe('scripts', function () {
    this.timeout(20000);

    let temp: string;

    // records how ssh was called, then exits with $SSH_EXIT
    const sshStub = `#!/usr/bin/env bash
printf '%s\\n' "$@" >"$RUNNER_TEMP/ssh.args"
while [ $# -gt 0 ]; do
  case $1 in
    -i) cat "$2" >"$RUNNER_TEMP/seen.key"; stat -c %a "$2" >"$RUNNER_TEMP/seen.mode"; shift ;;
    UserKnownHostsFile=*) cat "\${1#*=}" >"$RUNNER_TEMP/seen.hosts" ;;
  esac
  shift
done
exit "\${SSH_EXIT:-0}"
`;

    beforeEach(() => {
      temp = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-workflow-'));
      fs.writeFileSync(path.join(temp, 'ssh'), sshStub, { mode: 0o755 });
    });

    afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));

    const read = (name: string) => fs.readFileSync(path.join(temp, name), 'utf8');

    function run(script: string, overrides: Record<string, string> = {}) {
      // the flags GitHub uses for a run step
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
        encoding: 'utf8',
        env: {
          PATH: `${temp}${path.delimiter}${process.env.PATH}`,
          RUNNER_TEMP: temp.replace(/\\/g, '/'),
          DEPLOY_SHA: SHA,
          DEPLOY_SSH_KEY: 'private-key-value',
          DEPLOY_HOST: 'host.example',
          DEPLOY_PORT: '2222',
          DEPLOY_USER: 'deployer',
          DEPLOY_KNOWN_HOSTS: '[host.example]:2222 ssh-ed25519 AAAA',
          ...overrides,
        },
      });
      if (result.error) throw result.error;
      return { code: result.status, output: result.stdout + result.stderr };
    }

    it('sends only the commit, to the pinned host, with a private key file', function () {
      const { code, output } = run(step.run);
      assert.equal(code, 0, output);
      const args = read('ssh.args').trim().split('\n');
      assert.deepEqual(args.slice(-2), ['deployer@host.example', SHA]);
      assert.equal(args[args.indexOf('-p') + 1], '2222');
      assert.ok(args.includes('StrictHostKeyChecking=yes'));
      assert.equal(read('seen.key'), 'private-key-value\n');
      assert.equal(read('seen.hosts'), '[host.example]:2222 ssh-ed25519 AAAA\n');
      if (process.platform !== 'win32') assert.equal(read('seen.mode').trim(), '600');
      assert.equal(output, '');
    });

    for (const [code, message] of [
      [10, /Refused/],
      [20, /Rolled back/],
      [30, /Rollback failed/],
      [255, /may still be running on the server.*Discord or the server log/],
      [1, /exit code 1/],
    ] as const) {
      it(`exits ${code} like ssh and explains it in one line`, () => {
        const result = run(step.run, { SSH_EXIT: String(code) });
        assert.equal(result.code, code);
        assert.match(result.output, message);
        assert.equal(result.output.trim().split('\n').length, 1, result.output);
      });
    }

    it('names every missing secret without printing the others', () => {
      const { code, output } = run(step.run, { DEPLOY_HOST: '', DEPLOY_KNOWN_HOSTS: '' });
      assert.equal(code, 1);
      assert.match(output, /DEPLOY_HOST DEPLOY_KNOWN_HOSTS/);
      assert.doesNotMatch(output, /private-key-value|deployer|2222|DEPLOY_PORT/);
      assert.ok(!fs.existsSync(path.join(temp, 'ssh.args')), 'ssh was called');
    });

    it('refuses anything but a full commit hash', () => {
      const { code } = run(step.run, { DEPLOY_SHA: 'main' });
      assert.equal(code, 1);
      assert.ok(!fs.existsSync(path.join(temp, 'ssh.args')), 'ssh was called');
    });

    it('deletes the key afterwards', () => {
      run(step.run, { SSH_EXIT: '20' });
      assert.ok(fs.existsSync(path.join(temp, 'deploy_key')));
      assert.equal(run(job.steps[1].run).code, 0);
      assert.ok(!fs.existsSync(path.join(temp, 'deploy_key')));
    });
  });
});
