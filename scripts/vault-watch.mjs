#!/usr/bin/env node
// @ai
//
// scripts/vault-watch.mjs — see a token that the owner saved in 1Password, and finish the item.
// ---------------------------------------------------------------------------
// Owner decision 2026-12-20 ("Yes, add it", #1864). An owner item can wait for a token.
// The owner saves the token in 1Password and does nothing more. This check sees it, adds the
// name to the map that every script loads, and closes the item, or gives it to a session when
// agent work follows. The close sends the resolved email (scripts/resolved-email.mjs).
//
//   node scripts/vault-watch.mjs run --state-dir=<folder> [--dry-run]
//
// WHO RUNS IT. The live Dispatcher on the Mac, every 10 minutes (vaultWatchStep in
// scripts/lib/dispatcher-live.mjs). GitHub cannot read 1Password. With no open item that waits
// for a field, a run makes one GitHub read and no 1Password request.
//
// WHAT IT READS. 1Password as the read-only service account (op-auto: no Touch ID, no prompt),
// one request for each vault item. It compares a value with a keyed hash in
// <state-dir>/vault-looks.json (mode 600). It never prints, posts or stores a value.
//
// WHAT IT WRITES. The line `NAME=op://…` in the vault map (~/.config/qariah/env.op): a
// reference, never a value. It then loads the whole map once; when that fails, it puts the old
// map back, because a bad line breaks each vault load. Then the close, or the comment that the
// Dispatcher gives to a session.
//
// Shadow mode and --dry-run write nothing. Exit 0 = done (also "nothing waits"), 1 = GitHub,
// 1Password or the map failed (the Dispatcher tries again), 2 = usage error.
//
// The rules: scripts/lib/vault-watch.mjs (tests: scripts/__tests__/vault-watch.test.mjs).

import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {
  chmodSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseEnvOp, readVault} from './env-drift.mjs';
import {autoCloseNote} from './lib/auto-close.mjs';
import {vaultCli, vaultMapPath} from './lib/env.mjs';
import {botLogin} from './lib/gh-identity.mjs';
import {LABEL} from './lib/owner-queue.mjs';
import {ownerOf} from './lib/owner-replies.mjs';
import {redactSecrets} from './lib/redact.mjs';
import {
  GH_REPO,
  closeIssue,
  commentOnIssue,
  ghApi,
  isShadowRun,
  listIssues,
} from './lib/triage-common.mjs';
import {
  VAULT_ITEM,
  fingerprint,
  hasVaultComment,
  planLook,
  savedLine,
  vaultComment,
  waitingItems,
  withNames,
} from './lib/vault-watch.mjs';

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const why = e =>
  redactSecrets(String((e && (e.stderr || e.message)) || e))
    .split('\n')
    .find(Boolean) || 'no message';

const defaults = {
  issues: () => listIssues({state: 'open', labels: LABEL, limit: 500}),
  comments: n =>
    ghApi(`repos/${GH_REPO}/issues/${n}/comments`, {
      query: {per_page: 100},
      paginate: true,
    }),
  close: (n, comment) => closeIssue(n, {reason: 'completed', comment}),
  comment: commentOnIssue,
  // {refs: name → op://…} → {vault, errors}
  vault: refs => {
    const op = vaultCli();
    if (!op) throw new Error('no op-auto on this Mac');
    return readVault(refs, {op});
  },
  // Load the whole map, as every script does. It throws when one line does not resolve.
  loadMap: path =>
    execFileSync(vaultCli(), ['run', `--env-file=${path}`, '--', 'true'], {
      stdio: ['ignore', 'ignore', 'pipe'],
      encoding: 'utf8',
      timeout: 60_000,
    }),
  mapPath: vaultMapPath,
  trusted: () =>
    new Set(
      [ownerOf(GH_REPO), botLogin()].filter(Boolean).map(s => s.toLowerCase()),
    ),
  now: Date.now,
  log: l => console.log(l),
  shadow: isShadowRun,
};

function replaceFile(path, text, mode) {
  writeFileSync(`${path}.new`, text, {mode});
  chmodSync(`${path}.new`, mode);
  renameSync(`${path}.new`, path);
}

/** Add the names to the map and load it; put the old map back when it does not load. */
function wire(names, deps) {
  const path = deps.mapPath();
  const old = readFileSync(path, 'utf8');
  const text = withNames(old, names);
  if (text === old) return false;
  const mode = statSync(path).mode & 0o777;
  replaceFile(path, text, mode);
  try {
    deps.loadMap(path);
  } catch (e) {
    replaceFile(path, old, mode);
    throw new Error(
      `the map did not load with the new line, so the old map is back: ${why(
        e,
      )}`,
    );
  }
  return true;
}

function readState(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
}

export async function run({stateDir, dry = false}, over = {}) {
  const deps = {...defaults, ...over};
  const file = join(stateDir, 'vault-looks.json');
  const state = readState(file);
  const salt = state.salt || randomBytes(24).toString('hex');
  const before = state.items || {};
  const items = {};
  const save = () => {
    if (!dry) replaceFile(file, JSON.stringify({salt, items}) + '\n', 0o600);
  };

  const waiting = waitingItems(deps.issues(), {trusted: deps.trusted()});
  const todo = waiting.filter(w => !(before[w.key] && before[w.key].done));
  for (const w of waiting) if (before[w.key]) items[w.key] = before[w.key];
  if (!todo.length) {
    if (Object.keys(before).length !== Object.keys(items).length) save();
    return 0;
  }

  const map = parseEnvOp(readFileSync(deps.mapPath(), 'utf8'));
  const mapped = new Set(Object.keys(map));
  const refs = {};
  for (const w of todo)
    for (const n of w.names) refs[n] = map[n] || `${VAULT_ITEM}/${n}`;
  const {vault, errors} = deps.vault(refs);
  if (errors.length)
    throw new Error(`1Password did not answer: ${why(errors[0])}`);
  const prints = {};
  for (const [n, v] of Object.entries(vault)) prints[n] = fingerprint(v, salt);

  let failed = 0;
  for (const w of todo) {
    const now = deps.now();
    const prev = before[w.key];
    const plan = planLook(w, {prints, mapped, prev, now});
    const {action, saved} = plan;
    if (!prev || action !== 'wait')
      deps.log(
        `vault-watch: #${w.number} ${dry ? 'DRY RUN ' : ''}${action} — ${
          plan.why
        }`,
      );
    items[w.key] = plan.record;
    if (dry || (action !== 'close' && action !== 'session')) continue;
    try {
      if (wire(saved, deps))
        deps.log(`vault-watch: the map has ${saved.join(', ')} now`);
      const at = iso(now);
      if (action === 'close')
        deps.close(
          w.number,
          autoCloseNote({
            rule: 'vault-saved',
            checked: savedLine(saved),
            evidence: saved.map(n => `\`${refs[n]}\``),
            at,
            by: 'scripts/vault-watch.mjs',
          }),
        );
      else if (!hasVaultComment(deps.comments(w.number), w.issue))
        deps.comment(w.number, vaultComment({names: saved, at}));
      items[w.key] = {...plan.record, done: at};
    } catch (e) {
      failed++;
      deps.log(`vault-watch: #${w.number} FAILED: ${why(e)}`);
    }
    save();
  }
  save();
  return failed ? 1 : 0;
}

export async function main(argv = process.argv.slice(2), over = {}) {
  const deps = {...defaults, ...over};
  const dir = (argv.find(a => a.startsWith('--state-dir=')) || '').slice(12);
  const bad = argv.filter(
    a => a !== 'run' && a !== '--dry-run' && !a.startsWith('--state-dir='),
  );
  if (!argv.includes('run') || !dir || bad.length) {
    console.error(
      'usage: node scripts/vault-watch.mjs run --state-dir=<folder> [--dry-run]',
    );
    return 2;
  }
  try {
    return await run(
      {stateDir: dir, dry: argv.includes('--dry-run') || deps.shadow()},
      over,
    );
  } catch (e) {
    deps.log(`vault-watch: ERROR ${why(e)}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href)
  main().then(c => process.exit(c));
