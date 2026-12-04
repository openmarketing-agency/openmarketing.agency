import { afterEach, expect, test } from 'bun:test';
import { appReleaseUrl } from '../../src/app-manager/core/release-base';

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
