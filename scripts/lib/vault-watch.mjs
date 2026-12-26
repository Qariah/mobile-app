// @ai
//
// scripts/lib/vault-watch.mjs — the rules of scripts/vault-watch.mjs (owner, 2026-12-20, #1864).
// ---------------------------------------------------------------------------------------
// An owner item can wait for a token: the owner saves it in 1Password. Before this, only a
// session could see that the token was there. These rules say which open item waits for which
// field, when the field counts as saved, and what then happens to the item.
//
// WHICH ITEM. An open `owner-queue` decision or action that the owner or the bot filed:
//   declared   it has the line `- vault-field: NAME[, NAME]` (`owner-queue.mjs ask
//              --vault-field=…`): the item is done when each field is saved.
//   from text  it has no such line, but it speaks about 1Password and names a field. The text
//              can ask for more than the token, so a session finishes such an item.
//
// SAVED means: the field has a value now, and it had none at the first look. A field that had
// a value at the first look counts only after that value changes (a rotation), unless no
// script used the name before (then the owner saved it before the first look). A reopened
// item always needs a change. The value must be the same in two looks, SETTLE_MS apart.
//
// THEN: `close` (declared, no session asked it, and no agent work follows), else `session`:
// the comment vaultComment() is an answer for the Dispatcher (classifyAnswer in
// scripts/lib/owner-queue.mjs), which gives it to the session that asked, or starts one.
//
// No value leaves this module: a value is only compared, as a keyed hash.
// No I/O here. scripts/__tests__/vault-watch.test.mjs covers every rule.

import {createHmac} from 'node:crypto';
import {
  VAULT_FIELD_NAME,
  VAULT_SAVED_RE,
  WAITS_FOR_SESSION_RE,
  fieldsOf,
  parseQueueIssue,
  questionOf,
} from './owner-queue.mjs';
import {isFresh, wasReopened} from './auto-close.mjs';

/** The item that holds the settings of this repository (scripts/env-drift.mjs). */
export const VAULT_ITEM = 'op://Qariah Automation/qariah-v2 env';
/** Two looks this far apart must see the same value (a check runs every 10 minutes). */
export const SETTLE_MS = 8 * 60 * 1000;

const lc = s => String(s || '').toLowerCase();
const NEXT_STEPS = /^#+\s*(?:next steps?|then|after (?:that|the token))\b.*$/im;

/** The fields that an item waits for → {names, declared}. */
export function vaultFieldsOf(issue = {}) {
  const line = fieldsOf(issue.body)['vault-field'];
  if (line)
    return {
      names: line.split(/[\s,]+/).filter(n => VAULT_FIELD_NAME.test(n)),
      declared: true,
    };
  // The part for the owner: not the steps for an agent, not the reply.
  const text = questionOf(issue.body)
    .split(/^##\s*Reply\s*$/m)[0]
    .split(NEXT_STEPS)[0];
  if (!/1Password/i.test(text)) return {names: [], declared: false};
  const names = new Set();
  for (const re of [
    /op:\/\/[^\s/`"]+(?: [^\s/`"]+)*\/[^/`"\n]+\/([A-Z][A-Z0-9_]+)/g,
    /\bfield\b[^.\n`]{0,60}`([A-Z][A-Z0-9_]+)`/gi,
    /`([A-Z][A-Z0-9_]+)`[^.\n`]{0,20}\bfield\b/gi,
  ])
    for (const m of text.matchAll(re))
      if (VAULT_FIELD_NAME.test(m[1])) names.add(m[1]);
  return {names: [...names], declared: false};
}

/**
 * The open items that wait for a field → [{number, title, key, names, declared, item, issue}].
 * `key` changes when an item is reopened, so the looks start again.
 */
export function waitingItems(issues, {trusted}) {
  const out = [];
  for (const issue of issues || []) {
    if (lc(issue.state || 'open') !== 'open') continue;
    if (!trusted.has(lc((issue.author || issue.user || {}).login))) continue;
    const item = parseQueueIssue(issue);
    if (item.kind === 'info') continue;
    // A session holds the item now (scripts/work-start.mjs --adopt): it finishes it.
    if (item.labels.includes('work-order')) continue;
    const {names, declared} = vaultFieldsOf(issue);
    if (!names.length) continue;
    out.push({
      number: issue.number,
      title: item.title,
      key: `${issue.number}${wasReopened(issue) ? `@${issue.closedAt}` : ''}`,
      names,
      declared,
      item,
      issue,
    });
  }
  return out;
}

/** A keyed hash of a value: it says "the same" or "changed", and nothing more. */
export const fingerprint = (value, salt) =>
  createHmac('sha256', salt).update(String(value)).digest('hex').slice(0, 24);

/**
 * One look at one waiting item.
 * @param {object} w      an entry of waitingItems()
 * @param {object} o
 *   prints  {[name]: fingerprint}: the fields that have a value now
 *   mapped  Set of the names that a script could read before this look (env.op)
 *   prev    the record of the last look, or undefined
 *   now     ms
 * @returns {{record: object, action: 'wait'|'settle'|'close'|'session'|'done', saved: string[], why: string}}
 */
export function planLook(w, {prints, mapped, prev, now}) {
  if (prev && prev.done)
    return {record: prev, action: 'done', saved: [], why: 'done before'};
  const first = {...((prev && prev.first) || {})};
  for (const n of w.names)
    if (!(n in first)) {
      const isNew = !mapped.has(n) && !wasReopened(w.issue);
      first[n] = prints[n] && !isNew ? prints[n] : null;
    }
  const saved = w.names.filter(n => prints[n] && prints[n] !== first[n]);
  const missing = w.names.filter(n => !prints[n]);
  // Text can name a field that only gives context, so one saved field is enough there.
  const ready = w.declared
    ? saved.length === w.names.length
    : saved.length > 0 && !missing.length;
  if (!ready)
    return {
      record: {first},
      action: 'wait',
      saved,
      why: `waits for ${w.names.filter(n => !saved.includes(n)).join(', ')}`,
    };
  const sight = saved.map(n => `${n}=${prints[n]}`).join(' ');
  const same = prev && prev.sight === sight;
  const at = same ? prev.at : now;
  const record = {first, sight, at};
  if (now - at < SETTLE_MS)
    return {
      record,
      action: 'settle',
      saved,
      why: 'saved; the next check confirms it',
    };
  const work =
    NEXT_STEPS.test(w.issue.body || '') ||
    WAITS_FOR_SESSION_RE.test(`${w.title}\n${questionOf(w.issue.body)}`);
  const closes = w.declared && !w.item.session && !work;
  return {
    record,
    action: closes ? 'close' : 'session',
    saved,
    why: closes
      ? 'the item asked only for this'
      : w.item.session
        ? `the session ${w.item.session} asked`
        : work
          ? 'agent work follows'
          : 'the item does not say that the token is all',
  };
}

const list = names =>
  names.length > 1
    ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
    : names[0];

/** What got done, in one line (the close note, the comment and the resolved email). */
export const savedLine = names =>
  `${list(names)} ${
    names.length > 1 ? 'are' : 'is'
  } saved in 1Password, and the builds and scripts on the Mac load ${
    names.length > 1 ? 'them' : 'it'
  }`;

/** The comment that gives the item to a session. */
export function vaultComment({names, at}) {
  return [
    `<!-- vault-saved v1 names=${names.join(',')} at=${at} -->`,
    `${savedLine(names)} (the 1Password check on the Mac, \`scripts/vault-watch.mjs\`, ${at}).`,
    '',
    'Do the rest of this item now, then close it.',
  ].join('\n');
}

/** True when the item got its vault comment after its last reopen. */
export const hasVaultComment = (comments, issue) =>
  (comments || []).some(
    c =>
      VAULT_SAVED_RE.test(String(c.body || '')) &&
      isFresh(c.created_at || c.createdAt, issue),
  );

/** The env.op text with a line for each new name (a name that it has stays as it is). */
export function withNames(text, names, base = VAULT_ITEM) {
  const t = String(text || '');
  const add = names.filter(
    n => !new RegExp(`^\\s*(?:export\\s+)?${n}\\s*=`, 'm').test(t),
  );
  if (!add.length) return t;
  return `${t}${t && !t.endsWith('\n') ? '\n' : ''}${add
    .map(n => `${n}=${base}/${n}\n`)
    .join('')}`;
}
