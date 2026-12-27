// @ai Qariah (#1917) — the QF sign-in asks for `activity_day` only when the
// build has Goals sync. A public beta or production build does not use it.

import {getQfOAuthConfig} from '../config';

let mockSyncOn = false;
jest.mock('@/services/goals/goalsSwitch', () => ({
  isGoalsSyncOn: () => mockSyncOn,
}));

function scopesWith(goalsSync: boolean): string[] {
  mockSyncOn = goalsSync;
  return getQfOAuthConfig().scopes;
}

describe('the QF sign-in scopes follow the goalsSync flag', () => {
  it('does not ask for activity_day when goalsSync is off', () => {
    expect(scopesWith(false)).not.toContain('activity_day');
  });

  it('asks for activity_day one time when goalsSync is on', () => {
    const scopes = scopesWith(true);
    expect(scopes.filter(s => s === 'activity_day')).toHaveLength(1);
  });

  it('changes no other scope', () => {
    const off = scopesWith(false);
    expect(off).toEqual(expect.arrayContaining(['openid', 'offline_access']));
    expect(scopesWith(true).filter(s => s !== 'activity_day')).toEqual(off);
  });
});
