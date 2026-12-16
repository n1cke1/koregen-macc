// SPDX-License-Identifier: MIT
// Tests of the country rules (W6a; validator/ingest.ts countryIssues + scripts/country-checks.ts): `npm test`.
// Each case runs scripts/validate.ts on a throwaway copy of the tree (--root), so nothing here is committed data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VALIDATE = join(ROOT, 'scripts/validate.ts');
const env = { ...process.env, KOREGEN_DIR: '/nonexistent' }; // skip the see_also route check

function run(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, ['--import', 'tsx', VALIDATE, ...args], { cwd: ROOT, encoding: 'utf8', env });
  return { status: r.status, out: r.stdout + r.stderr };
}

/** A throwaway copy of measures/ + library/, changed by `edit`, validated with --strict. */
function withTree(edit: (dir: string) => void): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'country-'));
  try {
    cpSync(join(ROOT, 'measures'), join(dir, 'measures'), { recursive: true });
    cpSync(join(ROOT, 'library'), join(dir, 'library'), { recursive: true });
    edit(dir);
    return run(['--root', dir, '--strict']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const editMeasure = (dir: string, id: string, f: (m: Record<string, unknown>) => void) => {
  const path = join(dir, 'measures', id.split('-')[0], `${id}.yaml`);
  const m = parse(readFileSync(path, 'utf8'));
  f(m);
  writeFileSync(path, stringify(m));
};
/** A minimal throwaway stratum `xx` (not a real country of the tree, W6b) with one resource row, `xx_gas`. */
const addXxStratum = (dir: string) => {
  mkdirSync(join(dir, 'library/xx'));
  writeFileSync(join(dir, 'library/xx/resources.yaml'), stringify({
    xx_gas: { id: 'xx_gas', name: { ru: 'Природный газ (страна xx)', en: 'Natural gas (country xx)' }, unit: 'tCO₂/MWh', ef: 0.45, price: 120 },
  }));
};

test('every KZ measure has country: kz and the tree passes', () => {
  const r = withTree(() => {});
  assert.equal(r.status, 0, r.out);
});

test('a measure without country fails', () => {
  const r = withTree((dir) => editMeasure(dir, 'kz-18', (m) => { delete m.country; }));
  assert.equal(r.status, 1);
  assert.match(r.out, /kz-18[\s\S]*must have required property 'country'/);
});

test('a proposal without country fails --file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'country-file-'));
  try {
    const m = parse(readFileSync(join(ROOT, 'measures/kz/kz-18.yaml'), 'utf8'));
    delete m.country;
    writeFileSync(join(dir, 'kz-18.yaml'), stringify(m));
    const r = run(['--file', join(dir, 'kz-18.yaml')]);
    assert.equal(r.status, 1);
    assert.match(r.out, /no valid `country`/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a kz-* measure referencing another country\'s stratum fails', () => {
  const r = withTree((dir) => {
    addXxStratum(dir);
    editMeasure(dir, 'kz-2', (m) => {
      const text = JSON.stringify(m).replaceAll('"res:gas#price"', '"res:xx_gas#price"');
      Object.assign(m, JSON.parse(text));
    });
  });
  assert.equal(r.status, 1);
  assert.match(r.out, /ref 'xx_gas' is in library\/xx\/, not in library\/global or library\/kz\//);
});

test('a second-country stratum nobody references does not disturb KZ', () => {
  const r = withTree(addXxStratum);
  assert.equal(r.status, 0, r.out);
});

test('id prefix and directory must match country', () => {
  const r = withTree((dir) => editMeasure(dir, 'kz-18', (m) => { m.country = 'uz'; }));
  assert.equal(r.status, 1);
  assert.match(r.out, /id 'kz-18' does not start with 'uz-'/);
  assert.match(r.out, /country 'uz' but the file is in measures\/kz\//);
});

test('kgn:<cc> must be the measure\'s country', () => {
  const r = withTree((dir) => editMeasure(dir, 'kz-3', (m) => {
    Object.assign(m, JSON.parse(JSON.stringify(m).replaceAll('"kgn:kz#grid_ef_avg"', '"kgn:uz#grid_ef_avg"')));
  }));
  assert.equal(r.status, 1);
  assert.match(r.out, /ref 'kgn:uz#grid_ef_avg' cites country 'uz', not the measure's country 'kz'/);
});

test('derived_from to a missing id fails; to an existing one passes', () => {
  const bad = withTree((dir) => editMeasure(dir, 'kz-18', (m) => { m.derived_from = 'kz-999'; }));
  assert.equal(bad.status, 1);
  assert.match(bad.out, /derived_from 'kz-999': no such measure in measures\/\*\//);
  const good = withTree((dir) => editMeasure(dir, 'kz-18', (m) => { m.derived_from = 'kz-1'; }));
  assert.equal(good.status, 0, good.out);
});

test('W6i: alternative_to must name a measure of the same country', () => {
  const r = withTree((dir) => editMeasure(dir, 'kg-4', (m) => { m.alternative_to = ['kg-998']; }));
  assert.equal(r.status, 1);
  assert.match(r.out, /kg-4[\s\S]*alternative_to 'kg-998' is not a measure of this country/);
});

test('W6i: a pool overrun is a warning, and an alternative leaves the pool sum', () => {
  const over = withTree((dir) => editMeasure(dir, 'kg-4', (m) => { delete m.alternative_to; }));
  assert.equal(over.status, 0, over.out);
  assert.match(over.out, /⚠ pool +sub:1\.A\.1\.coal_power#max_emissions: claimants sum \d+ kt > ceiling 1060 kt[\s\S]*kg-4/);
  const alt = withTree((dir) => editMeasure(dir, 'kg-4', (m) => { m.alternative_to = ['kg-2']; }));
  assert.equal(alt.status, 0, alt.out);
  assert.doesNotMatch(alt.out, /⚠ pool +sub:1\.A\.1\.coal_power/);
});
