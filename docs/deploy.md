# Deploying

You start a deploy on the server. The script installs, builds and restarts the
bot, checks that both apps stay healthy, and returns to the previous commit if
they do not. The files involved are `deploy.sh` and `scripts/deploy-run.sh`.

This repository is public: do not put the server's address, account name or
folder in any file, issue or pull request.

`<app folder>` is the folder on the server that holds the bot. `pm2 describe
finalsrr-bot` shows it under `exec cwd`.

## Deploy

1. Merge or push the change to `main`.
2. Wait for CI to pass on that commit. The script does not check this.
3. On the server, as the account that runs PM2:

```bash
cd <app folder>
git fetch origin main && ./deploy.sh "$(git rev-parse origin/main)"
```

To make that one command, add this to `~/.bashrc` and log in again:

```bash
deploy-bot() { (cd <app folder> && git fetch -q origin main && ./deploy.sh "$(git rev-parse origin/main)"); }
```

Chat drops briefly while the bot restarts. Once started, a deploy keeps going if
you press Ctrl+C or lose the connection: check Discord or the log for the result.

## What a deploy does

1. Refuses on a standby server, if an app is stopped or missing from PM2, if
   another deploy is running, if tracked files were edited, or if the commit is
   not on `origin/main`.
2. Moves the checkout to the commit, runs `npm ci` where a `package.json` or
   `package-lock.json` changed, builds the frontend and restarts both apps.
3. Waits up to 5 minutes for both apps to be healthy, then watches them for 3
   minutes. A check that was already failing before the deploy is skipped, and
   cannot cause a rollback.
4. On failure, returns to the previous commit.

**Database changes are not rolled back.** Migrations run when the apps start. If
a change renames or deletes data, back up the database before deploying it.

## Results

| Exit code | Meaning |
| --- | --- |
| 0 | Deployed, or nothing to do. |
| 10 | Refused. Nothing was changed. The line above says why. |
| 20 | The deploy failed and the server was rolled back. |
| 30 | The rollback failed too. See below. |

Discord gets a message for a deploy that succeeds, rolls back or fails to roll
back, but not for a refusal or `Nothing to do`.

## Logs

In `<app folder>/logs/deploy/`. Each run has a `.log` file with the full output
and a `.status` file with the lines shown on screen, named by UTC time and short
commit. The newest 20 of each are kept.

```bash
cd <app folder>
less "$(ls logs/deploy/*.log | tail -n 1)"
```

The log can contain private details. Read it before sharing any part of it.

## If tracked files were edited

Running `bun install` or `npm install` on the server can change `bun.lockb`,
`package.json` or `package-lock.json`, and deploys are then refused. Read `git
diff`, keep what you need, then restore the files:

```bash
git restore bun.lockb package.json package-lock.json frontend-react/package-lock.json
```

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

- To return to the last good commit:

  ```bash
  ./deploy.sh "$(cat data/.deploy-in-progress)"
  ```

  If this says the commit is older than the server, the checkout never went back.
  Run `git reset --hard "$(cat data/.deploy-in-progress)"`, which discards edits
  to tracked files, then run the command again.

- To deploy a fix, merge it (or a revert) to `main` and deploy as usual.

## Setting up another server

The server needs `git`, `node`, `npm`, `pm2`, `bun`, `curl`, `flock` and `setsid`,
a clean checkout of `main`, and both apps in PM2 as `finalsrr-server` and
`finalsrr-bot`. `.env` needs `BOT_CONTROL_SECRET`, and `ADMIN_LOG_WEBHOOK` for the
Discord messages.

If `node`, `npm` or `pm2` are not on `PATH`, or PM2 uses a home folder other than
`~/.pm2`, copy `scripts/deploy-config.sh.example` to `scripts/deploy-config.sh`
and set them there. The file is ignored by git. Do not put secrets in it.
