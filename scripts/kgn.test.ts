// SPDX-License-Identifier: MIT
// Tests of `kgn:<cc>#<key>` refs (Koregen platform numbers, library/<cc>/platform.yaml): `npm test`.
// Runs on the real tree, so it also proves the synced file loads and resolves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLibrary, loadMeasureFiles } from '../validator/load';
import { compute, discountRateOf, makeResolver, resolveRefDetail, withDiscountRate } from '../validator/compute';
import type { Library, Measure } from '../validator/schema';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const library = loadLibrary(ROOT, 'kz');
const kz3 = loadMeasureFiles(ROOT, 'kz').find((f) => f.measure.id === 'kz-3')!.measure;
const resolveKz3 = makeResolver(kz3, library);
// kz-3 cites kgn:kz#grid_ef_avg since W4a2; the swap tests need a measure still on res:coal#ef.
const kz5 = loadMeasureFiles(ROOT, 'kz').find((f) => f.measure.id === 'kz-5')!.measure;
const gridRow = () => library.platform!.rows.find((r) => r.key === 'grid_ef_avg')!;
const swap = (m: Measure, ref: string) => JSON.parse(JSON.stringify(m).replaceAll('"res:coal#ef"', JSON.stringify(ref))) as Measure;

test('kgn:kz#grid_ef_avg resolves to the synced platform value', () => {
  const row = library.platform!.rows.find((r) => r.key === 'grid_ef_avg')!;
  assert.equal(library.platform!.country, 'kz');
  assert.equal(resolveKz3('kgn:kz#grid_ef_avg'), row.value);
  assert.equal(typeof row.value, 'number');
});

test('unknown key fails with a clear message', () => {
  assert.throws(() => resolveKz3('kgn:kz#no_such_key'), /no platform number 'no_such_key' for 'kz' \(known: .*grid_ef_avg/);
});

test('country mismatch fails', () => {
  assert.throws(() => resolveKz3('kgn:uz#grid_ef_avg'), /country 'uz' is not the measure's country 'kz'/);
});

test('malformed kgn ref and a library without the section fail', () => {
  assert.throws(() => resolveKz3('kgn:grid_ef_avg'), /form 'kgn:<cc>#<key>'/);
  const bare = { ...library, platform: undefined } as Library;
  assert.throws(() => makeResolver(kz3, bare)('kgn:kz#grid_ef_avg'), /no platform section/);
});

test("resolve_ref('kgn:kz#grid_ef_avg') returns value + unit + source", () => {
  const d = resolveRefDetail('kgn:kz#grid_ef_avg', library);
  const row = gridRow();
  assert.equal(d.value, row.value);
  assert.equal(d.unit, 'tCO₂/MWh');
  assert.ok(d.unit! in library.units, 'unit is in the vocabulary');
  assert.equal(d.source?.repo, 'koregen');
  assert.ok(['main', process.env.KOREGEN_ALLOW_REF].includes(d.source?.ref), `ref ${d.source?.ref}`); // staging sync: see validate.ts
  assert.equal(d.source?.path, 'site/lib/grid_ef.json');
  assert.equal(d.source?.json_path, 'countries[cc=kz].koregen_avg');
  assert.match(d.source!.commit, /^[0-9a-f]{40}$/);
  assert.match(d.source!.sha256, /^[0-9a-f]{64}$/);
  assert.throws(() => resolveRefDetail('kgn:kz#nope', library), /^Error: resolve_ref 'kgn:kz#nope'/);
});

test('a measure citing kgn: computes through it', () => {
  const swapped = swap(kz5, 'kgn:kz#grid_ef_avg');
  assert.ok(JSON.stringify(swapped).includes('kgn:kz#grid_ef_avg'), 'kz-5 cites res:coal#ef');
  const ef = makeResolver(kz5, library)('res:coal#ef');
  const a = compute(kz5, library).abatementKt;
  const b = compute(swapped, library).abatementKt;
  assert.ok(Math.abs(b / a - gridRow().value / ef) < 1e-9);
});

test('npm run validate -- --file rejects a measure with a wrong-country kgn ref', () => {
  const dir = mkdtempSync(join(tmpdir(), 'macc-kgn-test-'));
  try {
    const file = join(dir, 'kz-3.yaml');
    writeFileSync(file, readFileSync(join(ROOT, 'measures/kz/kz-3.yaml'), 'utf8').replaceAll('kgn:kz#grid_ef_avg', 'kgn:uz#grid_ef_avg'));
    const r = spawnSync(process.execPath, ['--import', 'tsx', join(ROOT, 'scripts/validate.ts'), '--file', file], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /country 'uz' is not the measure's country 'kz'/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W4b: the discount rate has one home — the platform row discount_rate', () => {
  const row = library.platform!.rows.find((r) => r.key === 'discount_rate')!;
  assert.ok(row, 'library/kz/platform.yaml has discount_rate');
  assert.equal(row.source.path, 'site/lib/discount_rate.json');
  assert.equal((library.globals as { discountRate?: number }).discountRate, undefined, 'globals.yaml no longer carries discountRate');
  assert.equal(discountRateOf(library), row.value);
  const kz13 = loadMeasureFiles(ROOT, 'kz').find((f) => f.measure.id === 'kz-13')!.measure;
  assert.ok(JSON.stringify(kz13).includes('"kgn:kz#discount_rate"') && !JSON.stringify(kz13).includes('glb:discountRate'));
  const base = compute(kz13, library).mac;
  const moved = compute(kz13, withDiscountRate(library, row.value - 0.04)).mac;
  assert.notEqual(base, moved, 'moving the platform row moves kz-13');
});
