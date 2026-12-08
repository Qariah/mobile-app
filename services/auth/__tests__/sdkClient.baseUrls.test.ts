// @ai
// The SDK client sends QuranReflect calls to the host of the QF environment.
// A prelive token gets 401 from the production QuranReflect host.

const mockCreatePublicClient = jest.fn((_cfg: unknown) => ({}));

jest.mock('@quranjs/api/public', () => ({
  createPublicClient: (cfg: unknown) => mockCreatePublicClient(cfg),
}));

jest.mock('../tokenStore', () => ({
  loadTokens: jest.fn(),
  saveTokens: jest.fn(),
  clearTokens: jest.fn(),
}));

type Services = {authBaseUrl?: string; quranReflectBaseUrl?: string};

function servicesFor(env: string): Services {
  const prev = process.env.EXPO_PUBLIC_QF_ENV;
  process.env.EXPO_PUBLIC_QF_ENV = env;
  try {
    let services: Services = {};
    jest.isolateModules(() => {
      mockCreatePublicClient.mockClear();
      const {getQfSdk} = require('../sdkClient');
      getQfSdk();
      const cfg = mockCreatePublicClient.mock.calls[0][0] as {
        services: Services;
      };
      services = cfg.services;
    });
    return services;
  } finally {
    if (prev === undefined) delete process.env.EXPO_PUBLIC_QF_ENV;
    else process.env.EXPO_PUBLIC_QF_ENV = prev;
  }
}

describe('getQfSdk service URLs', () => {
  it('sends QuranReflect calls to the prelive host on a prelive build', () => {
    const s = servicesFor('prelive');
    expect(s.authBaseUrl).toBe('https://apis-prelive.quran.foundation/auth');
    expect(s.quranReflectBaseUrl).toBe(
      'https://apis-prelive.quran.foundation/quran-reflect',
    );
  });

  it('keeps the SDK default QuranReflect host on a production build', () => {
    const s = servicesFor('production');
    expect(s.authBaseUrl).toBe('https://apis.quran.foundation/auth');
    expect(s.quranReflectBaseUrl).toBe(
      'https://apis.quran.foundation/quran-reflect',
    );
  });
});
