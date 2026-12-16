// Bridges a local .env file to Forge, which does not read .env files itself.
//   node scripts/forge-env.mjs push [environment]   forge variables set KEY VALUE for each entry (default: development)
//   node scripts/forge-env.mjs tunnel                forge tunnel, with each entry exported as FORGE_USER_VAR_KEY
// Entries with an empty value or a <PLACEHOLDER> value are skipped.
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const file = new URL('../.env', import.meta.url);
if (!existsSync(file)) {
  console.error('No .env file. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const vars = {};
for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (!m || line.trim().startsWith('#')) continue;
  const value = m[2].replace(/^["']|["']$/g, '');
  if (value && !/^<.*>$/.test(value)) vars[m[1]] = value;
}

const forge = (args, env = process.env) =>
  spawnSync('forge', args, { stdio: 'inherit', shell: process.platform === 'win32', env }).status ?? 1;

const [cmd, environment = 'development'] = process.argv.slice(2);
if (cmd === 'push') {
  if (!Object.keys(vars).length) console.warn('Nothing to push: every value in .env is empty or a placeholder.');
  for (const [k, v] of Object.entries(vars)) {
    console.log(`forge variables set ${k} (${environment})`);
    if (forge(['variables', 'set', '-e', environment, k, v]) !== 0) process.exit(1);
  }
  console.log('Done. Run "npm run deploy" so the deployed app picks up the new values.');
} else if (cmd === 'tunnel') {
  const env = { ...process.env };
  for (const [k, v] of Object.entries(vars)) env[`FORGE_USER_VAR_${k}`] = v;
  process.exit(forge(['tunnel'], env));
} else {
  console.error('Usage: node scripts/forge-env.mjs push [environment] | tunnel');
  process.exit(1);
}
