// @ai
// Tests of the urgent email (owner, 2026-12-15, #1614): the rules of
// scripts/lib/urgent-email.mjs, main() of scripts/urgent-email.mjs with fakes
// (no GitHub, no Gmail), and urgentEmailStep of scripts/lib/dispatcher-live.mjs.
//
// Run:  node --test scripts/__tests__/urgent-email.test.mjs
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {classifyAnswer, renderBody} from '../lib/owner-queue.mjs';
import {
  URGENT_MAX_FAILS,
  URGENT_RETRY_MS,
  urgentEmailStep,
} from '../lib/dispatcher-live.mjs';
import {
  deadlineText,
  detailOf,
  emailedComment,
  encodeSubject,
  escalatedAt,
  isEmailed,
  parseArgs,
  rawMessage,
  sentQuery,
  urgentEmail,
} from '../lib/urgent-email.mjs';
import {main} from '../urgent-email.mjs';

const NOW = Date.parse('2026-12-15T18:00:00Z');
const ESC = '2026-12-15T17:00:00Z';

const issue = (number, o = {}) => ({
  number,
  state: 'open',
  title: o.title || 'Public beta 5700 goes out',
  created_at: '2026-12-15T12:00:00Z',
  labels: ['owner-queue', o.kind || 'decision', 'priority:P0', 'escalated'].map(
    name => ({name}),
  ),
  body: renderBody({
    kind: o.kind || 'decision',
    key: `k-${number}`,
    body: '**Impact:** testers get a new build.',
    reply: 'owner-reply: hold public-beta 5700',
    run: 'autoSprint',
    priority: 'P0',
    asked: '2026-12-15T12:00:00Z',
    due: o.due,
    do: o.do,
  }),
  ...o.over,
});

const decode = raw => {
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const [head, body] = text.split('\r\n\r\n');
  return {head, body: Buffer.from(body, 'base64').toString('utf8')};
};

describe('the email', () => {
  it('has the prefix, the item number, what is needed and the deadline', () => {
    const m = urgentEmail(issue(1700, {due: '2026-12-16T18:00:00Z'}), {
      repo: 'o/r',
      nowMs: NOW,
    });
    assert.equal(
      m.subject,
      'Qariah urgent: #1700 [P0] Public beta 5700 goes out',
    );
    assert.match(m.text, /^Item: {5}#1700 \(P0, decision\)$/m);
    assert.match(m.text, /^Needed: {3}Public beta 5700 goes out$/m);
    assert.match(m.text, /^Deadline: Wed, Dec 16, 2026, 10:00\sAM PT$/m);
    assert.ok(m.text.includes('https://github.com/o/r/issues/1700'));
    assert.ok(m.text.includes('owner-reply: hold public-beta 5700'));
    assert.ok(m.text.includes('Impact: testers get a new build.'));
    assert.ok(!m.text.includes('<!--') && !m.text.includes('Filed by'));
  });
  it('uses the `do` line of an action', () => {
    const m = urgentEmail(issue(2, {kind: 'action', do: 'Attach the A10s'}), {
      repo: 'o/r',
      nowMs: NOW,
    });
    assert.match(m.text, /^Needed: {3}Attach the A10s$/m);
    assert.match(m.text, /^Deadline: none set$/m);
  });
  it('writes a date, a passed deadline and free text', () => {
    assert.equal(deadlineText('2026-12-18', NOW), 'Fri, Dec 18, 2026');
    assert.equal(deadlineText('2026-12-15', NOW), 'Tue, Dec 15, 2026');
    assert.match(deadlineText('2026-12-13', NOW), /\(passed\)$/);
    assert.match(deadlineText('2026-12-15T17:00:00Z', NOW), /PT \(passed\)$/);
    assert.equal(deadlineText('before the ramp', NOW), 'before the ramp');
  });
  it('cuts a long detail and says where the rest is', () => {
    const d = detailOf(`${'x'.repeat(4000)}\n\n## Reply\n\nyes`);
    assert.ok(d.length < 1600);
    assert.ok(d.endsWith('(The rest is on the issue.)'));
  });
  it('goes from tech@ to tech@ only, and a title cannot add a header', () => {
    const m = urgentEmail(issue(3, {title: 'a\r\nBcc: x@example.com – “é”'}), {
      repo: 'o/r',
      nowMs: NOW,
    });
    const {head, body} = decode(rawMessage(m));
    assert.ok(
      head.includes('From: tech@qariah.org\r\nTo: tech@qariah.org\r\n'),
    );
    assert.doesNotMatch(head, /^Bcc:/m);
    for (const l of head.split('\r\n')) assert.ok(l.length <= 78 + 9, l);
    assert.ok(body.startsWith('Item:     #3'));
  });
  it('keeps a plain subject readable and encodes the rest', () => {
    assert.equal(encodeSubject('Qariah urgent: #1'), 'Qariah urgent: #1');
    const back = encodeSubject('é'.repeat(60))
      .split('\r\n ')
      .map(w => Buffer.from(w.slice(10, -2), 'base64').toString('utf8'))
      .join('');
    assert.equal(back, 'é'.repeat(60));
  });
});

describe('once only', () => {
  it('reads the newest escalation and the record after it', () => {
    const ev = at => ({
      event: 'labeled',
      label: {name: 'escalated'},
      created_at: at,
    });
    const t = escalatedAt([ev('2026-12-14T00:00:00Z'), ev(ESC), {event: 'x'}]);
    assert.equal(t, Date.parse(ESC));
    const rec = at => [{body: emailedComment({at, id: 'g1'})}];
    assert.equal(isEmailed(rec('2026-12-15T17:02:00Z'), t), true);
    assert.equal(isEmailed(rec('2026-12-14T00:02:00Z'), t), false);
    assert.equal(isEmailed([{body: 'Emailed to x'}], t), false);
    assert.equal(
      sentQuery(7, t),
      `in:sent subject:"Qariah urgent: #7" after:${t / 1000}`,
    );
  });
  it('the record is never an owner answer', () => {
    const body = emailedComment({at: ESC, id: 'g1'});
    assert.equal(
      classifyAnswer({body, user: {login: 'o'}}, {owner: 'o'}),
      null,
    );
  });
});

function world(issues, o = {}) {
  const w = {sent: [], comments: {}, logs: [], searches: []};
  w.over = {
    now: () => NOW,
    shadow: () => !!o.shadow,
    log: l => w.logs.push(l),
    comment: (n, body) => {
      if (o.commentFails) throw new Error('HTTP 502');
      (w.comments[n] ||= []).push({body});
    },
    gmail: () => ({
      listMessageIds: async q => {
        w.searches.push(q);
        return o.inSent ? [{id: 'old'}] : [];
      },
      sendMessage: async ({raw}) => {
        const m = decode(raw);
        if (o.sendFails && m.body.includes(o.sendFails))
          throw new Error('refused: Bearer ya29.secretsecretsecret');
        w.sent.push(m);
        return {id: `g${w.sent.length}`};
      },
    }),
    api: path => {
      if (path.endsWith('/events'))
        return [
          {event: 'labeled', label: {name: 'escalated'}, created_at: ESC},
        ];
      const c = path.match(/issues\/(\d+)\/comments$/);
      if (c) return w.comments[c[1]] || [];
      const one = path.match(/issues\/(\d+)$/);
      if (one) return issues.find(i => i.number === Number(one[1]));
      return issues;
    },
  };
  w.run = (...a) => main(a, w.over);
  return w;
}

describe('the run', () => {
  it('sends one email for each item, records it, and sends nothing again', async () => {
    const w = world([issue(1), issue(2)]);
    assert.equal(await w.run('run'), 0);
    assert.equal(w.sent.length, 2);
    assert.match(
      w.comments[1][0].body,
      /^<!-- urgent-email v1 at=\S+ id=g1 -->\nEmailed to tech@qariah\.org /,
    );
    assert.equal(await w.run('run'), 0);
    assert.equal(w.sent.length, 2);
  });
  it('a failed item does not stop the next one, exits 1 and prints no token', async () => {
    const w = world([issue(1), issue(2)], {sendFails: '#1 '});
    assert.equal(await w.run('run'), 1);
    assert.equal(w.sent.length, 1);
    assert.ok(!w.comments[1] && w.comments[2]);
    assert.ok(!w.logs.join('\n').includes('ya29.secret'));
  });
  it('an email with no record is recorded, not sent twice', async () => {
    const w = world([issue(1)], {inSent: true});
    assert.equal(await w.run('run'), 0);
    assert.equal(w.sent.length, 0);
    assert.match(w.comments[1][0].body, /id=old/);
  });
  it('--issue sends again; a closed item, shadow mode and a dry run send nothing', async () => {
    const w = world([issue(1)]);
    await w.run('run');
    assert.equal(await w.run('--issue=1'), 0);
    assert.equal(w.sent.length, 2);
    for (const [items, opt, args] of [
      [[issue(1, {over: {state: 'closed'}})], {}, ['--issue=1']],
      [[issue(1)], {shadow: true}, ['run']],
      [[issue(1)], {}, ['run', '--dry-run']],
    ]) {
      const x = world(items, opt);
      assert.equal(await x.run(...args), 0);
      assert.equal(x.sent.length, 0);
      assert.deepEqual(x.comments, {});
    }
  });
  it('refuses a bad argument', async () => {
    assert.throws(() => parseArgs(['--to=x@example.com']), /unknown argument/);
    assert.throws(() => parseArgs(['--test', '--issue=1']), /unknown argument/);
    assert.equal(await world([]).run('--issue=0'), 2);
  });
});

describe('urgentEmailStep', () => {
  const withDir = fn => {
    const dir = mkdtempSync(join(tmpdir(), 'urgent-step-'));
    try {
      const w = {now: NOW, status: 0, runs: 0, asks: [], logs: []};
      w.deps = {
        now: () => w.now,
        log: l => w.logs.push(l),
        scriptsDir: '/scripts',
        treeDir: '/tree',
        stateDir: dir,
        run: (cmd, args) => {
          if (args[0].endsWith('/owner-queue.mjs')) {
            w.asks.push(args);
            return {status: 0, stdout: '#99\n', stderr: ''};
          }
          assert.deepEqual(args, ['/scripts/urgent-email.mjs', 'run']);
          w.runs++;
          return {status: w.status, stdout: 'line\n', stderr: ''};
        },
      };
      fn(w);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  };
  it('runs only when the queue changed', () =>
    withDir(w => {
      assert.equal(urgentEmailStep(w.deps), 'skip');
      assert.equal(urgentEmailStep(w.deps, {changed: true}), 'ok');
      assert.equal(urgentEmailStep(w.deps), 'skip');
      assert.equal(w.runs, 1);
    }));
  it('tries again after a failure, files one item after three, then slows down', () =>
    withDir(w => {
      w.status = 1;
      assert.equal(urgentEmailStep(w.deps, {changed: true}), 'error');
      for (let i = 1; i < URGENT_MAX_FAILS; i++)
        assert.equal(urgentEmailStep(w.deps), 'error');
      assert.equal(w.asks.length, 1);
      assert.ok(w.asks[0].includes('--key=urgent-email-failed'));
      assert.equal(urgentEmailStep(w.deps), 'skip');
      w.now += URGENT_RETRY_MS;
      assert.equal(urgentEmailStep(w.deps), 'error');
      assert.equal(w.asks.length, 1);
      w.status = 0;
      w.now += URGENT_RETRY_MS;
      assert.equal(urgentEmailStep(w.deps), 'ok');
      assert.equal(urgentEmailStep(w.deps), 'skip');
    }));
});
