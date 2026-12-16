// SPDX-License-Identifier: MIT
// Check every measure file against the library with the validator.
//
//   npm run validate                    all measures of every country under measures/
//   npm run validate -- --country kz    one country
//   npm run validate -- --file path.yaml   one proposed measure (e.g. the YAML block of an issue);
//                                          checked against the library of its `country` (or --country)
//   npm run validate -- --root <dir>    a data tree other than this checkout (tests build throwaway trees)
//
// Per measure: the YAML parses, the id matches the file name, `scope` is set, the schema gate
// passes (ingest: unknown keys, types, enums), the measure computes, and validate() reports
// whether it is eligible for the curve. A `published` measure must also be eligible and have a
// non-zero CAPEX, the same guard the curve bake applies; a draft may still be incomplete.
// Exit code 1 if a published measure fails, or a proposed file (--file) fails. A draft already in
// the tree that fails is listed as `!` and counted, and fails the run only with --strict.
//
// Platform rows (library/<cc>/platform.yaml) must be synced from Koregen `main`. While a Koregen
// indicator waits for promotion, `KOREGEN_ALLOW_REF=<branch>` also accepts rows synced with
// `sync-platform --ref <branch>` — a local staging state only: CI never sets it, so such a tree
// cannot pass the GitHub check until it is resynced from main.
//
// `see_also` links (W4c) must be public pages of Koregen `main` (scripts/see-also-routes.ts; Koregen
// checkout from KOREGEN_DIR, default /opt/energy-platform). Without a checkout the route check is
// skipped with a note — the schema still checks the link format.
//
// Hygiene (W3d, validator/hygiene.ts): every unit string (`unit`, `capex_ud_unit`, `service_unit`) in
// the library and in every measure resolves in the unit vocabulary (code seed + library/global/units.yaml),
// and every `name.ru` / `label.ru` is Russian text. A library finding fails the run; a measure finding
// is an error of that measure (blocking for a published measure, for a draft under --strict).
//
// Country (W6a): every measure has `country`, its id starts with `<country>-`, it sits in
// measures/<country>/, its refs resolve in library/global + library/<country> only (an id found
// only in another country's stratum is named as such), `kgn:<cc>` is its own country, and a
// `derived_from` target exists in measures/*/ (scripts/country-checks.ts + validator/ingest.ts).
//
// Alternatives and pools (W6i): an `alternative_to` target must be a measure of the same country (error
// of the measure). Per country, a pool whose claimants — measures not rejected in review and not an
// alternative to another measure — sum above the pool ceiling is printed as `⚠ pool` (a warning: it
// never fails the run; the curve still stacks the pool by MAC).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { loadLibrary, loadMeasureFiles, type MeasureFile } from '../validator/load';
import { ingest } from '../validator/ingest';
import { compute } from '../validator/compute';
import { alternativeTargetIssues, poolOverruns, validate } from '../validator/validate';
import type { Library, Measure } from '../validator/schema';
import { nonRussianNames, overlayUnitIssues, unitVocabulary, unknownUnits } from '../validator/hygiene';
import { checkSeeAlso, KOREGEN_REF, loadKoregenRoutes } from './see-also-routes';
import { allMeasureIds, countryStrata, countryTreeIssues, libraryIds } from './country-checks';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const ROOT = resolve(arg('root') ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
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

/** library/<cc>/platform.yaml (the `kgn:<cc>#<key>` refs): right country, unique keys, numbers,
 *  units in the vocabulary, a full source pin on Koregen main. A ref to a missing key fails in compute. */
const ALLOWED_REFS = new Set(['main', ...(process.env.KOREGEN_ALLOW_REF ? [process.env.KOREGEN_ALLOW_REF] : [])]);

function checkPlatform(cc: string, library: Library): string[] {
  const p = library.platform;
  if (!p || typeof p !== 'object') return ['platform section missing or empty'];
  const errs: string[] = [];
  if (p.country !== cc) errs.push(`platform.country is '${p.country}', expected '${cc}'`);
  if (!Array.isArray(p.rows)) return [...errs, 'platform.rows is not a list'];
  const seen = new Set<string>();
  for (const r of p.rows) {
    const at = `platform ${cc}#${r?.key}`;
    if (typeof r?.key !== 'string' || !/^[a-z0-9_]+$/.test(r.key)) errs.push(`${at}: key must match [a-z0-9_]+`);
    if (seen.has(r.key)) errs.push(`${at}: duplicate key`);
    seen.add(r.key);
    if (typeof r.value !== 'number' || !Number.isFinite(r.value)) errs.push(`${at}: value is not a finite number`);
    if (!r.unit || !(r.unit in library.units)) errs.push(`${at}: unit '${r.unit}' is not in library/global/units.yaml`);
    if (!r.label?.ru || !r.label?.en) errs.push(`${at}: label needs ru and en`);
    const src = r.source;
    if (!src || src.repo !== 'koregen' || !ALLOWED_REFS.has(src.ref) || !/^[0-9a-f]{40}$/.test(src.commit ?? '')
      || !src.path || !src.json_path || !/^[0-9a-f]{64}$/.test(src.sha256 ?? '')) {
      errs.push(`${at}: source must pin repo koregen, ref ${[...ALLOWED_REFS].join(' or ')} (got '${src?.ref}'), a 40-hex commit, path, json_path and a sha256`);
    }
  }
  return errs;
}

/** Units and Russian names across the library sections (the units overlay is checked as units, not walked). */
function checkLibraryHygiene(library: Library): string[] {
  const units = library.units as unknown as Record<string, { dim?: Record<string, number>; scale?: number }>;
  const vocab = unitVocabulary(library.units);
  const errs = [...overlayUnitIssues(units as never)];
  for (const [key, section] of Object.entries(library)) {
    if (key === 'units') continue;
    errs.push(...unknownUnits(section, vocab, key), ...nonRussianNames(section, key));
  }
  return errs;
}

function countries(): string[] {
  const only = arg('country');
  if (only) return [only];
  return readdirSync(join(ROOT, 'measures'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
}

const routes = loadKoregenRoutes();
console.log(routes
  ? `see_also routes: checked against Koregen ${KOREGEN_REF}@${routes.commit.slice(0, 12)} (${routes.dir})`
  : 'see_also routes: SKIPPED — no Koregen checkout (set KOREGEN_DIR); format checked by the schema only');
const single = arg('file');
const strict = Boolean(single) || process.argv.includes('--strict');
let singleDoc: Measure | undefined;
if (single) {
  if (!existsSync(single)) { console.error(`no such file: ${single}`); process.exit(1); }
  singleDoc = parse(readFileSync(single, 'utf8')) as Measure;
}
/** The country a --file proposal is checked in: --country, else the document's own `country`. */
function singleCountry(): string {
  const cc = arg('country') ?? (singleDoc as { country?: unknown } | undefined)?.country;
  if (typeof cc !== 'string' || !/^[a-z]{2}$/.test(cc)) {
    console.error(`${single}: no valid \`country\` (ISO-2, lower case) in the document and no --country — cannot pick a library\n\nFAIL (1)`);
    process.exit(1);
  }
  if (!existsSync(join(ROOT, 'library', cc))) {
    console.error(`${single}: country '${cc}' has no library/${cc}/ in this tree\n\nFAIL (1)`);
    process.exit(1);
  }
  return cc;
}
const strata = countryStrata(ROOT);
const measureIds = allMeasureIds(ROOT);
let failed = 0;
let draftsFailing = 0;
let poolWarnings = 0;
for (const cc of single ? [singleCountry()] : countries()) {
  const library = loadLibrary(ROOT, cc);
  const files: MeasureFile[] = single ? [{ file: single, measure: singleDoc! }] : loadMeasureFiles(ROOT, cc);
  const peers = (existsSync(join(ROOT, 'measures', cc)) ? loadMeasureFiles(ROOT, cc) : []).map((f) => f.measure).filter((m) => m.scope === 'published');
  const rows = files.map((f) => check(f, library, peers.filter((p) => p.id !== f.measure.id)));
  const vocab = unitVocabulary(library.units);
  for (const [i, f] of files.entries()) rows[i].errors.push(...unknownUnits(f.measure, vocab, f.measure.id), ...nonRussianNames(f.measure, f.measure.id));
  const ownIds = libraryIds(library);
  for (const [i, f] of files.entries()) rows[i].errors.push(...countryTreeIssues(f.measure, { cc, ownIds, strata, measureIds, checkDir: !single }));
  if (routes) for (const [i, f] of files.entries()) rows[i].errors.push(...checkSeeAlso(f.measure, routes));
  const tree = existsSync(join(ROOT, 'measures', cc)) ? loadMeasureFiles(ROOT, cc).map((f) => f.measure) : [];
  const ccIds = new Set(tree.map((m) => m.id));
  for (const [i, f] of files.entries()) rows[i].errors.push(...alternativeTargetIssues(f.measure, ccIds));
  const links = files.reduce((s, f) => s + (f.measure.see_also?.length ?? 0), 0);
  console.log(`\n${cc}: ${rows.length} measure file(s)`);
  const platformErrors = checkPlatform(cc, library);
  console.log(`  ${platformErrors.length ? '✗' : '✓'} platform  ${library.platform?.rows?.length ?? 0} row(s) — library/${cc}/platform.yaml`);
  for (const e of platformErrors) console.log(`      error: ${e}`);
  failed += platformErrors.length ? 1 : 0;
  const hygieneErrors = checkLibraryHygiene(library);
  console.log(`  ${hygieneErrors.length ? '✗' : '✓'} hygiene   library units resolve, ru names are Russian${hygieneErrors.length ? ` — ${hygieneErrors.length} finding(s)` : ''}`);
  for (const e of hygieneErrors) console.log(`      error: ${e}`);
  failed += hygieneErrors.length ? 1 : 0;
  const blocking = (r: Row) => r.errors.length > 0 && (strict || r.scope === 'published');
  for (const r of rows) {
    const mark = !r.errors.length ? '✓' : blocking(r) ? '✗' : '!';
    console.log(`  ${mark} ${r.id.padEnd(8)} ${r.scope.padEnd(9)} ${r.file}${r.todo ? `  [${r.todo} citation(s) todo]` : ''}`);
    for (const e of r.errors) console.log(`      error: ${e}`);
    for (const n of r.notes) console.log(`      note:  ${n}`);
  }
  const overruns = single ? [] : poolOverruns(tree, library);
  for (const o of overruns) {
    const pct = (x: number) => `${((100 * x) / o.ceilingKt).toFixed(0)} %`;
    const nd = o.members.some((x) => x.needsData) ? `; without needs_data ${o.sumWithoutNeedsDataKt.toFixed(0)} kt (${pct(o.sumWithoutNeedsDataKt)})` : '';
    console.log(`  ⚠ pool      ${o.poolRef}: claimants sum ${o.sumKt.toFixed(0)} kt > ceiling ${o.ceilingKt.toFixed(0)} kt (${pct(o.sumKt)})${nd} — ` +
      o.members.map((x) => `${x.id} ${x.abatementKt.toFixed(0)}${x.needsData ? ' (needs_data)' : ''}`).join(', '));
  }
  poolWarnings += overruns.length;
  const pub = rows.filter((r) => r.scope === 'published');
  const bad = rows.filter(blocking);
  const draftBad = rows.filter((r) => r.errors.length && !blocking(r));
  failed += bad.length;
  draftsFailing += draftBad.length;
  console.log(`  — ${rows.length} files · ${pub.length} published · ${rows.length - pub.length} draft · ` +
    `${rows.length - bad.length - draftBad.length} pass · ${bad.length} failing · ${draftBad.length} draft(s) not ingestible · ` +
    `${rows.reduce((s, r) => s + r.todo, 0)} citation(s) todo · ${links} see_also link(s)${routes ? '' : ' (routes unchecked)'} · library sections ${Object.keys(library).length}`);
}
if (poolWarnings) console.log(`\n${poolWarnings} pool(s) overrun by their claimants (⚠ pool) — a warning, not a failure.`);
if (draftsFailing) console.log(`\n${draftsFailing} draft(s) do not pass the validator yet (marked !); --strict fails on them.`);
console.log(failed ? `\nFAIL (${failed})` : '\nPASS');
process.exit(failed ? 1 : 0);
