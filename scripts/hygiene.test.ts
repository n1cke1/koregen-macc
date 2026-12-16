// SPDX-License-Identifier: MIT
// Tests of the hygiene checks (W3d, validator/hygiene.ts via scripts/validate.ts): `npm test`.
// The real tree is clean; a throwaway unknown unit or English `ru` — in a measure or in the library — fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { loadLibrary, loadMeasureFiles } from '../validator/load';
import { nonRussianNames, unitVocabulary, unknownUnits } from '../validator/hygiene';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const library = loadLibrary(ROOT, 'kz');
const vocab = unitVocabulary(library.units);
const kz18Yaml = readFileSync(join(ROOT, 'measures/kz/kz-18.yaml'), 'utf8');

function validateFile(doc: unknown): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'hygiene-'));
  try {
    const file = join(dir, 'kz-18.yaml');
    writeFileSync(file, stringify(doc));
    const r = spawnSync(process.execPath, ['--import', 'tsx', join(ROOT, 'scripts/validate.ts'), '--file', file],
      { cwd: ROOT, encoding: 'utf8', env: { ...process.env, KOREGEN_DIR: '/nonexistent' } });
    return { status: r.status, out: r.stdout + r.stderr };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the tree is clean: every unit resolves, every ru is Russian', () => {
  for (const [key, section] of Object.entries(library)) {
    if (key === 'units') continue;
    assert.deepEqual(unknownUnits(section, vocab, key), [], key);
    assert.deepEqual(nonRussianNames(section, key), [], key);
  }
  for (const f of loadMeasureFiles(ROOT, 'kz')) {
    assert.deepEqual([...unknownUnits(f.measure, vocab, f.measure.id), ...nonRussianNames(f.measure, f.measure.id)], [], f.file);
  }
});

test('kz-18 unchanged passes validate --file', () => {
  const r = validateFile(parse(kz18Yaml));
  assert.equal(r.status, 0, r.out);
});

test('a throwaway unknown unit outside the formula fails validate --file', () => {
  const m = parse(kz18Yaml);
  m.inputs.n_plants.unit = 'попугаев';
  const r = validateFile(m);
  assert.equal(r.status, 1);
  assert.match(r.out, /kz-18\.inputs\.n_plants\.unit: unknown unit 'попугаев'/);
});

test('a throwaway English ru fails validate --file', () => {
  const m = parse(kz18Yaml);
  m.name.ru = m.name.en;
  const r = validateFile(m);
  assert.equal(r.status, 1);
  assert.match(r.out, /kz-18\.name\.ru is not Russian: '.*' \(same as en\)/);
});

test('library findings are reported: English ru on a resource, unknown unit on an indicator', () => {
  const lib = structuredClone(library);
  const coal = (lib.resources as Record<string, { name: { ru: string; en: string } }>).coal;
  coal.name.ru = 'Coal';
  const ind = (lib.indicators as unknown as Array<{ unit: string }>)[0];
  ind.unit = '$/попугай';
  assert.match(nonRussianNames(lib.resources, 'resources').join('\n'), /resources\.coal\.name\.ru is not Russian: 'Coal'/);
  assert.match(unknownUnits(lib.indicators, unitVocabulary(lib.units), 'indicators').join('\n'), /indicators\[0\]\.unit: unknown unit '\$\/попугай'/);
});
