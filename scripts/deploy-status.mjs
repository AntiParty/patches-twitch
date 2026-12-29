// Parses PM2, health and .env data for the deploy script. Input arrives on stdin,
// one line goes to stdout. Input may hold secrets, so it is never echoed in errors.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const stdin = () => {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
};

const parseJson = text => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

function pm2(app) {
  // PM2 can print log lines before the JSON list
  const list = stdin().split('\n').map(parseJson).findLast(Array.isArray) ?? [];
  const env = list.find(entry => entry?.name === app)?.pm2_env;
  return env ? `${env.status} ${env.restart_time}` : 'missing 0';
}

function health(target) {
  const report = parseJson(stdin());
  if (target === 'bot' && Array.isArray(report?.checks)) {
    if (report.checks.find(check => check?.name === 'bot')?.detail === 'starting') return 'starting';
  }
  return report?.status === 'ok' ? 'ok' : 'failing';
}

function env(key) {
  const values = parseEnv(stdin());
  return Object.hasOwn(values, key) ? values[key] : '';
}

const message = text =>
  JSON.stringify({ content: text, username: 'Deploy', allowed_mentions: { parse: [] } });

const commands = { pm2, health, env, message };
const [command, arg] = process.argv.slice(2);

if (!Object.hasOwn(commands, command ?? '') || arg === undefined || (command === 'health' && !['web', 'bot'].includes(arg))) {
  console.error('usage: deploy-status.mjs pm2 <app> | health web|bot | env <KEY> | message <text>');
  process.exitCode = 1;
} else {
  console.log(commands[command](arg));
}
