#!/usr/bin/env node
// @ai
//
// scripts/play-version-code.mjs — the Play version code of an Android store file (#1763).
// The rule and the reason are in scripts/lib/play-version-code.mjs. Read only.
//
//   node scripts/play-version-code.mjs internal
//       prints the version code of the internal-beta AAB of HEAD. android-archive.sh uses it
//       for a --bundle build that is not a store build.
//   node scripts/play-version-code.mjs of <file.aab>
//       prints the version code in the manifest of an AAB.
//   node scripts/play-version-code.mjs check --version-code=<n> [--sha256=<hex> | --aab=<path>]
//       reads the bundles that Play holds. Exit 0 = the code is free, or Play holds this exact
//       file. Exit 3 = Play holds the code with another file, so an upload would fail.
//
// Exit 1 = an error (git, the AAB, or Play did not answer). Exit 2 = usage error.

import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  aabVersionCode,
  internalVersionCode,
  listPlayBundles,
  playCodeRefusal,
  playCodeState,
} from './lib/play-version-code.mjs';
import {sha256File} from './lib/release-artifacts.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const git = (...a) =>
  execFileSync('git', ['-C', here, ...a], {
    encoding: 'utf8',
    maxBuffer: 64e6,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

function usage(msg) {
  console.error(`❌ ${msg}`);
  console.error(
    'usage: play-version-code.mjs internal | of <file.aab> | check --version-code=<n> [--sha256=<hex> | --aab=<path>]',
  );
  process.exit(2);
}

/** Is HEAD a head that qariah-main had (its first-parent history)? */
function onMain() {
  const head = git('rev-parse', 'HEAD');
  return git('rev-list', '--first-parent', 'origin/qariah-main')
    .split('\n')
    .includes(head);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = Object.fromEntries(
    rest
      .map(a => a.match(/^--([^=]+)=(.*)$/))
      .filter(Boolean)
      .map(m => [m[1], m[2]]),
  );
  if (cmd === 'internal') {
    // generate-version.js takes BUILD_NUMBER as it is, so the number would move two times.
    if (process.env.BUILD_NUMBER) usage('unset BUILD_NUMBER first');
    const {buildNumber} = createRequire(import.meta.url)(
      join(here, 'generate-version.js'),
    );
    console.log(internalVersionCode({build: buildNumber, onMain: onMain()}));
  } else if (cmd === 'of') {
    if (!rest[0]) usage('of needs an .aab');
    console.log(aabVersionCode(rest[0]));
  } else if (cmd === 'check') {
    const versionCode = flags['version-code'];
    if (!/^\d+$/.test(String(versionCode)))
      usage('check needs --version-code=<n>');
    if (flags.sha256 && !/^[0-9a-f]{64}$/i.test(flags.sha256))
      usage('--sha256 must be 64 hex characters');
    const sha256 = flags.sha256 || (flags.aab ? sha256File(flags.aab) : '');
    const bundles = await listPlayBundles();
    const refusal = playCodeRefusal({versionCode, sha256, bundles});
    if (refusal) {
      console.error(`TAKEN: ${refusal}.`);
      process.exitCode = 3;
      return;
    }
    console.log(
      playCodeState({versionCode, sha256, bundles}).state === 'same'
        ? `SAME: Play already holds this file as version code ${versionCode}.`
        : `FREE: Play holds no bundle with version code ${versionCode}.`,
    );
  } else usage(cmd ? `unknown command "${cmd}"` : 'no command');
}

main().catch(e => {
  console.error(`❌ ${String(e.message || e).slice(0, 300)}`);
  process.exit(1);
});
