// SPDX-License-Identifier: MIT
// Tests of the `see_also` route check (W4c): `npm test`. Uses a synthetic route index, so it runs
// without a Koregen checkout (CI); the real check runs in `npm run validate`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSeeAlso, loadKoregenRoutes, type RouteIndex } from './see-also-routes';
import type { Measure } from '../validator/schema';

const routes: RouteIndex = {
  dir: '/fake', commit: 'a'.repeat(40),
  files: new Set(['site/app/briefs/cbam/page.jsx', 'site/app/grid-ef/page.internal.jsx', 'site/app/data/page.showcase.jsx', 'site/app/post/[slug]/page.jsx']),
};
const m = (...paths: string[]) => ({ id: 'kz-0', see_also: paths.map((path) => ({ site: 'koregen', path, label: { ru: 'x', en: 'x' } })) }) as unknown as Measure;

test('a public page passes; no links is fine', () => {
  assert.deepEqual(checkSeeAlso(m('/briefs/cbam'), routes), []);
  assert.deepEqual(checkSeeAlso({ id: 'kz-0' } as Measure, routes), []);
});
test('a missing page fails', () => {
  assert.match(checkSeeAlso(m('/briefs/no-such'), routes)[0], /no such page on Koregen main/);
});
test('internal (lock-only) and showcase pages fail with the reason', () => {
  assert.match(checkSeeAlso(m('/grid-ef'), routes)[0], /internal page .*not on koregen-energy\.com/);
  assert.match(checkSeeAlso(m('/data'), routes)[0], /showcase/);
});
test('dynamic routes, bad paths and duplicates fail', () => {
  assert.equal(checkSeeAlso(m('/post'), routes).length, 1);
  assert.match(checkSeeAlso(m('/briefs/cbam/'), routes)[0], /path must look like/);
  assert.match(checkSeeAlso(m('/briefs/cbam', '/briefs/cbam'), routes)[0], /duplicate/);
});
test('no Koregen checkout → null (route check skipped)', () => {
  assert.equal(loadKoregenRoutes('/nonexistent-koregen'), null);
});
