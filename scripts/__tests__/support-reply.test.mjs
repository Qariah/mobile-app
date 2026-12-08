// @ai
// Tests of the suggested-reply emails: scripts/lib/support-reply.mjs (the
// address check, the dedupe, the name fill, the comment parse, the close-loop
// template of prod-close.mjs), runReplies() with fakes, and the reply phase of
// scripts/support-mail-triage.mjs. No test sends a real email: the Gmail client
// is a fake. Every person and address below is made up.
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {describe, it} from 'node:test';
import {
  MAX_SENT,
  REPLY_END,
  REPLY_START,
  buildRaw,
  checkRecipient,
  closeLoopComment,
  emailText,
  fillName,
  firstName,
  formatReplyComment,
  gmailIdsIn,
  handledIds,
  parseReplyComment,
  pendingReplies,
  recipientFor,
  remember,
  replySubject,
  runReplies,
  storeName,
} from '../lib/support-reply.mjs';
import {normPolicy} from '../lib/support-mail-core.mjs';
import {bodyOfDraft} from '../support-reply.mjs';
import {run} from '../support-mail-triage.mjs';

const quiet = () => undefined;
const OWNER = 'owner.person@example.com';
const POLICY = normPolicy({
  mailbox: 'tech@qariah.org',
  supportAddress: 'info@qariah.org',
  ownDomains: ['qariah.org'],
  forwarders: [OWNER],
  replyAuthors: ['omar-zarka'],
  replyLookbackDays: 14,
});

const GOOD = formatReplyComment({
  kind: 'reply',
  status: 'Triaged as a bug. The fix is in the next build.',
  what: [
    'Send the text between the lines from info@.',
    'Check the name first.',
  ],
  reply:
    'Wa alaykum assalam {name},\n\nThank you for your report.\n\nThe Qariah team',
  close: 'When the fix is in production, you get a second email.',
});

// ---------------------------------------------------------------------------
// Gmail fixtures
// ---------------------------------------------------------------------------

const b64 = s => Buffer.from(s, 'utf8').toString('base64url');
function gmailMsg({id, threadId, headers, text}) {
  return {
    id,
    threadId,
    internalDate: '1765000000000',
    labelIds: ['INBOX'],
    payload: {
      mimeType: 'text/plain',
      headers: Object.entries(headers).map(([name, value]) => ({name, value})),
      body: {data: b64(text)},
    },
  };
}

const FORWARD = gmailMsg({
  id: 'aaaa1111bbbb2222',
  threadId: 'thread0001',
  headers: {
    From: `Owner Person <${OWNER}>`,
    To: 'tech@qariah.org',
    Subject: 'Fwd: Qariah support',
    'Message-ID': '<fwd-1@mail.example.com>',
  },
  text: [
    'please triage',
    '',
    '---------- Forwarded message ---------',
    'From: Aisha Example <aisha.example@example.net>',
    'Date: Fri, 5 Dec 2026 at 10:00',
    'Subject: Qariah support',
    'To: <info@qariah.org>',
    '',
    'The audio stops after 5 minutes.',
  ].join('\n'),
});

const DIRECT = gmailMsg({
  id: 'cccc3333dddd4444',
  threadId: 'thread0002',
  headers: {
    From: 'YUSUF EXAMPLE <yusuf@example.org>',
    To: 'info@qariah.org',
    Subject: 'Qariah feature request',
    'Message-ID': '<direct-1@mail.example.org>',
  },
  text: 'Please add a sleep timer.',
});

const issueBody = id =>
  `- **Gmail (tech@ mailbox):** https://mail.google.com/mail/u/?authuser=tech%40qariah.org#all/${id}\n<!-- support-mail-thread:x -->`;

function fakeIo({comments, messages, sendFails} = {}) {
  const sent = [];
  const saved = [];
  return {
    sent,
    saved,
    io: {
      listComments: async () => comments,
      gmail: {
        getMessage: async id => {
          const m = messages[id];
          if (!m) throw new Error(`no message ${id}`);
          return m;
        },
        sendMessage: async x => {
          if (sendFails) throw sendFails;
          sent.push(x);
          return {id: 'sent1', threadId: x.threadId};
        },
      },
      saveState: s => saved.push(s),
    },
  };
}

const decodeRaw = raw => Buffer.from(raw, 'base64url').toString('utf8');
const bodyOfRaw = raw => {
  const s = decodeRaw(raw);
  return Buffer.from(s.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64')
    .toString('utf8')
    .replace(/\r\n/g, '\n');
};

// ---------------------------------------------------------------------------

describe('the address check', () => {
  it('accepts a forwarder, in any case', () => {
    assert.equal(checkRecipient(OWNER.toUpperCase(), POLICY), OWNER);
  });
  it('refuses every other address', () => {
    for (const bad of [
      'aisha.example@example.net',
      'tech@qariah.org',
      'info@qariah.org',
      '',
      null,
      `${OWNER}, aisha.example@example.net`,
      `${OWNER}\r\nBcc: aisha.example@example.net`,
      `Owner <${OWNER}>`,
    ])
      assert.throws(() => checkRecipient(bad, POLICY), /refused/);
  });
  it('refuses all when the list is empty', () => {
    assert.throws(
      () => checkRecipient(OWNER, normPolicy({forwarders: []})),
      /refused/,
    );
  });
  it('buildRaw checks the recipient too', () => {
    assert.throws(
      () =>
        buildRaw(
          {
            from: 'tech@qariah.org',
            to: 'aisha.example@example.net',
            subject: 's',
            text: 't',
          },
          POLICY,
        ),
      /refused/,
    );
  });
  it('the forwarder of a forward gets it; a direct mail goes to the owner', () => {
    assert.equal(
      recipientFor({kind: 'forward', forwarder: OWNER}, POLICY),
      OWNER,
    );
    assert.equal(recipientFor({kind: 'direct', forwarder: ''}, POLICY), OWNER);
    // A forward from another Qariah address: the owner.
    assert.equal(
      recipientFor({kind: 'forward', forwarder: 'someone@qariah.org'}, POLICY),
      OWNER,
    );
    assert.equal(
      recipientFor({kind: 'direct'}, normPolicy({forwarders: []})),
      null,
    );
  });
});

describe('the name fill', () => {
  it('takes the first name', () => {
    assert.equal(firstName('Aisha Example'), 'Aisha');
    assert.equal(firstName('Example, Aisha'), 'Aisha');
    assert.equal(
      firstName('"Aisha" <aisha@example.net>'.replace(/<.*>/, '')),
      'Aisha',
    );
    assert.equal(firstName('YUSUF EXAMPLE'), 'Yusuf');
    assert.equal(firstName('aisha'), 'Aisha');
    assert.equal(firstName('Sister Maryam'), 'Maryam');
    assert.equal(firstName('Jean-Luc Example'), 'Jean-Luc');
    assert.equal(firstName('عائشة أحمد'), 'عائشة');
  });
  it('gives no name for an address, a number or an empty value', () => {
    assert.equal(firstName(''), '');
    assert.equal(firstName('aisha@example.net'), '');
    assert.equal(firstName('user12345'), '');
    assert.equal(firstName('Support'), '');
  });
  it('fills each slot, or drops the slot and its space', () => {
    assert.equal(
      fillName('Salam {name}, hi {name}', 'Aisha'),
      'Salam Aisha, hi Aisha',
    );
    assert.equal(
      fillName('Wa alaykum assalam {name},\nText', ''),
      'Wa alaykum assalam,\nText',
    );
  });
});

describe('the comment parse', () => {
  it('reads the four parts', () => {
    const p = parseReplyComment(GOOD, POLICY);
    assert.deepEqual(p.errors, []);
    assert.equal(p.kind, 'reply');
    assert.match(p.status, /^Triaged as a bug/);
    assert.match(p.what, /^1\. Send the text/);
    assert.match(p.reply, /^Wa alaykum assalam \{name\},/);
    assert.match(p.reply, /The Qariah team$/);
    assert.match(p.close, /second email/);
  });
  it('reads CRLF text', () => {
    assert.deepEqual(
      parseReplyComment(GOOD.replace(/\n/g, '\r\n'), POLICY).errors,
      [],
    );
  });
  it('a "#### " line inside the reply stays in the reply', () => {
    const p = parseReplyComment(
      GOOD.replace('Thank you for your report.', '#### Status\nThank you.'),
      POLICY,
    );
    assert.deepEqual(p.errors, []);
    assert.match(p.reply, /#### Status/);
    assert.match(p.status, /^Triaged/);
  });
  it('returns null with no marker', () => {
    assert.equal(parseReplyComment('just a comment', POLICY), null);
  });
  it('finds a missing part', () => {
    const p = parseReplyComment(GOOD.replace(REPLY_END, ''), POLICY);
    assert.match(p.errors.join(), /no suggested reply/);
    const q = parseReplyComment(
      GOOD.replace(/#### Close the loop[\s\S]*$/, ''),
      POLICY,
    );
    assert.match(q.errors.join(), /Close the loop/);
  });
  it('refuses a foreign address, and accepts ours', () => {
    const bad = parseReplyComment(
      GOOD.replace('Thank you', 'aisha@example.net Thank you'),
      POLICY,
    );
    assert.match(bad.errors.join(), /email address/);
    const ok = parseReplyComment(
      GOOD.replace('Thank you', 'Write to info@qariah.org. Thank you'),
      POLICY,
    );
    assert.deepEqual(ok.errors, []);
  });
  it('bodyOfDraft adds the marker to a draft with none', () => {
    const draft = GOOD.split('\n').slice(2).join('\n');
    const body = bodyOfDraft(draft, 'followup');
    const p = parseReplyComment(body, POLICY);
    assert.equal(p.kind, 'followup');
    assert.deepEqual(p.errors, []);
    assert.equal(bodyOfDraft(GOOD), GOOD);
  });
  it('gmailIdsIn reads the Gmail links in order', () => {
    assert.deepEqual(
      gmailIdsIn(`${issueBody('abc12345')}\n${issueBody('def67890')}`),
      ['abc12345', 'def67890'],
    );
  });
});

describe('the dedupe', () => {
  const lane = new Set([10, 11]);
  const c = (id, extra = {}) => ({
    id,
    issueNumber: 10,
    body: GOOD,
    author: 'omar-zarka',
    createdAt: `2026-12-0${id % 9}T00:00:00Z`,
    ...extra,
  });
  it('skips a sent or refused comment', () => {
    const state = {sentReplies: [1], refusedReplies: [{id: 2, why: 'x'}]};
    assert.deepEqual(handledIds(state), new Set([1, 2]));
    const p = pendingReplies([c(1), c(2), c(3)], {
      laneNumbers: lane,
      state,
      policy: POLICY,
    });
    assert.deepEqual(
      p.map(x => x.id),
      [3],
    );
  });
  it('skips another author, another issue, and a plain comment', () => {
    const p = pendingReplies(
      [
        c(4, {author: 'ZzsStuff'}),
        c(5, {issueNumber: 99}),
        c(6, {body: 'hello'}),
        c(7),
      ],
      {laneNumbers: lane, state: {}, policy: POLICY},
    );
    assert.deepEqual(
      p.map(x => x.id),
      [7],
    );
  });
  it('remember keeps the newest MAX_SENT', () => {
    let l = [];
    for (let i = 0; i < MAX_SENT + 5; i++) l = remember(l, i);
    assert.equal(l.length, MAX_SENT);
    assert.equal(l[0], 5);
  });
});

describe('runReplies', () => {
  const lane = [
    {number: 10, body: issueBody('aaaa1111bbbb2222')},
    {number: 11, body: issueBody('cccc3333dddd4444')},
  ];
  const messages = {aaaa1111bbbb2222: FORWARD, cccc3333dddd4444: DIRECT};
  const comment = (id, issueNumber, body = GOOD) => ({
    id,
    issueNumber,
    body,
    author: 'omar-zarka',
    createdAt: '2026-12-07T00:00:00Z',
  });

  it('sends a forward reply to the forwarder, in the thread, with the name, once', async () => {
    const f = fakeIo({comments: [comment(100, 10)], messages});
    const r = await runReplies({
      lane,
      state: {},
      policy: POLICY,
      io: f.io,
      repo: 'o/r',
      log: quiet,
    });
    assert.equal(r.sent, 1);
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].threadId, 'thread0001');
    const raw = decodeRaw(f.sent[0].raw);
    assert.match(raw, new RegExp(`^To: ${OWNER}\\r$`, 'm'));
    assert.match(raw, /^From: tech@qariah\.org\r$/m);
    assert.match(raw, /^Subject: Re: Fwd: Qariah support\r$/m);
    assert.match(raw, /^In-Reply-To: <fwd-1@mail\.example\.com>\r$/m);
    assert.doesNotMatch(raw, /aisha\.example@example\.net/);
    const text = bodyOfRaw(f.sent[0].raw);
    assert.match(text, /^Status\n/);
    assert.match(text, /What you do\n1\. Send the text/);
    assert.ok(text.includes(`${REPLY_START}\nWa alaykum assalam Aisha,`));
    assert.match(text, /Close the loop\n/);
    assert.match(text, /https:\/\/github\.com\/o\/r\/issues\/10/);
    assert.deepEqual(r.state.sentReplies, [100]);
    assert.deepEqual(f.saved.at(-1).sentReplies, [100]);

    // The second run sends nothing.
    const g = fakeIo({comments: [comment(100, 10)], messages});
    const r2 = await runReplies({
      lane,
      state: r.state,
      policy: POLICY,
      io: g.io,
      repo: 'o/r',
      log: quiet,
    });
    assert.equal(r2.sent, 0);
    assert.equal(g.sent.length, 0);
  });

  it('a direct mail goes to the owner, with the name in title case', async () => {
    const f = fakeIo({comments: [comment(101, 11)], messages});
    await runReplies({
      lane,
      state: {},
      policy: POLICY,
      io: f.io,
      repo: 'o/r',
      log: quiet,
    });
    assert.equal(f.sent.length, 1);
    assert.match(
      decodeRaw(f.sent[0].raw),
      new RegExp(`^To: ${OWNER}\\r$`, 'm'),
    );
    assert.match(bodyOfRaw(f.sent[0].raw), /Wa alaykum assalam Yusuf,/);
  });

  it('a dry run sends nothing and saves nothing', async () => {
    const lines = [];
    const f = fakeIo({comments: [comment(100, 10)], messages});
    const r = await runReplies({
      lane,
      state: {},
      policy: POLICY,
      io: f.io,
      dryRun: true,
      repo: 'o/r',
      log: l => lines.push(l),
    });
    assert.equal(f.sent.length, 0);
    assert.equal(f.saved.length, 0);
    assert.equal(r.pending, 1);
    assert.match(lines.join('\n'), /WOULD SEND #10 comment 100/);
  });

  it('refuses a bad comment once, and records it', async () => {
    const bad = GOOD.replace('Thank you', 'aisha@example.net');
    const f = fakeIo({comments: [comment(102, 10, bad)], messages});
    const r = await runReplies({
      lane,
      state: {},
      policy: POLICY,
      io: f.io,
      repo: 'o/r',
      log: quiet,
    });
    assert.equal(f.sent.length, 0);
    assert.equal(r.refused, 1);
    assert.equal(r.state.refusedReplies[0].id, 102);
  });

  it('refuses when no forwarder is set', async () => {
    const f = fakeIo({comments: [comment(100, 10)], messages});
    const r = await runReplies({
      lane,
      state: {},
      policy: normPolicy({...POLICY, forwarders: []}),
      io: f.io,
      repo: 'o/r',
      log: quiet,
    });
    assert.equal(f.sent.length, 0);
    assert.equal(r.refused, 1);
  });

  it('a Gmail read error is tried again next run', async () => {
    const f = fakeIo({comments: [comment(100, 10)], messages: {}});
    const r = await runReplies({
      lane,
      state: {},
      policy: POLICY,
      io: f.io,
      repo: 'o/r',
      log: quiet,
    });
    assert.equal(r.failed.length, 1);
    assert.equal((r.state.sentReplies || []).length, 0);
  });

  it('a 4xx send error is tried again; a 5xx is recorded, so no double mail', async () => {
    const e4 = Object.assign(new Error('HTTP 400'), {status: 400});
    const f = fakeIo({comments: [comment(100, 10)], messages, sendFails: e4});
    const r = await runReplies({
      lane,
      state: {},
      policy: POLICY,
      io: f.io,
      repo: 'o/r',
      log: quiet,
    });
    assert.equal((r.state.sentReplies || []).length, 0);
    const e5 = Object.assign(new Error('HTTP 503'), {status: 503});
    const g = fakeIo({comments: [comment(100, 10)], messages, sendFails: e5});
    const r2 = await runReplies({
      lane,
      state: {},
      policy: POLICY,
      io: g.io,
      repo: 'o/r',
      log: quiet,
    });
    assert.deepEqual(r2.state.sentReplies, [100]);
    assert.equal(r2.failed.length, 1);
  });
});

describe('the email', () => {
  it('replySubject adds "Re: " once', () => {
    assert.equal(
      replySubject('Fwd: Qariah support'),
      'Re: Fwd: Qariah support',
    );
    assert.equal(replySubject('Re: x'), 'Re: x');
    assert.equal(replySubject('a\r\nBcc: x'), 'Re: a Bcc: x');
    assert.equal(replySubject(''), 'Re: Qariah support');
  });
  it('says so when there is no name', () => {
    const p = parseReplyComment(GOOD, POLICY);
    assert.match(
      emailText(p, {name: '', issueUrl: 'u'}),
      /no name that I can use/,
    );
    assert.doesNotMatch(
      emailText(p, {name: 'Aisha', issueUrl: 'u'}),
      /no name/,
    );
  });
  it('a header value cannot add a header', () => {
    const raw = decodeRaw(
      buildRaw(
        {
          from: 'tech@qariah.org',
          to: OWNER,
          subject: 'x\r\nBcc: aisha@example.net',
          text: 't',
          inReplyTo: '<a>\nBcc: b',
        },
        POLICY,
      ),
    );
    assert.doesNotMatch(raw, /^Bcc:/m);
  });
  it('encodes a subject that is not ASCII', () => {
    const raw = decodeRaw(
      buildRaw(
        {from: 'tech@qariah.org', to: OWNER, subject: 'Re: سلام', text: 't'},
        POLICY,
      ),
    );
    assert.match(raw, /^Subject: =\?UTF-8\?B\?/m);
  });
});

describe('the close-loop template (prod-close.mjs)', () => {
  it('build: the version and the store', () => {
    const body = closeLoopComment({
      kind: 'build',
      version: '3.2.6',
      platform: 'android',
      date: '2026-12-20',
    });
    const p = parseReplyComment(body, POLICY);
    assert.deepEqual(p.errors, []);
    assert.equal(p.kind, 'close-loop');
    assert.match(p.status, /Qariah 3\.2\.6 on Google Play/);
    assert.match(p.status, /since 2026-12-20/);
    assert.match(p.reply, /^Assalamu alaykum \{name\},/);
    assert.match(
      p.reply,
      /Qariah 3\.2\.6, and the update is now on Google Play/,
    );
    assert.match(p.what, /Check the name first/);
  });
  it('the store of each platform', () => {
    assert.equal(storeName('ios'), 'the App Store');
    assert.equal(storeName('android'), 'Google Play');
    assert.equal(storeName(null), 'the App Store and Google Play');
    assert.match(
      closeLoopComment({kind: 'build', version: '3.2.6', platform: 'ios'}),
      /the App Store/,
    );
  });
  it('with no version', () => {
    assert.match(
      closeLoopComment({kind: 'build'}),
      /the new version of Qariah/,
    );
  });
  it('catalog and feature kinds parse', () => {
    for (const kind of ['catalog', 'feature-shipped', 'feature-declined']) {
      const p = parseReplyComment(
        closeLoopComment({kind, version: '3.2.6'}),
        POLICY,
      );
      assert.deepEqual(p.errors, [], kind);
      assert.match(p.reply, /\{name\}/);
    }
    assert.throws(() => closeLoopComment({kind: 'nope'}), /unknown/);
  });
});

describe('support-mail-triage run(): the reply phase', () => {
  function io({comments}) {
    const sent = [];
    const states = [];
    return {
      sent,
      states,
      io: {
        gmail: {
          listMessageIds: async () => [],
          getMessage: async id => ({aaaa1111bbbb2222: FORWARD})[id],
          sendMessage: async x => {
            sent.push(x);
            return {id: 's'};
          },
        },
        readStateIssue: () => ({number: 1, body: ''}),
        listLaneIssues: () => [
          {number: 10, state: 'open', body: issueBody('aaaa1111bbbb2222')},
        ],
        writeState: (_i, s) => states.push(s),
        ensureLabels: quiet,
        createIssue: () => ({number: 2, url: 'u'}),
        updateIssue: quiet,
        commentOnIssue: quiet,
        repo: 'o/r',
        listComments: async () => comments,
      },
    };
  }
  const args = {dryRun: false, max: null, days: null, replies: true};
  const c = {
    id: 500,
    issueNumber: 10,
    body: GOOD,
    author: 'omar-zarka',
    createdAt: '2026-12-07T00:00:00Z',
  };

  it('sends once and keeps the id in the state', async () => {
    const f = io({comments: [c]});
    const stats = await run({args, policy: POLICY, io: f.io, log: quiet});
    assert.equal(f.sent.length, 1);
    assert.equal(stats.replies.sent, 1);
    assert.deepEqual(f.states.at(-1).sentReplies, [500]);
    assert.ok(f.states.at(-1).lastGreen);
  });
  it('--no-replies sends nothing', async () => {
    const f = io({comments: [c]});
    await run({
      args: {...args, replies: false},
      policy: POLICY,
      io: f.io,
      log: quiet,
    });
    assert.equal(f.sent.length, 0);
  });
});
