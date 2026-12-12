#!/usr/bin/env node
// @ai
//
// scripts/__tests__/dispatcher-live.test.mjs
// ------------------------------------------
// The live Dispatcher (rollout step 2): scripts/lib/dispatcher-live.mjs, the live parts
// of scripts/dispatcher-shadow.mjs, the bot identity (scripts/lib/gh-identity.mjs), and
// the --live switch of the installer and the launcher. No GitHub call, no `claude` call.
//
// Run:  node --test scripts/__tests__/dispatcher-live.test.mjs

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createVerify, generateKeyPairSync} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  HEARTBEAT_STALE_MS,
  deliverAll,
  heartbeatAge,
  heartbeatAt,
  heartbeatBody,
  jobFailure,
  liveRowsFor,
  openGroups,
  planGroup,
  postHeartbeat,
  promotionStep,
  resolveTarget,
  startClaude,
  trustedPending,
} from '../lib/dispatcher-live.mjs';
import {
  appJwt,
  botConfig,
  ghEnvFor,
  installationToken,
  resetIdentityCache,
} from '../lib/gh-identity.mjs';
import {
  checkHeartbeat,
  cycle,
  dispatchId,
  liveStatus,
  readLedger,
  appendLedger,
} from '../dispatcher-shadow.mjs';
import {
  DISPATCH_RE,
  dispatchMarker,
  pendingAnswers,
} from '../lib/owner-queue.mjs';

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'dispatcher-live-')));
const OWNER = 'owner-login';
const BOT = 'qariah-bot[bot]';
const S = 'local_9bb21bbe-bbe8-4fbb-8d9c-9d97ba99a4dd';
const CLI = '336a8a59-cd0f-4728-a7b2-3d969ac52a66';
const MIN = 60000;
const T0 = Date.parse('2026-12-09T12:00:00Z');

function withDir(fn) {
  const d = tmp();
  try {
    return fn(d);
  } finally {
    rmSync(d, {recursive: true, force: true});
  }
}

const entry = (n, answers, {author = OWNER, target = S} = {}) => ({
  number: n,
  title: `item ${n}`,
  url: `https://example.invalid/${n}`,
  session: S,
  author,
  target,
  answers: answers.map(([id, by = OWNER]) => ({
    id,
    by: 'owner',
    author: by,
    at: '2026-12-09T11:00:00Z',
    text: 'yes',
  })),
  ids: answers.map(a => a[0]).join(','),
});

/**
 * A fake world: the `claude` CLI and the node scripts. `claude` behaves as
 * `world.claude` says: 'ok' (a job that runs), 'login' (the job reports an expired
 * login), 'exit' (the CLI exits 1).
 */
function fakeWorld({claude = 'ok', alive = false, archived = false, dir} = {}) {
  const world = {claude, calls: [], ledger: [], logs: []};
  const run = (cmd, args) => {
    world.calls.push([cmd, ...args]);
    if (cmd === 'claude') {
      if (args[0] === '--bg') {
        if (world.claude === 'exit')
          return {status: 1, stdout: '', stderr: 'usage limit reached'};
        return {
          status: 0,
          stdout: `backgrounded · ${CLI.slice(0, 8)}\n`,
          stderr: '',
        };
      }
      if (args[0] === 'agents')
        return {
          status: 0,
          stdout: JSON.stringify([{id: CLI.slice(0, 8), sessionId: CLI}]),
          stderr: '',
        };
      if (args[0] === 'logs')
        return {
          status: 0,
          stdout:
            world.claude === 'login'
              ? '❯ the owner says: watch the usage limit\n⏺ Login expired · Please run /login\n'
              : '❯ the owner says: watch the usage limit\n⏺ On it.\n',
          stderr: '',
        };
      return {status: 0, stdout: '', stderr: ''};
    }
    const script = args[0].split('/').pop();
    if (script === 'dispatcher.mjs' && args[1] === 'message')
      return {status: 0, stdout: `TEXT ${args.slice(2).join(' ')}`, stderr: ''};
    if (script === 'dispatcher.mjs' && args[1] === 'mark')
      return {status: world.markFails ? 1 : 0, stdout: 'ok', stderr: 'down'};
    if (script === 'owner-queue.mjs')
      return {status: 0, stdout: '✓ filed #900 url\n#900\n', stderr: ''};
    if (script === 'owner-reply.mjs')
      return {status: world.promotion ?? 3, stdout: '{}', stderr: ''};
    return {status: 2, stdout: '', stderr: 'unknown'};
  };
  world.deps = {
    run,
    now: () => world.now,
    log: l => world.logs.push(l),
    append: rows => world.ledger.push(...rows),
    scriptsDir: '/scripts',
    treeDir: '/tree',
    repoDir: '/repo',
    stateDir: dir,
    resolve: () =>
      alive
        ? {alive: true, uuid: CLI, cwd: '/repo', archived}
        : {alive: false, why: 'no desktop session file'},
  };
  world.now = T0;
  world.cycle = (pending = null) => {
    if (pending) {
      const {keep, ignored} = trustedPending(pending, {owner: OWNER, bot: BOT});
      world.ledger.push(
        ...liveRowsFor({
          ledger: world.ledger,
          keep,
          ignored,
          dispatchId,
          now: world.now,
        }),
      );
    }
    deliverAll(() => world.ledger, world.deps);
  };
  world.starts = () =>
    world.calls.filter(c => c[0] === 'claude' && c[1] === '--bg');
  world.script = (name, sub) =>
    world.calls.filter(
      c => String(c[1]).endsWith(`/${name}`) && (!sub || c[2] === sub),
    );
  return world;
}

// ---------------------------------------------------------------------------
// Trust.

test('trust: only the owner answers count; an item that a stranger filed starts nothing', () => {
  const {keep, ignored} = trustedPending(
    [
      entry(1, [[11], [12, 'someone-else']]),
      entry(2, [[21]], {author: 'stranger'}),
      entry(3, [[31]], {author: BOT}),
    ],
    {owner: OWNER, bot: BOT},
  );
  assert.deepEqual(
    keep.map(k => [k.number, k.answers.map(a => a.id)]),
    [
      [1, [11]],
      [3, [31]],
    ],
  );
  assert.deepEqual(
    ignored.map(i => i.comment),
    [12, 21],
  );
});

test('pendingAnswers gives the author of each answer', () => {
  const {pending} = pendingAnswers(
    [{id: 5, body: 'yes, go', user: {login: OWNER}}],
    {owner: OWNER},
  );
  assert.equal(pending[0].author, OWNER);
});

test('a dispatch marker may name a CLI session (cli_<uuid>)', () => {
  const body = dispatchMarker({
    ids: [11],
    session: S,
    mode: 'new-session',
    to: `cli_${CLI}`,
    at: '2026-12-09T12:00:00Z',
  });
  assert.equal(body.match(DISPATCH_RE)[4], `cli_${CLI}`);
  assert.throws(() =>
    dispatchMarker({ids: [11], session: S, mode: 'delivered', to: 'cli_x'}),
  );
});

// ---------------------------------------------------------------------------
// The deliveries.

test('a task filed twice starts one session', () =>
  withDir(dir => {
    const w = fakeWorld({dir});
    w.markFails = true; // The marker fails, so GitHub still shows the answer.
    const pending = [entry(7, [[70], [70]])];
    w.cycle(pending);
    w.now += 2 * MIN;
    w.cycle(pending);
    w.now += 2 * MIN;
    w.cycle(pending);
    assert.equal(w.starts().length, 1, 'one start');
    assert.equal(
      w.ledger.filter(r => r.source === 'live').length,
      1,
      'one ledger row',
    );
    assert.equal(
      w.script('dispatcher.mjs', 'mark').length,
      3,
      'the marker is retried',
    );
    w.markFails = false;
    w.now += 2 * MIN;
    w.cycle(pending);
    assert.equal(w.starts().length, 1);
    assert.deepEqual(openGroups(w.ledger), []);
    const mark = w.script('dispatcher.mjs', 'mark').pop();
    assert.ok(mark.includes('--mode=new-session'));
    assert.ok(mark.includes(`--to=cli_${CLI}`));
    assert.ok(mark.includes('--ids=70'));
  }));

test('an alive session: `claude --bg --resume <CLI id>`, then the marker', () =>
  withDir(dir => {
    const w = fakeWorld({dir, alive: true, archived: true});
    w.cycle([entry(8, [[80]])]);
    const [start] = w.starts();
    assert.deepEqual(start.slice(1, 4), ['--bg', '--resume', CLI]);
    assert.match(start[4], /^TEXT 8 --mode=resumed --ids=80/);
    const mark = w.script('dispatcher.mjs', 'mark')[0];
    assert.ok(mark.includes('--mode=resumed') && mark.includes(`--to=${S}`));
  }));

test('retry at 15 and 30 minutes to the same target, then one incident', () =>
  withDir(dir => {
    const w = fakeWorld({dir, alive: true, claude: 'login'});
    const pending = [entry(9, [[90]])];
    w.cycle(pending); // try 1
    w.now = T0 + 10 * MIN;
    w.cycle(pending); // waits
    assert.equal(w.starts().length, 1);
    assert.equal(
      planGroup(openGroups(w.ledger)[0], w.ledger, w.now).action,
      'wait',
    );
    w.now = T0 + 15 * MIN;
    w.cycle(pending); // try 2
    w.now = T0 + 29 * MIN;
    w.cycle(pending);
    w.now = T0 + 30 * MIN;
    w.cycle(pending); // try 3
    assert.equal(w.starts().length, 3);
    assert.ok(
      w.starts().every(s => s[3] === CLI),
      'the same target each time',
    );
    assert.equal(w.script('owner-queue.mjs').length, 0, 'no incident yet');
    w.now = T0 + 32 * MIN;
    w.cycle(pending); // the incident
    w.now = T0 + 60 * MIN;
    w.cycle(pending);
    const asks = w.script('owner-queue.mjs');
    assert.equal(asks.length, 1, 'one incident');
    assert.ok(asks[0].includes('--key=dispatch-failed-9'));
    assert.ok(asks[0].includes('--priority=P1'));
    assert.equal(w.script('dispatcher.mjs', 'mark').length, 0, 'no marker');
    assert.equal(w.starts().length, 3, 'no fourth try');
    // Each failed job was stopped and removed.
    assert.equal(w.calls.filter(c => c[1] === 'rm').length, 3);
  }));

test('a start that fails falls back to an owner item, and never marks it delivered', () =>
  withDir(dir => {
    const w = fakeWorld({dir, claude: 'login'});
    const pending = [entry(10, [[100]])];
    w.cycle(pending);
    assert.equal(w.starts().length, 1);
    const asks = w.script('owner-queue.mjs');
    assert.equal(asks.length, 1);
    assert.ok(asks[0].includes('--key=dispatch-10'));
    const marks = w.script('dispatcher.mjs', 'mark');
    assert.equal(marks.length, 1);
    assert.ok(marks[0].includes('--mode=owner-item'));
    assert.ok(marks[0].includes('--to=#900'));
    assert.ok(
      !w.calls.some(c => c.includes('--mode=new-session') && c[2] === 'mark'),
      'no new-session marker',
    );
    // The usage limit ends; nothing starts again for this item.
    w.claude = 'ok';
    w.now += 20 * MIN;
    w.cycle(pending);
    assert.equal(w.starts().length, 1);
  }));

test('a CLI that exits 1 (the usage limit) also falls back, with no job to remove', () =>
  withDir(dir => {
    const w = fakeWorld({dir, claude: 'exit'});
    w.cycle([entry(11, [[110]])]);
    assert.equal(w.script('owner-queue.mjs').length, 1);
    assert.equal(w.calls.filter(c => c[1] === 'rm').length, 0);
  }));

test('a restart picks up the waiting task from the ledger file', () =>
  withDir(dir => {
    const file = join(dir, 'ledger.ndjson');
    // Process 1 started the session and died before the marker.
    const w1 = fakeWorld({dir});
    w1.deps.append = rows => appendLedger(file, rows);
    const {keep} = trustedPending([entry(12, [[120]])], {owner: OWNER});
    appendLedger(
      file,
      liveRowsFor({ledger: [], keep, ignored: [], dispatchId, now: T0}),
    );
    w1.markFails = true;
    deliverAll(() => readLedger(file), w1.deps);
    assert.equal(w1.starts().length, 1);
    // Process 2 (after a reboot, a 304 poll): the marker only, no second start.
    const w2 = fakeWorld({dir});
    w2.deps.append = rows => appendLedger(file, rows);
    w2.now = T0 + 4 * MIN;
    deliverAll(() => readLedger(file), w2.deps);
    assert.equal(w2.starts().length, 0);
    assert.equal(w2.script('dispatcher.mjs', 'mark').length, 1);
    assert.deepEqual(openGroups(readLedger(file)), []);
  }));

test('a restart after a start with no result never starts a second session', () =>
  withDir(dir => {
    const w = fakeWorld({dir});
    const {keep} = trustedPending([entry(13, [[130]])], {owner: OWNER});
    w.ledger.push(
      ...liveRowsFor({ledger: [], keep, ignored: [], dispatchId, now: T0}),
    );
    const g = openGroups(w.ledger)[0];
    w.ledger.push({
      id: g.ids[0],
      ids: g.ids,
      issue: 13,
      event: 'attempt',
      try: 1,
      mode: 'new-session',
      at: new Date(T0).toISOString(),
    });
    w.now = T0 + 16 * MIN;
    w.cycle();
    assert.equal(w.starts().length, 0);
    assert.ok(w.script('owner-queue.mjs')[0].includes('--key=dispatch-13'));
  }));

test('a full read closes an item that another run marked', () => {
  const {keep} = trustedPending([entry(14, [[140]])], {owner: OWNER});
  const ledger = liveRowsFor({
    ledger: [],
    keep,
    ignored: [],
    dispatchId,
    now: T0,
  });
  const rows = liveRowsFor({
    ledger,
    keep: [],
    ignored: [],
    dispatchId,
    now: T0,
  });
  assert.equal(rows[0].event, 'closed');
  assert.deepEqual(openGroups([...ledger, ...rows]), []);
});

test('the public-beta trigger: every 30 minutes; due starts the Promoter, a failed start files an item', () =>
  withDir(dir => {
    const w = fakeWorld({dir});
    assert.equal(promotionStep(w.deps), 'not-due');
    assert.equal(promotionStep(w.deps), 'skip');
    w.now += 31 * MIN;
    w.promotion = 0;
    assert.equal(promotionStep(w.deps), 'started');
    assert.match(w.starts()[0][2], /qariah-promoter/);
    w.now += 31 * MIN;
    w.claude = 'login';
    assert.equal(promotionStep(w.deps), 'owner-item');
    assert.ok(w.script('owner-queue.mjs')[0].includes('--key=promoter-due'));
  }));

test('one live cycle end to end: a 200 poll, one start, the marker, the heartbeat comment', () =>
  withDir(dir => {
    const w = fakeWorld({dir});
    writeFileSync(join(dir, 'ledger.ndjson'), '');
    const issue = {
      number: 21,
      title: 'Q',
      body: `- session: ${S}\n`,
      labels: [],
      html_url: 'u',
      user: {login: 'omar-zarka'},
      updated_at: new Date(T0).toISOString(),
    };
    const ghCalls = [];
    const api = (path, o = {}) => {
      ghCalls.push([o.method || 'GET', path]);
      if (path.includes('/issues/21/comments'))
        return [
          {
            id: 2101,
            body: 'go ahead',
            user: {login: 'omar-zarka'},
            created_at: '2026-12-09T11:00:00Z',
          },
        ];
      if (path.endsWith('/issues/510/comments') && !o.method) return [];
      if (o.method === 'POST') return {id: 9, node_id: 'IC_9'};
      return {};
    };
    const deps = {
      ...w.deps,
      api,
      append: rows => appendLedger(join(dir, 'ledger.ndjson'), rows),
      getRun: () =>
        `HTTP/2.0 200 OK\r\netag: "e1"\r\n\r\n${JSON.stringify([issue])}`,
    };
    const log = console.log;
    console.log = () => {};
    try {
      cycle({
        env: {QARIAH_DISPATCHER_STATE_DIR: dir},
        now: () => T0,
        live: true,
        deps,
      });
      cycle({
        env: {QARIAH_DISPATCHER_STATE_DIR: dir},
        now: () => T0 + 2 * MIN,
        live: true,
        deps,
      });
    } finally {
      console.log = log;
    }
    assert.equal(w.starts().length, 1, 'one start over two cycles');
    assert.equal(w.script('dispatcher.mjs', 'mark').length, 1);
    assert.deepEqual(openGroups(readLedger(join(dir, 'ledger.ndjson'))), []);
    const hb = JSON.parse(readFileSync(join(dir, 'heartbeat.json'), 'utf8'));
    assert.equal(hb.mode, 'live');
    assert.equal(
      ghCalls.filter(c => c[0] === 'POST' && c[1].endsWith('/510/comments'))
        .length,
      1,
      'one heartbeat comment',
    );
  }));

// ---------------------------------------------------------------------------
// The CLI and the target.

test('jobFailure: an error of the session counts; the owner words in the prompt do not', () => {
  assert.equal(jobFailure('❯ watch the usage limit\n⏺ On it.'), '');
  assert.equal(
    jobFailure('\x1b[2m❯ hi\x1b[0m ⏺ Login expired · Please run /login ✻ done'),
    'Login expired',
  );
  assert.equal(jobFailure('Not logged in · Run /login'), 'not logged in');
});

test('startClaude: no job id is a failure; a copy is reported', () => {
  const calls = [];
  const deps = {
    run: (cmd, args) => {
      calls.push(args);
      if (args[0] === '--bg')
        return {
          status: 0,
          stdout:
            'note: started a copy of that conversation as 336a8a59.\nbackgrounded · 336a8a59',
          stderr: '',
        };
      if (args[0] === 'agents')
        return {
          status: 0,
          stdout: JSON.stringify([{id: '336a8a59', sessionId: CLI}]),
        };
      return {status: 0, stdout: '⏺ ok', stderr: ''};
    },
  };
  const r = startClaude({resume: CLI, cwd: '/repo', prompt: 'p'}, deps);
  assert.deepEqual(r, {ok: true, job: '336a8a59', sessionId: CLI, copy: true});
  const bad = startClaude(
    {cwd: '/repo', prompt: 'p'},
    {run: () => ({status: 0, stdout: 'Workspace not trusted', stderr: ''})},
  );
  assert.equal(bad.ok, false);
});

test('resolveTarget: a desktop session maps to its CLI id; no transcript is gone', () =>
  withDir(dir => {
    const sessionsDir = join(dir, 'sessions', 'a', 'b');
    const projectsDir = join(dir, 'projects');
    mkdirSync(sessionsDir, {recursive: true});
    mkdirSync(join(projectsDir, '-repo'), {recursive: true});
    writeFileSync(
      join(sessionsDir, `${S}.json`),
      JSON.stringify({cliSessionId: CLI, cwd: '/repo', isArchived: true}),
    );
    const o = {sessionsDir: join(dir, 'sessions'), projectsDir, repoDir: '/r'};
    assert.equal(resolveTarget(S, o).alive, false, 'no transcript yet');
    writeFileSync(join(projectsDir, '-repo', `${CLI}.jsonl`), '{}\n');
    assert.deepEqual(resolveTarget(S, o), {
      alive: true,
      uuid: CLI,
      cwd: '/repo',
      archived: true,
    });
    assert.equal(resolveTarget(`cli_${CLI}`, o).alive, true);
    assert.equal(
      resolveTarget('local_00000000-0000-4000-8000-000000000000', o).alive,
      false,
    );
  }));

// ---------------------------------------------------------------------------
// The heartbeat.

const trusted = new Set([OWNER, BOT]);

test('heartbeat comment: one PATCH every 10 minutes; created and pinned once', () =>
  withDir(dir => {
    const calls = [];
    const api = (path, o = {}) => {
      calls.push([o.method || 'GET', path]);
      if (path.endsWith('/issues/510/comments') && !o.method) return [];
      if (o.method === 'POST' && path.endsWith('/comments'))
        return {id: 555, node_id: 'IC_x'};
      return {};
    };
    const beat = {
      at: '2026-12-09T12:00:00Z',
      cycle: 1,
      pending: 0,
      status: 'ok',
    };
    const o = {beat, stateDir: dir, api, repo: 'o/r', trusted, log: () => {}};
    assert.equal(postHeartbeat({...o, now: T0}), 'created');
    assert.ok(
      calls.some(c => c[1] === 'graphql'),
      'pinned',
    );
    assert.equal(postHeartbeat({...o, now: T0 + 5 * MIN}), 'skip');
    calls.length = 0;
    assert.equal(postHeartbeat({...o, now: T0 + 10 * MIN}), 'edited');
    assert.deepEqual(calls, [['PATCH', 'repos/o/r/issues/comments/555']]);
    assert.equal(heartbeatAt(heartbeatBody(beat)), Date.parse(beat.at));
  }));

test('heartbeat age: fresh is OK; over 70 minutes or none files one incident', () =>
  withDir(dir => {
    const at = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const comment = (ms, login = BOT) => ({
      issue_url: 'https://api.github.com/repos/o/r/issues/510',
      user: {login},
      body: heartbeatBody({at: at(ms), cycle: 1, pending: 0, status: 'ok'}),
    });
    const ageOf = rows =>
      heartbeatAge({api: () => rows, repo: 'o/r', trusted, now: T0});
    assert.equal(ageOf([comment(T0 - 12 * MIN)]).ok, true);
    assert.equal(ageOf([comment(T0 - HEARTBEAT_STALE_MS - MIN)]).ok, false);
    assert.equal(ageOf([comment(T0 - MIN, 'stranger')]).ok, false);
    assert.equal(ageOf([]).ok, false);

    const w = fakeWorld({dir});
    const deps = {...w.deps, api: () => []};
    const log = console.log;
    console.log = () => {};
    let code;
    try {
      code = checkHeartbeat({env: {}, now: () => T0, deps});
    } finally {
      console.log = log;
    }
    assert.equal(code, 1);
    const asks = w.script('owner-queue.mjs');
    assert.equal(asks.length, 1);
    assert.ok(asks[0].includes('--key=dispatcher-heartbeat'));
  }));

// ---------------------------------------------------------------------------
// The bot identity.

test('identity: the owner gh login with no bot settings; the bot token for a write when set', () => {
  resetIdentityCache();
  const none = {PATH: '/bin'};
  assert.equal(botConfig(none), null);
  assert.equal(
    ghEnvFor({write: true, repo: 'o/r', env: none}).identity,
    'owner',
  );
  assert.equal(ghEnvFor({write: true, repo: 'o/r', env: none}).env, none);
  const set = {
    QARIAH_BOT_APP_ID: '42',
    QARIAH_BOT_PRIVATE_KEY_PATH: '/k.pem',
  };
  const token = () => 'ghs_fake';
  const w = ghEnvFor({write: true, repo: 'o/r', env: set, token});
  assert.equal(w.identity, 'bot');
  assert.equal(w.env.GH_TOKEN, 'ghs_fake');
  assert.equal(set.GH_TOKEN, undefined, 'the caller env stays the same');
  assert.equal(
    ghEnvFor({write: false, repo: 'o/r', env: set, token}).identity,
    'owner',
  );
  assert.equal(
    ghEnvFor({write: true, as: 'owner', repo: 'o/r', env: set, token}).identity,
    'owner',
  );
  assert.equal(
    ghEnvFor({
      write: true,
      repo: 'o/r',
      env: {...set, CLAUDE_CODE_REMOTE: 'true'},
      token,
    }).identity,
    'owner',
  );
  assert.throws(
    () =>
      ghEnvFor({
        write: true,
        repo: 'o/r',
        env: set,
        token: () => {
          throw new Error('bot: no installation token (HTTP 401)');
        },
      }),
    /HTTP 401/,
    'a broken bot never falls back to the owner',
  );
});

test('identity: the App JWT verifies; the installation token is asked once and cached', () => {
  resetIdentityCache();
  const {privateKey, publicKey} = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const pem = privateKey.export({type: 'pkcs1', format: 'pem'});
  const jwt = appJwt({appId: '42', privateKeyPem: pem, nowS: 1000});
  const [h, b, sig] = jwt.split('.');
  const v = createVerify('RSA-SHA256');
  v.update(`${h}.${b}`);
  assert.ok(v.verify(publicKey, Buffer.from(sig, 'base64url')));
  assert.deepEqual(JSON.parse(Buffer.from(b, 'base64url')), {
    iat: 940,
    exp: 1540,
    iss: '42',
  });
  const calls = [];
  const http = (method, url) => {
    calls.push(`${method} ${url}`);
    if (url.endsWith('/installation')) return {status: 200, body: {id: 7}};
    return {
      status: 201,
      body: {token: 'ghs_1', expires_at: new Date(T0 + 3600000).toISOString()},
    };
  };
  const config = {appId: '42', keyPath: '/k.pem', installationId: null};
  const o = {config, repo: 'o/r', http, readKey: () => pem, now: () => T0};
  assert.equal(installationToken(o), 'ghs_1');
  assert.equal(installationToken(o), 'ghs_1');
  assert.deepEqual(calls, [
    'GET https://api.github.com/repos/o/r/installation',
    'POST https://api.github.com/app/installations/7/access_tokens',
  ]);
  resetIdentityCache();
});

// ---------------------------------------------------------------------------
// The installer and the launcher.

function installEnv(base, tasks) {
  return {
    PATH: process.env.PATH,
    HOME: join(base, 'home'),
    QARIAH_LAUNCH_AGENTS_DIR: join(base, 'agents'),
    QARIAH_DISPATCHER_STATE_DIR: join(base, 'state'),
    QARIAH_DISPATCHER_LOG: join(base, 'logs', 'dispatcher.log'),
    QARIAH_TASKS_TREE: tasks,
  };
}

test('install --live writes QARIAH_DISPATCHER_MODE=live; no flag writes shadow', () =>
  withDir(base => {
    const tasks = join(base, 'tasks');
    mkdirSync(tasks, {recursive: true});
    const env = installEnv(base, tasks);
    const sh = join(SCRIPTS, 'install-dispatcher-shadow.sh');
    const plist = join(base, 'agents', 'org.qariah.dispatcher-shadow.plist');
    let r = spawnSync('bash', [sh, '--live', '--no-load'], {
      encoding: 'utf8',
      env,
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      readFileSync(plist, 'utf8'),
      /<key>QARIAH_DISPATCHER_MODE<\/key>\s*<string>live<\/string>/,
    );
    if (process.platform === 'darwin')
      assert.equal(spawnSync('plutil', ['-lint', plist]).status, 0);
    r = spawnSync('bash', [sh, '--no-load'], {encoding: 'utf8', env});
    assert.equal(r.status, 0);
    assert.match(
      readFileSync(plist, 'utf8'),
      /<key>QARIAH_DISPATCHER_MODE<\/key>\s*<string>shadow<\/string>/,
    );
  }));

test('the launcher in live mode runs `cycle --live` with no QARIAH_SHADOW', () =>
  withDir(base => {
    const tasks = join(base, 'tasks');
    mkdirSync(join(tasks, 'scripts'), {recursive: true});
    writeFileSync(
      join(tasks, 'scripts', 'dispatcher-shadow.mjs'),
      "console.log('fake ' + process.argv.slice(2).join(' ') + ' shadow=' + (process.env.QARIAH_SHADOW || 'unset'));\n",
    );
    const env = {
      ...installEnv(base, tasks),
      QARIAH_DISPATCHER_NODE: process.execPath,
      QARIAH_DISPATCHER_MODE: 'live',
      QARIAH_SHADOW: '1',
    };
    const r = spawnSync(
      'bash',
      [join(SCRIPTS, 'dispatcher-shadow-launch.sh')],
      {
        encoding: 'utf8',
        env,
      },
    );
    assert.equal(r.status, 0);
    assert.match(
      readFileSync(join(base, 'logs', 'dispatcher.log'), 'utf8'),
      /fake cycle --live shadow=unset/,
    );
  }));

test('status --json: live only when the newest cycle ran live in the last 30 minutes', () => {
  const at = new Date(T0).toISOString();
  assert.equal(liveStatus({mode: 'live', at}, T0 + 29 * MIN).live, true);
  assert.equal(liveStatus({mode: 'live', at}, T0 + 31 * MIN).live, false);
  assert.equal(liveStatus({mode: 'shadow', at}, T0).live, false);
  assert.equal(liveStatus(null, T0).live, false);
});
