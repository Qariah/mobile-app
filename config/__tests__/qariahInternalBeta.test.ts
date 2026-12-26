// @ai Qariah (#1839) — the internal-beta build switch and the Goals flags.
//
// Goals soaks in the internal beta (owner, 2026-12-20). The flags `goals` and
// `goalsSync` must be on only when an archive script marks the build as an
// internal beta (EXPO_PUBLIC_QARIAH_INTERNAL_BETA=1), and off in every other
// build: the public beta, production, and a build with no mark.

import {isInternalBetaBuild} from '../qariahInternalBeta';

const ENV = 'EXPO_PUBLIC_QARIAH_INTERNAL_BETA';

type Flags = typeof import('../qariahFeatureFlags');

/** Load the flag module again, with `value` as the build mark. */
function flagsWith(value: string | undefined): Flags {
  const saved = process.env[ENV];
  if (value === undefined) delete process.env[ENV];
  else process.env[ENV] = value;
  try {
    let mod: Flags | undefined;
    jest.isolateModules(() => {
      mod = jest.requireActual<Flags>('../qariahFeatureFlags');
    });
    return mod as Flags;
  } finally {
    if (saved === undefined) delete process.env[ENV];
    else process.env[ENV] = saved;
  }
}

describe('isInternalBetaBuild', () => {
  it('is on only for the exact value 1', () => {
    expect(isInternalBetaBuild('1')).toBe(true);
  });

  it.each([undefined, '', '0', 'true', 'TRUE', 'yes', ' 1', '1 ', '01'])(
    'fails closed for %p',
    value => {
      expect(isInternalBetaBuild(value)).toBe(false);
    },
  );

  it('reads the build mark when no value is given', () => {
    const saved = process.env[ENV];
    try {
      process.env[ENV] = '1';
      expect(isInternalBetaBuild()).toBe(true);
      process.env[ENV] = '';
      expect(isInternalBetaBuild()).toBe(false);
      delete process.env[ENV];
      expect(isInternalBetaBuild()).toBe(false);
    } finally {
      if (saved === undefined) delete process.env[ENV];
      else process.env[ENV] = saved;
    }
  });
});

describe('the Goals flags follow the internal-beta mark', () => {
  it('turns goals and goalsSync on in a marked internal-beta build', () => {
    const {qariahFeatureFlags, isQariahFeatureEnabled} = flagsWith('1');
    expect(qariahFeatureFlags.goals).toBe(true);
    expect(qariahFeatureFlags.goalsSync).toBe(true);
    expect(isQariahFeatureEnabled('goals')).toBe(true);
  });

  it.each([
    [
      'a build with no mark (a public beta, production or a dev build)',
      undefined,
    ],
    ['an archive that sets the mark empty', ''],
    ['a wrong value', 'true'],
  ])('keeps goals and goalsSync off in %s', (_label, value) => {
    const {qariahFeatureFlags, isQariahFeatureEnabled} = flagsWith(value);
    expect(qariahFeatureFlags.goals).toBe(false);
    expect(qariahFeatureFlags.goalsSync).toBe(false);
    expect(isQariahFeatureEnabled('goals')).toBe(false);
    expect(isQariahFeatureEnabled('goalsSync')).toBe(false);
  });

  it('changes no other flag', () => {
    const on = flagsWith('1').qariahFeatureFlags;
    const off = flagsWith(undefined).qariahFeatureFlags;
    const rest = (f: Record<string, boolean>) =>
      Object.fromEntries(
        Object.entries(f).filter(([k]) => k !== 'goals' && k !== 'goalsSync'),
      );
    expect(rest(on)).toEqual(rest(off));
  });
});
