// @ai-generated
// Qariah (#2168): only services/goals/goalsSwitch.ts reads the build flags of
// Goals. A direct read would show Goals in production.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

it('reads the flags goals and goalsSync in the switch only', () => {
  const files = execFileSync(
    'git',
    [
      'grep',
      '-l',
      '--untracked',
      '-e',
      'ahFeatureFlags',
      '--',
      '*.ts',
      '*.tsx',
    ],
    {encoding: 'utf8'},
  )
    .trim()
    .split('\n')
    .filter(file => !file.includes('__tests__'));
  expect(files.length).toBeGreaterThan(5);
  const read =
    /(isQariahFeatureEnabled\(\s*|qariahFeatureFlags(\.|\[))['"]?goals(Sync)?\b/;
  expect(files.filter(f => read.test(readFileSync(f, 'utf8')))).toEqual([
    'services/goals/goalsSwitch.ts',
  ]);
});
