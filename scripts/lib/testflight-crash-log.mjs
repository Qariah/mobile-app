// @ai
//
// scripts/lib/testflight-crash-log.mjs
// ------------------------------------
// Reads the crash log of a TestFlight crash submission (the App Store Connect
// relationship betaFeedbackCrashSubmissions/{id}/crashLog, attribute `logText`)
// and makes a short summary for the GitHub issue.
//
// The full log is about 28 KB and has every thread. A person who triages the
// issue needs only the build, the device, the OS, the exception and the frames
// of the crashed thread. The summary keeps those parts. The full log stays in
// App Store Connect.
//
// The log is the Apple text crash report ("Report Version: 104"). Example:
//
//   Hardware Model:      iPhone16,1
//   Version:             3.2.2 (1974)
//   OS Version:          iPhone OS 27.0 (24A437)
//   Exception Type:  EXC_CRASH (SIGABRT)
//   Triggered by Thread:  0
//   Thread 0 Crashed:
//   0   libsystem_kernel.dylib   0x00000002537921fc __pthread_kill + 8

/** The maximum number of frames of the crashed thread in the summary. */
export const MAX_FRAMES = 25;

// The header fields that the summary keeps, in this order.
const HEADER_FIELDS = [
  'Incident Identifier',
  'Hardware Model',
  'Identifier',
  'Version',
  'OS Version',
  'Exception Type',
  'Exception Codes',
  'Exception Subtype',
  'Exception Message',
  'Termination Reason',
  'Triggered by Thread',
];

/** The value of one "Name:   value" header line, or null. */
function headerValue(lines, name) {
  const prefix = `${name}:`;
  const line = lines.find(l => l.startsWith(prefix));
  return line ? line.slice(prefix.length).trim() || null : null;
}

/**
 * The frame lines of one section: the lines after the line that `start`
 * matches, up to the first empty line. → [] when no line matches.
 */
function sectionLines(lines, start) {
  const i = lines.findIndex(l => start.test(l));
  if (i < 0) return [];
  const out = [];
  for (let j = i + 1; j < lines.length && lines[j].trim() !== ''; j++) {
    out.push(lines[j].replace(/\s+$/, ''));
  }
  return out;
}

/**
 * Parse an Apple text crash report.
 *
 * → {header: {name: value}, process, crashedThread, frames, firstAppFrame,
 *    lastExceptionFrames}, or null when the text is not a crash report.
 * `frames` holds the lines of the crashed thread. `firstAppFrame` is the first
 * of those frames that is in the app binary (the image name is the process
 * name). `lastExceptionFrames` holds the "Last Exception Backtrace" lines when
 * the log has them (an uncaught Objective-C exception).
 */
export function parseCrashLog(text) {
  const raw = String(text || '');
  if (!raw.trim()) return null;
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const header = {};
  for (const name of HEADER_FIELDS) {
    const v = headerValue(lines, name);
    if (v) header[name] = v;
  }
  // "Process:             Qariah [49010]" → "Qariah"
  const proc = headerValue(lines, 'Process');
  const process = proc ? proc.replace(/\s*\[\d+\]\s*$/, '') : null;

  const crashedLine = lines.find(l => /^Thread \d+ Crashed:/.test(l));
  const crashedThread = crashedLine
    ? Number(crashedLine.match(/^Thread (\d+)/)[1])
    : null;
  const frames = sectionLines(lines, /^Thread \d+ Crashed:/);
  const lastExceptionFrames = sectionLines(lines, /^Last Exception Backtrace:/);
  if (!Object.keys(header).length && !frames.length) return null;

  const frameImage = f => (f.match(/^\d+\s+(\S+)/) || [])[1] || null;
  const firstAppFrame =
    (process && frames.find(f => frameImage(f) === process)) || null;

  return {
    header,
    process,
    crashedThread,
    frames,
    firstAppFrame,
    lastExceptionFrames,
  };
}

// A frame line in a Markdown code block: collapse the column gap and make sure
// that the line cannot close the block.
function cleanFrame(f) {
  return f.replace(/\t/g, ' ').replace(/ {2,}/g, '  ').replace(/```/g, "'''");
}

function frameBlock(frames, max) {
  const shown = frames.slice(0, max).map(cleanFrame);
  if (frames.length > max) shown.push(`… ${frames.length - max} more frames`);
  return '```text\n' + shown.join('\n') + '\n```';
}

/**
 * The Markdown "Crash log" section of an issue body.
 *
 * `log` is the crash log text, or null. `error` is the reason when the log
 * could not be read. The section always appears for a crash, so a missing log
 * is visible and not silent.
 */
export function crashLogSection(log, {error = null, max = MAX_FRAMES} = {}) {
  if (error) {
    return `\n### Crash log\n_The crash log was not read: ${String(error).slice(
      0,
      200,
    )}. Open the submission in App Store Connect._\n`;
  }
  const p = parseCrashLog(log);
  if (!p) {
    return '\n### Crash log\n_App Store Connect gave no crash log for this submission._\n';
  }
  const h = p.header;
  const row = (name, label = name) =>
    h[name] ? `- **${label}:** \`${h[name].replace(/`/g, "'")}\`` : null;
  const rows = [
    row('Version', 'App version (build)'),
    row('Identifier', 'Bundle'),
    row('Hardware Model', 'Device'),
    row('OS Version', 'OS'),
    row('Exception Type', 'Exception'),
    row('Exception Subtype'),
    row('Exception Message'),
    row('Termination Reason'),
    p.crashedThread != null ? `- **Crashed thread:** ${p.crashedThread}` : null,
    p.firstAppFrame
      ? `- **First app frame:** \`${cleanFrame(p.firstAppFrame).replace(
          /`/g,
          "'",
        )}\``
      : null,
    row('Incident Identifier', 'Incident'),
  ].filter(Boolean);
  let out = `\n### Crash log\n${rows.join('\n')}\n`;
  if (p.lastExceptionFrames.length) {
    out += `\n**Last exception backtrace**\n${frameBlock(
      p.lastExceptionFrames,
      max,
    )}\n`;
  }
  if (p.frames.length) {
    out += `\n**Thread ${p.crashedThread ?? '?'} (crashed)**\n${frameBlock(
      p.frames,
      max,
    )}\n`;
  }
  out +=
    '\n_Summary of the crash log. The full log is in App Store Connect._\n';
  return out;
}
