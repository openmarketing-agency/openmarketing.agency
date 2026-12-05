import { afterEach, expect, spyOn, test } from 'bun:test';
import { appReleaseUrl, defaultAppReleaseUrl, savedReleaseUrl } from '../../src/app-manager/core/release-base';
import { fetchChannel } from '../../src/app-manager/update/channels';

const saved = process.env.OMA_R2_PUBLIC_URL;
afterEach(() => { if (saved === undefined) delete process.env.OMA_R2_PUBLIC_URL; else process.env.OMA_R2_PUBLIC_URL = saved; });

test('new and legacy app-manager configs use the live release host', () => {
  delete process.env.OMA_R2_PUBLIC_URL;
  expect(appReleaseUrl()).toBe('https://release.openmarketing.agency');
  expect(appReleaseUrl(null)).toBe('https://release.openmarketing.agency');
  expect(appReleaseUrl('https://releases.openmarketing.agency')).toBe('https://release.openmarketing.agency');
  expect(appReleaseUrl('https://releases.openmarketing.agency/')).toBe('https://release.openmarketing.agency');
});

test('an explicit release URL and the shared R2 override are kept', () => {
  expect(appReleaseUrl('https://mirror.example.test/oma/')).toBe('https://mirror.example.test/oma');
  process.env.OMA_R2_PUBLIC_URL = 'https://r2.example.test';
  expect(appReleaseUrl('https://releases.openmarketing.agency')).toBe('https://r2.example.test');
});

test('init never saves an environment override, so later reads follow the current environment', () => {
  process.env.OMA_R2_PUBLIC_URL = 'https://r2-during-init.example.test';
  const stored = savedReleaseUrl();
  expect(stored).toBe(defaultAppReleaseUrl);
  expect(appReleaseUrl(stored)).toBe('https://r2-during-init.example.test');
  process.env.OMA_R2_PUBLIC_URL = 'https://r2-later.example.test';
  expect(appReleaseUrl(stored)).toBe('https://r2-later.example.test');
  delete process.env.OMA_R2_PUBLIC_URL;
  expect(appReleaseUrl(stored)).toBe('https://release.openmarketing.agency');
  expect(savedReleaseUrl('https://mirror.example.test/')).toBe('https://mirror.example.test');
});

test('a legacy config requests the channel feed and its signature from the live host', async () => {
  delete process.env.OMA_R2_PUBLIC_URL;
  const urls: string[] = [];
  const mock = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    return new Response('{}');
  }, { preconnect: fetch.preconnect }));
  try {
    const ctx = { timeout: 1000, config: async () => ({ channel: 'stable', release_url: 'https://releases.openmarketing.agency' }) };
    await expect(fetchChannel(ctx as never)).rejects.toThrow('signature');
  } finally { mock.mockRestore(); }
  expect(urls.sort()).toEqual(['https://release.openmarketing.agency/channels/stable.json', 'https://release.openmarketing.agency/channels/stable.json.sig']);
});
