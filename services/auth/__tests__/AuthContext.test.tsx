// @ai
// TECH_DEBT #244 (M1) — AuthContext follows the token refresh after mount.
//
// Before M1, AuthContext read the sign-in state only at mount. A refresh that
// cleared the tokens left Settings at "Signed in", and a server error during a
// refresh signed the user out. These tests drive the real qfOAuth module with
// an in-memory token store and a mock `fetch`.

import React from 'react';
import {act, render, waitFor} from '@testing-library/react-native';

const mockSecureStore = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 'AFTER_FIRST_UNLOCK',
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  getItemAsync: jest.fn(
    async (key: string) => mockSecureStore.get(key) ?? null,
  ),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

jest.mock('expo-web-browser', () => ({
  maybeCompleteAuthSession: jest.fn(),
  openAuthSessionAsync: jest.fn(),
}));

jest.mock('../pkce', () => ({
  generateCodeVerifier: () => 'test-verifier',
  generateCodeChallenge: async () => 'test-challenge',
  generateRandomHex: () => 'test-state',
}));

jest.mock('../config', () => ({
  getQfOAuthConfig: () => ({
    env: 'prelive',
    clientId: 'test-client',
    clientSecret: null,
    redirectUri: 'test-scheme://callback',
    scopes: ['openid'],
    endpoints: {
      authorize: 'https://auth.example.invalid/oauth2/auth',
      token: 'https://auth.example.invalid/oauth2/token',
    },
  }),
}));

const mockMarkAccountCheckPending = jest.fn(async () => undefined);
const mockEnsureAccountVerified = jest.fn(async () => ({kind: 'ok'}));

jest.mock('@/services/userState/accountCleanup', () => ({
  markAccountCheckPending: () => mockMarkAccountCheckPending(),
  ensureAccountVerified: () => mockEnsureAccountVerified(),
}));

import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import {AuthProvider, useAuth, type AuthContextValue} from '../AuthContext';
import {getValidAccessToken} from '../qfOAuth';
import {loadTokens, saveTokens} from '../tokenStore';

const fetchMock = jest.fn();

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

let latest: AuthContextValue | null = null;

function Probe() {
  latest = useAuth();
  return null;
}

async function mountSignedInWithExpiredToken(): Promise<void> {
  await saveTokens({
    accessToken: 'expired-access',
    refreshToken: 'rt-1',
    idToken: null,
    expiresAt: Date.now() - 1_000,
  });
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  await waitFor(() => expect(latest?.status).toBe('authenticated'));
}

const openAuthSession = WebBrowser.openAuthSessionAsync as jest.Mock;

async function mountWithSession(signedIn: boolean): Promise<void> {
  if (signedIn) {
    await saveTokens({
      accessToken: 'access-1',
      refreshToken: 'rt-1',
      idToken: null,
      expiresAt: Date.now() + 3_600_000,
    });
  }
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  await waitFor(() =>
    expect(latest?.status).toBe(signedIn ? 'authenticated' : 'unauthenticated'),
  );
}

async function attemptSignIn(): Promise<void> {
  await act(async () => {
    await latest?.signIn();
  });
}

beforeEach(() => {
  mockSecureStore.clear();
  openAuthSession.mockReset();
  mockMarkAccountCheckPending.mockReset().mockResolvedValue(undefined);
  mockEnsureAccountVerified.mockReset().mockResolvedValue({kind: 'ok'});
  fetchMock.mockReset();
  (globalThis as {fetch: unknown}).fetch = fetchMock;
  latest = null;
});

describe('AuthContext — M1 refresh state', () => {
  it('stays signed in and flags a transient failure on a 503', async () => {
    await mountSignedInWithExpiredToken();
    fetchMock.mockResolvedValue(jsonResponse(503, {}));

    await act(async () => {
      await getValidAccessToken();
    });

    expect(latest?.status).toBe('authenticated');
    expect(latest?.tokenRefreshFailed).toBe(true);
    expect(await loadTokens()).not.toBeNull();
  });

  it('clears the transient flag after a later refresh succeeds', async () => {
    await mountSignedInWithExpiredToken();
    fetchMock.mockResolvedValueOnce(jsonResponse(503, {}));
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        access_token: 'access-2',
        refresh_token: 'rt-2',
        expires_in: 3600,
        token_type: 'bearer',
      }),
    );

    await act(async () => {
      await getValidAccessToken();
    });
    await act(async () => {
      await getValidAccessToken();
    });

    expect(latest?.status).toBe('authenticated');
    expect(latest?.tokenRefreshFailed).toBe(false);
  });

  it('moves to unauthenticated when the token endpoint rejects the refresh', async () => {
    await mountSignedInWithExpiredToken();
    fetchMock.mockResolvedValue(jsonResponse(400, {error: 'invalid_grant'}));

    await act(async () => {
      await getValidAccessToken();
    });

    expect(latest?.status).toBe('unauthenticated');
    expect(latest?.tokenRefreshFailed).toBe(false);
    expect(await loadTokens()).toBeNull();
  });
});

describe('AuthContext — #1930 a sign-in that does not complete', () => {
  it.each(['cancel', 'dismiss'])(
    'stays signed in when a second sign-in ends with %s',
    async type => {
      await mountWithSession(true);
      openAuthSession.mockResolvedValue({type});

      await attemptSignIn();

      expect(latest?.status).toBe('authenticated');
      expect(latest?.lastError).toBeNull();
      expect((await loadTokens())?.accessToken).toBe('access-1');
      // The attempt opened the account check; the kept session closes it.
      expect(mockMarkAccountCheckPending).toHaveBeenCalledTimes(1);
      expect(mockEnsureAccountVerified).toHaveBeenCalledTimes(1);
    },
  );

  it('stays signed in and shows the error when a second sign-in fails', async () => {
    await mountWithSession(true);
    openAuthSession.mockResolvedValue({
      type: 'success',
      url: 'test-scheme://callback?error=access_denied',
    });

    await attemptSignIn();

    expect(latest?.status).toBe('authenticated');
    expect(latest?.lastError).toBe('access_denied');
  });

  it('stays signed in when the account check fails after a cancel', async () => {
    await mountWithSession(true);
    openAuthSession.mockResolvedValue({type: 'cancel'});
    mockEnsureAccountVerified.mockRejectedValueOnce(new Error('offline'));

    await attemptSignIn();

    expect(latest?.status).toBe('authenticated');
  });

  it('stays signed out when the first sign-in is cancelled', async () => {
    await mountWithSession(false);
    openAuthSession.mockResolvedValue({type: 'cancel'});

    await attemptSignIn();

    expect(latest?.status).toBe('unauthenticated');
    expect(latest?.lastError).toBeNull();
    expect(mockEnsureAccountVerified).not.toHaveBeenCalled();
  });

  it('is signed out when the session ended during the attempt', async () => {
    await mountWithSession(true);
    openAuthSession.mockImplementation(async () => {
      mockSecureStore.clear();
      return {type: 'cancel'};
    });

    await attemptSignIn();

    expect(latest?.status).toBe('unauthenticated');
  });

  it('does not stay at loading when the stored session cannot be read', async () => {
    await mountWithSession(true);
    openAuthSession.mockResolvedValue({type: 'cancel'});
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(
      new Error('keychain locked'),
    );

    await attemptSignIn();

    expect(latest?.status).toBe('unauthenticated');
  });
});

describe('AuthContext — #1940 a second sign-in with another account', () => {
  it('opens the account check again after the new tokens are stored', async () => {
    await mountWithSession(true);
    openAuthSession.mockResolvedValue({
      type: 'success',
      url: 'test-scheme://callback?code=code-b&state=test-state',
    });
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        access_token: 'access-b',
        refresh_token: 'rt-b',
        expires_in: 3600,
        token_type: 'bearer',
      }),
    );
    // The stored access token at each step.
    const steps: string[] = [];
    mockMarkAccountCheckPending.mockImplementation(async () => {
      steps.push(`open:${(await loadTokens())?.accessToken}`);
      return undefined;
    });
    mockEnsureAccountVerified.mockImplementation(async () => {
      steps.push(`check:${(await loadTokens())?.accessToken}`);
      return {kind: 'ok'};
    });

    await attemptSignIn();

    expect(latest?.status).toBe('authenticated');
    expect(steps).toEqual(['open:access-1', 'open:access-b', 'check:access-b']);
  });
});
