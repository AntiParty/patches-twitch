# Automatic deploys

A push to `main` deploys to the server once the CI workflow passes. The server
checks that both apps stay healthy and returns to the previous commit if they do
not. The files involved are `.github/workflows/deploy.yml`, `deploy.sh` and
`scripts/deploy-run.sh`.

Do the setup in order, after the pull request that adds these files is merged.
This repository is public: do not put the server's address, account name or
folder in any file, issue or pull request.

Placeholders used in the commands:

- `<app folder>`: the folder on the server that holds the bot. `pm2 describe
  finalsrr-bot` shows it under `exec cwd`.
- `<user>`: the server account that runs PM2.
- `<server>`: the server's hostname or IP address.
- `<port>`: the SSH port, usually `22`.

## 1. Check the server

Log in as `<user>`. These commands change no files of yours (`git fetch` only
updates git's copy of GitHub).

```bash
cd <app folder>
git rev-parse --abbrev-ref HEAD                 # main
git status --porcelain --untracked-files=no     # prints nothing
git fetch origin main
git merge-base --is-ancestor HEAD origin/main && echo ok || echo "NOT on origin/main"
test -e data/.STANDBY && echo "standby server: deploys are refused" || echo ok
pm2 status                                      # lists finalsrr-server and finalsrr-bot
```

If `git status` lists `bun.lockb`, `bun install` changed it. Deploys are refused
until it is restored:

```bash
git restore bun.lockb
```

If it lists anything else, read `git diff` and keep what you need before
restoring. A deploy refuses to run over edited tracked files.

A deploy connects without loading your usual login setup, so `PATH` may not
include `node`, `npm` or `pm2`. Check from your own computer, which connects the
same way:

```bash
ssh -p <port> <user>@<server> 'command -v node npm pm2 flock setsid curl git; node --version'
```

All seven programs must be listed and Node must be version 24. If any are
missing, find their folder in a normal login with `command -v node`, and fix it
in step 3.

The server needs to accept SSH connections from GitHub's runners, whose addresses
change, so a firewall that only allows your own address will block deploys.

## 2. Update the server once by hand

Do this when no important stream is live: both apps restart and chat drops
briefly. Note the current commit first, in case you need to go back to it.

```bash
cd <app folder>
git rev-parse HEAD
git fetch origin main
git merge --ff-only origin/main
npm ci --include=dev
(cd frontend-react && npm ci --include=dev)
npm --prefix frontend-react run build
pm2 restart finalsrr-server finalsrr-bot
pm2 status
```

`npm ci` replaces the packages that `bun install` put there with the versions CI
tests.

If the apps do not come back, run `git reset --hard <the commit you noted>`, then
the two `npm ci` commands, the build and the restart again.

From this point the old `deploy-server.mjs` webhook can no longer deploy. It
still answers "Deployment started", but it sends no commit, so `deploy.sh`
refuses. A later pull request removes it.

## 3. Server settings

Only needed if step 1 showed a missing program, or PM2 uses a home folder other
than `~/.pm2`.

```bash
cd <app folder>
cp scripts/deploy-config.sh.example scripts/deploy-config.sh
nano scripts/deploy-config.sh
```

Set `PATH` to include the folders that hold `node`, `npm` and `pm2`, and
`PM2_HOME` to the folder of the PM2 that runs the apps. The file is ignored by
git. Do not put secrets in it. Check it from your own computer:

```bash
ssh -p <port> <user>@<server> 'cd <app folder> && . scripts/deploy-config.sh && command -v node npm pm2 && node --version && pm2 status'
```

### Check `.env` and health

The deploy also needs `BOT_CONTROL_SECRET` in `.env`, and reports to Discord only
if `ADMIN_LOG_WEBHOOK` is set there. Check both without printing them, on the
server:

```bash
cd <app folder>
for key in BOT_CONTROL_SECRET ADMIN_LOG_WEBHOOK; do
  [ -n "$(node scripts/deploy-status.mjs env $key < .env)" ] && echo "$key set" || echo "$key MISSING"
done
```

Then check that both health checks pass. Each command should print `ok`. A check
that is already failing before a deploy is skipped, and cannot cause a rollback.

```bash
curl -s http://127.0.0.1:3000/health | node scripts/deploy-status.mjs health web
printf 'x-bot-control-secret: %s\n' "$(node scripts/deploy-status.mjs env BOT_CONTROL_SECRET < .env)" |
  curl -s -H @- http://127.0.0.1:4000/health | node scripts/deploy-status.mjs health bot
```

## 4. Create the deploy key

A new key used for nothing else. On your own computer (on Windows use Git Bash),
in a folder that is not inside a git repository:

```bash
ssh-keygen -t ed25519 -f deploy_key -N "" -C github-actions-deploy
cat deploy_key.pub
```

On the server, add one line to `~/.ssh/authorized_keys`: the text below, followed
by the contents of `deploy_key.pub` in place of `ssh-ed25519 AAAA...`.

```
command="<app folder>/deploy.sh",restrict ssh-ed25519 AAAA... github-actions-deploy
```

This key can then only run `deploy.sh`: no shell, no file transfer, no port
forwarding.

### The server's host key

The workflow only connects to a server whose key it already knows. Read that key
on the server itself, not over the network:

```bash
cat /etc/ssh/ssh_host_ed25519_key.pub
```

Put the server's address in front of the first two fields. For port 22:

```
<server> ssh-ed25519 AAAA...
```

For any other port:

```
[<server>]:<port> ssh-ed25519 AAAA...
```

`<server>` must be written exactly as you will enter it in `DEPLOY_HOST`.

### Test the key

On your own computer, in the folder with `deploy_key`:

```bash
printf '%s\n' '<the known_hosts line>' > deploy_known_hosts
ssh -i deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile=deploy_known_hosts -p <port> <user>@<server> not-a-commit
```

It should print `Refused: expected a full commit SHA`. Nothing is deployed.

## 5. GitHub settings

In the repository on GitHub:

1. Settings, Environments, New environment, named `production`.
2. Under "Deployment branches and tags", choose "Selected branches and tags" and
   add `main` only. This is what keeps other branches away from the secrets, so
   do not skip it.
3. Add these environment secrets (not repository secrets):

| Secret | Value |
| --- | --- |
| `DEPLOY_SSH_KEY` | the whole of `deploy_key`, the private key |
| `DEPLOY_HOST` | `<server>` |
| `DEPLOY_PORT` | `<port>` |
| `DEPLOY_USER` | `<user>` |
| `DEPLOY_KNOWN_HOSTS` | the known_hosts line from step 4 |

With the GitHub CLI the private key does not need to go through the clipboard:

```bash
gh secret set DEPLOY_SSH_KEY --env production --repo AntiParty/patches-twitch < deploy_key
```

Once the secret is saved, delete the local copies. The private key should exist
only in GitHub.

```bash
rm deploy_key deploy_key.pub deploy_known_hosts
```

GitHub replaces secret values with `***` in logs, so a short user name or port
can blank out parts of unrelated words and numbers.

## 6. First run

In GitHub: Actions, Deploy, Run workflow, branch `main`. A run by hand works
while automatic deploys are still off.

After step 2 the server is already on the newest commit, so unless something was
merged since, expect `Nothing to do`. That shows the key, the host key and the
server checks work. It does not install, build or restart anything.

The first real deploy is the next change merged to `main`. While automatic
deploys are still off, wait for CI to pass on it, pick a quiet time, and run the
workflow by hand again. A run by hand does not check CI itself. When it ends with
`Deployed`, go to step 7.

## 7. Turn automatic deploys on

Settings, Secrets and variables, Actions, Variables, New repository variable:
`DEPLOY_ENABLED` with the value `true`. It must be a repository variable, not an
environment variable.

To turn them off, delete the variable or set it to `false`. This does not stop a
deploy that is already running, and runs by hand still work.

## What a deploy does

1. Refuses on a standby server, if an app is stopped or missing from PM2, if
   another deploy is running, if tracked files were edited, or if the commit is
   not on `origin/main`.
2. Moves the checkout to the commit, runs `npm ci` where a `package.json` or
   `package-lock.json` changed, builds the frontend and restarts both apps.
3. Waits up to 5 minutes for both apps to be healthy, then watches them for 3
   minutes.
4. On failure, returns to the previous commit.

One deploy runs at a time. If several commits arrive meanwhile, only the newest
waiting run is kept. Cancelling a run in GitHub does not stop the deploy on the
server.

**Database changes are not rolled back.** Migrations run when the apps start. If
a change renames or deletes data, turn `DEPLOY_ENABLED` off before merging it,
back up the database, and deploy by hand.

## Results

| Exit code | Meaning |
| --- | --- |
| 0 | Deployed, or nothing to do. |
| 1 | The workflow stopped before connecting, for example on a missing secret. |
| 10 | Refused. Nothing was changed. The line above says why. |
| 20 | The deploy failed and the server was rolled back. |
| 30 | The rollback failed too. See below. |
| 126, 127 | The server could not run `deploy.sh`. Check the path in `authorized_keys`. |
| 255 | Could not connect, or the connection was lost. The deploy may still be running: check Discord or the server log. |

Discord gets a message for a deploy that succeeds, rolls back or fails to roll
back, but not for a refusal or `Nothing to do`.

## Logs

On the server, in `<app folder>/logs/deploy/`. Each run has a `.log` file with the
full output and a `.status` file with the lines shown in GitHub, named by UTC time
and short commit. The newest 20 of each are kept.

```bash
cd <app folder>
less "$(ls logs/deploy/*.log | tail -n 1)"
```

The log can contain private details. Read it before sharing any part of it.

## Recovery after exit 30

The server may be on either commit, packages or the frontend build may be half
changed, and the apps may be down. `data/.deploy-in-progress` holds the last good
commit. Do not delete it.

```bash
cd <app folder>
less "$(ls logs/deploy/*.log | tail -n 1)"
cat data/.deploy-in-progress        # the last good commit
git rev-parse HEAD                  # where the server is now
pm2 status
```

Fix the cause shown in the log (for example a full disk or an `npm ci` that could
not download). If an app shows `stopped`, run `pm2 restart <name>`, or the next
deploy is refused.

The next deploy sees the marker, resumes from it, reinstalls all packages and
rolls back to that commit if it fails. There are two ways to start one:

- To return to the last good commit, on the server:

  ```bash
  ./deploy.sh "$(cat data/.deploy-in-progress)"
  ```

  If this says the commit is older than the server, the checkout never went back.
  Run `git reset --hard "$(cat data/.deploy-in-progress)"`, which discards edits
  to tracked files, then run the command again.

- To deploy a fix, merge it (or a revert) to `main`. If automatic deploys are
  off, run the workflow by hand after CI passes. Running it by hand before the
  fix is merged deploys the failing commit again.

## Moving to another server

Set up the new server with steps 1 to 4 (the public key line can be copied from
the old server's `authorized_keys`), then update `DEPLOY_HOST`, `DEPLOY_PORT`,
`DEPLOY_USER` and `DEPLOY_KNOWN_HOSTS`. See [VPS failover](vps-failover.md).
