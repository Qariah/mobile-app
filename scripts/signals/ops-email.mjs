#!/usr/bin/env node
// @ai
//
// scripts/signals/ops-email.mjs
// -----------------------------
// The daily ops email (owner, 2026-12-20: "go ops", each day): is Qariah up,
// does it freeze or crash, does it start and play. Five windows of 7 days, no
// model. Approved mock: https://claude.ai/artifact/99ymGoKDvRzXNoejbj1qq3
//
// A number over its limit files one issue for the triage run, and each email
// says where the issues of this report stand (lib/ops-issues.mjs). The workflow
// is .github/workflows/ops-daily-email.yml.
//
//   node scripts/signals/ops-email.mjs --print         # print; send nothing
//   node scripts/signals/ops-email.mjs --html=<path>   # write the HTML; send nothing
//   node scripts/signals/ops-email.mjs                 # send
//   --file-issues     also file and comment on issues (the workflow passes it)
//   --dry-run         with --file-issues: print the issues, write nothing
//   --date=<date>     the Los Angeles date of the run (default: today)
//
// Env: POSTHOG_PERSONAL_API_TOKEN, POSTHOG_PROJECT_ID, SENTRY_READ_TOKEN,
// GOOGLE_PLAY_SA_JSON, GH_TOKEN; OPS_CF_ANALYTICS_TOKEN and OPS_CF_ZONE_ID for
// the server requests; SIGNALS_EMAIL_FROM, SIGNALS_SMTP_PASSWORD and
// OPS_EMAIL_TO (one or more addresses) for a send. A source without a key prints
// "not measured", and the email still goes out. A failed send exits 1.

import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {curlConfig, message, recipients} from './email-digest.mjs';
import {makeContext, scrub} from './lib/context.mjs';
import {addDays} from './lib/rules.mjs';
import {fileFlagged, readIssues, standing} from './lib/ops-issues.mjs';
import {GROUPS, WINDOWS, collect, judge, show} from './lib/ops-rows.mjs';

const shortDay = d =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
const list = xs =>
  xs.length < 2
    ? xs.join('')
    : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;

/** Everything the email says. Pure: the tests call it. */
export function buildModel({
  rows,
  dataThrough,
  issues = [],
  defects = null,
  production = '',
  warnings = [],
  nowMs,
}) {
  const over = rows.filter(r => r.level === 'over');
  const check = rows.filter(r => r.level === 'check');
  const missing = rows.filter(r => r.error);
  // A row that was flagged in the window before, and is not now.
  const back = rows.filter(
    r =>
      r.level === 'ok' &&
      ['over', 'check'].includes(judge(r, WINDOWS - 2).level),
  );
  const newest = rows.find(r => r.key === 'newest-anr');
  const lines = [
    ...over.map(r => {
      const old =
        r.key === 'google-anr' &&
        newest?.level === 'ok' &&
        newest.values.at(-1) < r.values.at(-1) / 2
          ? ` The newest build is at ${show(
              newest,
              newest.values.at(-1),
            )}, so older builds cause most of it.`
          : '';
      return {kind: 'Over the limit', text: `${r.label}: ${r.why}${old}`};
    }),
    ...check.map(r => ({kind: 'To check', text: `${r.label}: ${r.why}`})),
    ...back.map(r => ({
      kind: 'Back to normal',
      text: `${r.label}: ${show(r, r.values.at(-1))}, from ${show(
        r,
        r.values.at(-2),
      )}.`,
    })),
    ...missing.map(r => ({
      kind: 'Not measured',
      text: `${r.label}: ${r.error}.`,
    })),
  ];
  const parts = [
    over.length ? `${over.length} over the limit` : '',
    check.length ? `${check.length} to check` : '',
    missing.length ? `${missing.length} not measured` : '',
  ].filter(Boolean);
  const play = rows.find(r => r.key === 'google-anr')?.through;
  return {
    subject: `Qariah ops ${shortDay(dataThrough)}: ${
      parts.join(', ') || 'all OK'
    }`,
    through: `7 days through ${shortDay(dataThrough)}.${
      play && play !== dataThrough
        ? ` Google’s numbers run through ${shortDay(play)}.`
        : ''
    }`,
    lines,
    rows,
    issues: standing(issues, nowMs),
    defects,
    production,
    warnings,
  };
}

const defectText = d =>
  d
    ? `Defects that reached people in 7 days: ${d.now.length} (${
        d.before
      } in the 7 days before)${
        d.now.length ? `: ${list(d.now.map(n => `#${n}`))}` : ''
      }.`
    : 'Defects: the count failed today.';

export function renderText(m) {
  const L = [m.through, ''];
  if (!m.lines.length) L.push('Every number is inside its limit.');
  for (const l of m.lines) L.push(`- ${l.kind}: ${l.text}`);
  for (const [g, title] of Object.entries(GROUPS)) {
    L.push('', title);
    for (const r of m.rows.filter(x => x.group === g))
      L.push(
        `  ${r.label} (${r.sub}): ${
          r.error ? 'not measured' : r.values.map(v => show(r, v)).join(' · ')
        }`,
      );
  }
  L.push('', 'Issues from this report');
  if (!m.issues.length) L.push('  None.');
  for (const i of m.issues)
    L.push(
      `  #${i.number} ${i.title} (${i.since}): ${i.step}${
        i.said ? ` ${i.said}` : ''
      }`,
    );
  L.push('', m.production, defectText(m.defects));
  for (const w of m.warnings) L.push(w);
  return `${L.join('\n')}\n`;
}

const esc = s =>
  String(s ?? '').replace(
    /[&<>"]/g,
    c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c],
  );
const INK = '#1f2a26';
const DIM = '#55625c';
const LINE = '#e3e8e5';
const BAR = '#2f7d6b';
const TONE = {
  over: '#b3261e',
  check: '#8a5300',
  'Over the limit': '#b3261e',
  'To check': '#8a5300',
  'Not measured': '#8a5300',
};

/** Small bars as table cells: Gmail removes SVG. */
function bars(row) {
  // Crash-free people sits near 100%: draw the part that is not crash-free.
  const vs = row.values.map(v =>
    Number.isFinite(v) ? (row.floor ? 1 - v : v) : 0,
  );
  const max = Math.max(...vs) || 1;
  const cells = vs.map(v => {
    const h = Math.max(2, Math.round((v / max) * 20));
    return `<td valign="bottom" style="height:20px;padding:0 2px 0 0;vertical-align:bottom"><div style="width:8px;height:${h}px;line-height:${h}px;font-size:1px;background:${BAR};border-radius:2px 2px 0 0">&nbsp;</div></td>`;
  });
  return `<table role="presentation" cellpadding="0" cellspacing="0" align="right" style="border-collapse:collapse"><tr>${cells.join(
    '',
  )}</tr></table>`;
}

export function renderHtml(m) {
  const cell = `padding:9px 0 9px 10px;border-top:1px solid ${LINE};font-size:15px;white-space:nowrap;text-align:right`;
  const h2 = t =>
    `<div style="font-size:15px;font-weight:700;color:${INK};margin:22px 0 6px">${esc(
      t,
    )}</div>`;
  const row = r => {
    const tone = TONE[r.level];
    const last = r.error
      ? `<td colspan="3" style="${cell};font-size:13px;color:${DIM}">not measured</td>`
      : `<td style="${cell}">${bars(
          r,
        )}</td><td style="${cell};color:${DIM}">${esc(
          show(r, r.values.at(-2)),
        )}</td><td style="${cell};color:${tone ?? INK};font-weight:${
          tone ? 700 : 400
        }">${esc(show(r, r.values.at(-1)))}</td>`;
    return `<tr><td style="padding:9px 0;border-top:1px solid ${LINE};font-size:14px;line-height:1.3;color:${INK}">${esc(
      r.label,
    )}<div style="font-size:12px;color:${DIM}">${esc(
      r.sub,
    )}</div></td>${last}</tr>`;
  };
  const th = t =>
    `<th style="padding:0 0 6px 10px;font-size:12px;font-weight:600;color:${DIM};text-align:right;vertical-align:bottom">${t}</th>`;
  const table = Object.entries(GROUPS).flatMap(([g, title]) => [
    `<tr><td colspan="4" style="padding:18px 0 6px;font-size:14px;font-weight:700;color:${INK}">${esc(
      title,
    )}</td></tr>`,
    ...m.rows.filter(r => r.group === g).map(row),
  ]);
  const top = m.lines.length
    ? `<ul style="margin:12px 0 0;padding-left:18px;font-size:14px;line-height:1.45;color:${INK}">${m.lines
        .map(
          l =>
            `<li style="margin:4px 0"><b style="color:${
              TONE[l.kind] ?? INK
            }">${esc(l.kind)}:</b> ${esc(l.text)}</li>`,
        )
        .join('')}</ul>`
    : `<p style="margin:12px 0 0;font-size:14px;color:${INK}">Every number is inside its limit.</p>`;
  const issues = m.issues.length
    ? m.issues
        .map(
          i =>
            `<div style="border-top:1px solid ${LINE};padding:9px 0;font-size:14px;line-height:1.4;color:${INK}"><a href="${esc(
              i.url,
            )}" style="color:${BAR};font-weight:600">#${i.number}</a> ${esc(
              i.title,
            )} <span style="color:${DIM}">(${esc(
              i.since,
            )})</span><div style="color:${i.open ? INK : DIM}"><b>${esc(
              i.step,
            )}</b>${i.said ? ` ${esc(i.said)}` : ''}</div></div>`,
        )
        .join('')
    : `<div style="font-size:14px;color:${DIM}">None.</div>`;
  const small = t =>
    `<div style="font-size:12px;line-height:1.45;color:${DIM};margin-top:8px">${esc(
      t,
    )}</div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f4f6f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif">
<div style="max-width:600px;margin:0 auto;padding:12px;box-sizing:border-box">
<div style="background:#fff;border:1px solid ${LINE};border-radius:8px;padding:16px">
<div style="font-size:18px;font-weight:700;color:${INK}">Qariah ops</div>
<div style="font-size:12px;color:${DIM};margin-top:2px">${esc(m.through)}</div>
${top}
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;margin-top:14px">
<tr><th></th>${th('5 weeks')}${th('7 days<br>before')}${th(
    'Last<br>7 days',
  )}</tr>
${table.join('\n')}
</table>
${h2('Issues from this report')}
${issues}
${h2('Production')}
<div style="font-size:14px;line-height:1.45;color:${INK}">${esc(
    m.production,
  )} ${esc(defectText(m.defects))}</div>
${m.warnings.map(small).join('')}
${small(
  'Requests: Cloudflare. ANR: Google Play. Crash-free: Sentry. Slow start and no sound: PostHog, without our test devices. A start in the background does not count. A start that iOS paused for over a minute does not count as a slow start.',
)}
</div></div></body></html>
`;
}

/** The defects that reached people: the last 7 days, and the 7 days before. */
async function readDefects(ctx) {
  const run = (from, to) =>
    ctx.runScript([
      'scripts/escaped-defects.mjs',
      `--since=${from}`,
      `--until=${to}`,
      '--json',
    ]);
  const to = ctx.dataThrough;
  const now = await run(addDays(to, -6), to);
  const before = await run(addDays(to, -13), addDays(to, -7));
  return {
    now: now.escaped.map(e => e.number),
    before: before.escaped.length,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = k =>
    args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? '';
  const now = new Date();
  const nowMs = now.getTime();
  const ctx = makeContext({date: opt('date') || undefined, now});
  const {rows, newest} = await collect(ctx);
  for (const r of rows.filter(x => x.error))
    console.log(`::warning::${r.key} not measured: ${r.error}`);

  // A GitHub failure must not stop the numbers: the email says what is missing.
  const warnings = [];
  const guard = async (what, fn, fallback) => {
    try {
      return await fn();
    } catch (e) {
      console.log(`::warning::${what}: ${scrub(e?.message || String(e))}`);
      warnings.push(`${what} failed today.`);
      return fallback;
    }
  };
  let issues = await guard(
    'The read of the issues',
    () => readIssues(nowMs),
    null,
  );
  // Without the list, a new issue could be a copy: file nothing.
  if (issues && args.includes('--file-issues')) {
    const filed = await guard(
      'The issue step',
      () =>
        fileFlagged(rows, issues, {
          date: ctx.date,
          through: ctx.dataThrough,
          nowMs,
          dryRun: args.includes('--dry-run'),
        }),
      [],
    );
    issues = [...filed, ...issues];
  }
  const defects = await guard('The defect count', () => readDefects(ctx), null);

  const ios = ctx.cfg.productionBuilds?.ios;
  const m = buildModel({
    rows,
    dataThrough: ctx.dataThrough,
    issues: issues ?? [],
    defects,
    production: `Live now: Android ${newest ?? '—'}${
      ctx.cfg.active ? ' (in a staged rollout)' : ''
    }, iPhone ${ios?.build ?? '—'}.`,
    warnings,
    nowMs,
  });
  const text = renderText(m);
  const html = renderHtml(m);
  if (opt('html')) writeFileSync(opt('html'), html);
  if (args.includes('--print')) console.log(`Subject: ${m.subject}\n\n${text}`);
  if (opt('html') || args.includes('--print')) return;

  const from = process.env.SIGNALS_EMAIL_FROM;
  const password = process.env.SIGNALS_SMTP_PASSWORD;
  const to = recipients(process.env.OPS_EMAIL_TO);
  if (!from || !password || !to.length)
    throw new Error(
      'not sent: set SIGNALS_EMAIL_FROM, SIGNALS_SMTP_PASSWORD and OPS_EMAIL_TO',
    );
  const dir = mkdtempSync(join(tmpdir(), 'ops-email-'));
  const mail = join(dir, 'mail.eml');
  try {
    writeFileSync(mail, message({from, to, subject: m.subject, text, html}));
    const r = spawnSync('curl', ['--config', '-', '--upload-file', mail], {
      input: curlConfig({from, password, to}),
      encoding: 'utf8',
    });
    // curl names the failure; its config (the password) is not in its output.
    if (r.status !== 0)
      throw new Error(
        `curl ${r.status}: ${String(r.stderr).trim().slice(0, 300)}`,
      );
    console.log(`Email sent: "${m.subject}" to ${to.length} recipient(s).`);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(err => {
    console.error(`ops email failed: ${scrub(err?.message || String(err))}`);
    process.exit(1);
  });
