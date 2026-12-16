// SPDX-License-Identifier: MIT
// Check every measure file against the library with the validator.
//
//   npm run validate                    all measures of every country under measures/
//   npm run validate -- --country kz    one country
//   npm run validate -- --file path.yaml   one proposed measure (e.g. the YAML block of an issue)
//
// Per measure: the YAML parses, the id matches the file name, `scope` is set, the schema gate
// passes (ingest: unknown keys, types, enums), the measure computes, and validate() reports
// whether it is eligible for the curve. A `published` measure must also be eligible and have a
// non-zero CAPEX, the same guard the curve bake applies; a draft may still be incomplete.
// Exit code 1 if a published measure fails, or a proposed file (--file) fails. A draft already in
// the tree that fails is listed as `!` and counted, and fails the run only with --strict.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { loadLibrary, loadMeasureFiles, type MeasureFile } from '../validator/load';
import { ingest } from '../validator/ingest';
import { compute } from '../validator/compute';
import { validate } from '../validator/validate';
import type { Library, Measure } from '../validator/schema';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const SCOPES = new Set(['published', 'draft']);

interface Row { file: string; id: string; scope: string; errors: string[]; notes: string[]; todo: number }

function countTodo(v: unknown): number {
  if (Array.isArray(v)) return v.reduce((s: number, x) => s + countTodo(x), 0);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return (o.citation_status === 'todo' ? 1 : 0) + Object.values(o).reduce((s: number, x) => s + countTodo(x), 0);
  }
  return 0;
}

function check(f: MeasureFile, library: Library, peers: Measure[]): Row {
  const m = f.measure;
  const row: Row = { file: f.file, id: m.id, scope: String(m.scope ?? ''), errors: [], notes: [], todo: countTodo(m) };
  if (!SCOPES.has(row.scope)) row.errors.push(`scope must be one of ${[...SCOPES].join(', ')} (got ${JSON.stringify(m.scope)})`);
  const g = ingest(m, library);
  row.errors.push(...g.errors);
  if (g.droppedSources.length) row.notes.push(`orphan sources: ${g.droppedSources.join(', ')}`);
  let capex: number | undefined;
  try {
    capex = compute(m, library).capex;
  } catch (e) {
    row.errors.push(`does not compute: ${e instanceof Error ? e.message : String(e)}`);
    return row;
  }
  let eligible = false;
  try {
    const v = validate(m, library, peers);
    eligible = v.eligibleForModel;
    if (!eligible) (row.scope === 'published' ? row.errors : row.notes).push(`not eligible for the curve: ${v.missing.join('; ') || 'a gating check failed'}`);
  } catch (e) {
    row.errors.push(`validate failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (Math.abs(capex) < 1e-9) (row.scope === 'published' ? row.errors : row.notes).push('CAPEX = 0');
  return row;
}

function countries(): string[] {
  const only = arg('country');
  if (only) return [only];
  return readdirSync(join(ROOT, 'measures'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
}

const single = arg('file');
const strict = Boolean(single) || process.argv.includes('--strict');
let failed = 0;
let draftsFailing = 0;
for (const cc of single ? [arg('country') ?? 'kz'] : countries()) {
  const library = loadLibrary(ROOT, cc);
  let files: MeasureFile[];
  if (single) {
    if (!existsSync(single)) { console.error(`no such file: ${single}`); process.exit(1); }
    files = [{ file: single, measure: parse(readFileSync(single, 'utf8')) as Measure }];
  } else {
    files = loadMeasureFiles(ROOT, cc);
  }
  const peers = loadMeasureFiles(ROOT, cc).map((f) => f.measure).filter((m) => m.scope === 'published');
  const rows = files.map((f) => check(f, library, peers.filter((p) => p.id !== f.measure.id)));
  console.log(`\n${cc}: ${rows.length} measure file(s)`);
  const blocking = (r: Row) => r.errors.length > 0 && (strict || r.scope === 'published');
  for (const r of rows) {
    const mark = !r.errors.length ? '✓' : blocking(r) ? '✗' : '!';
    console.log(`  ${mark} ${r.id.padEnd(8)} ${r.scope.padEnd(9)} ${r.file}${r.todo ? `  [${r.todo} citation(s) todo]` : ''}`);
    for (const e of r.errors) console.log(`      error: ${e}`);
    for (const n of r.notes) console.log(`      note:  ${n}`);
  }
  const pub = rows.filter((r) => r.scope === 'published');
  const bad = rows.filter(blocking);
  const draftBad = rows.filter((r) => r.errors.length && !blocking(r));
  failed += bad.length;
  draftsFailing += draftBad.length;
  console.log(`  — ${rows.length} files · ${pub.length} published · ${rows.length - pub.length} draft · ` +
    `${rows.length - bad.length - draftBad.length} pass · ${bad.length} failing · ${draftBad.length} draft(s) not ingestible · ` +
    `${rows.reduce((s, r) => s + r.todo, 0)} citation(s) todo · library sections ${Object.keys(library).length}`);
}
if (draftsFailing) console.log(`\n${draftsFailing} draft(s) do not pass the validator yet (marked !); --strict fails on them.`);
console.log(failed ? `\nFAIL (${failed})` : '\nPASS');
process.exit(failed ? 1 : 0);
