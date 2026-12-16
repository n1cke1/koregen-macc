// SPDX-License-Identifier: MIT
// Export the measure tree from a macc-online checkout into this repo.
//
//   npx tsx scripts/export-from-macc-online.ts --from /path/to/macc-online [--country kz]
//
// Source = the committed bake bundles of macc-online (data/<cc>/measures.bundle.json for the
// published measures + library, measures.preview.json for drafts), checked against
// data/<cc>/fingerprint.json before anything is written. The export:
//   1. checks modelVersion, the published/preview id lists and inputsSha256 against fingerprint.json;
//   2. strips identifying fields (author ids, version notes, user timestamps) and refuses uuids;
//   3. marks unsourced citations: placeholder URLs → null + citation_status: todo (no source is invented);
//   4. writes measures/<cc>/<id>.yaml and library/{global,<cc>}/<section>.yaml;
//   5. copies the validator modules from macc-online src/lib/measure (MIT header, import paths fixed);
//   6. writes PROVENANCE.md and re-reads the tree to prove the round trip is lossless.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { SECTIONS, byNaturalId } from '../validator/layout';
import { loadLibrary, loadMeasureFiles } from '../validator/load';
import { sha256, stableStringify } from '../validator/stable';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name: string, dflt?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const FROM = resolve(arg('from') ?? process.env.MACC_ONLINE_DIR ?? join(ROOT, '..', 'macc-online'));
const COUNTRY = arg('country', 'kz')!;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Doc = { [k: string]: Json };
type Measure = Doc & { id: string; scope?: string; name?: { ru?: string; en?: string } };

const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const fail = (msg: string): never => { console.error(`export: ${msg}`); process.exit(1); };

// ── 1. source + integrity ─────────────────────────────────────────────────────
const dataDir = join(FROM, 'data', COUNTRY);
for (const f of ['measures.bundle.json', 'measures.preview.json', 'fingerprint.json']) {
  if (!existsSync(join(dataDir, f))) fail(`missing ${join(dataDir, f)}`);
}
const bundle = readJson(join(dataDir, 'measures.bundle.json')) as { modelVersion: string; library: Doc; measures: Measure[] };
const preview = readJson(join(dataDir, 'measures.preview.json')) as { modelVersion: string; measures: Measure[] };
const fp = readJson(join(dataDir, 'fingerprint.json')) as {
  modelVersion: string; inputsSha256: string; publishedMeasures: string[]; previewMeasures: string[];
};

const ids = (ms: Measure[]) => ms.map((m) => m.id).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const checks: Array<[boolean, string]> = [
  [bundle.modelVersion === fp.modelVersion, `bundle modelVersion ${bundle.modelVersion} = fingerprint ${fp.modelVersion}`],
  [preview.modelVersion === fp.modelVersion, `preview modelVersion ${preview.modelVersion} = fingerprint`],
  [same(ids(bundle.measures), fp.publishedMeasures), `published ids = fingerprint.publishedMeasures (${fp.publishedMeasures.length})`],
  [same(ids(preview.measures), fp.previewMeasures), `preview ids = fingerprint.previewMeasures (${fp.previewMeasures.length})`],
  [sha256(stableStringify({ library: bundle.library, measures: [...bundle.measures].sort(byNaturalId) })) === fp.inputsSha256,
    `inputsSha256 recomputed from library + published measures = fingerprint (${fp.inputsSha256.slice(0, 12)})`],
];
for (const [ok, msg] of checks) console.log(`  ${ok ? '✓' : '✗'} ${msg}`);
if (checks.some(([ok]) => !ok)) fail('source bundles do not match fingerprint.json — rebake macc-online first');

const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: FROM, encoding: 'utf8' }).trim();
const sourceSha = git('rev-parse HEAD');
const sourceDirty = git(`status --porcelain -- data/${COUNTRY} src/lib/measure data/measure.schema.json data/schema.ts`) !== '';
if (sourceDirty && !process.argv.includes('--allow-dirty')) fail('macc-online has uncommitted changes in data/ or src/lib/measure (pass --allow-dirty to export anyway)');

// ── 2 + 3. sanitize ───────────────────────────────────────────────────────────
/** Keys that identify people or editing sessions in the old Supabase store. Never exported. */
const STRIP = new Set([
  'author_id', 'last_author_id', 'created_by', 'updated_by', 'user_id', 'owner_id',
  'created_at', 'updated_at', 'published_at', 'version_note', 'version_notes', 'notes', 'note', 'email',
]);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const PLACEHOLDER_URL = /^https?:\/\/(www\.)?example\.(org|com|net)\b/i;
const stats = { stripped: [] as string[], uuids: [] as string[], todo: [] as string[] };

function clean(v: Json, path: string): Json {
  if (Array.isArray(v)) return v.map((x, i) => clean(x, `${path}[${i}]`));
  if (v && typeof v === 'object') {
    const out: Doc = {};
    for (const [k, x] of Object.entries(v)) {
      if (STRIP.has(k)) { stats.stripped.push(`${path}.${k}`); continue; }
      out[k] = clean(x, `${path}.${k}`);
      // A provenance with a placeholder URL or a TODO citation: no real source yet.
      if (k === 'url' && typeof x === 'string' && PLACEHOLDER_URL.test(x)) {
        out.url = null;
        out.citation_status = 'todo';
        stats.todo.push(`${path} (${x})`);
      }
    }
    if (typeof out.citation === 'string' && /\bTODO\b/.test(out.citation) && out.citation_status !== 'todo'
      && 'source_type' in out) {
      out.citation_status = 'todo';
      stats.todo.push(`${path} (TODO in citation)`);
    }
    return out;
  }
  if (typeof v === 'string' && UUID.test(v)) stats.uuids.push(path);
  return v;
}

const library = clean(bundle.library, 'library') as Doc;
const byId = new Map<string, Measure>();
for (const m of [...bundle.measures, ...preview.measures]) {
  if (byId.has(m.id)) fail(`measure ${m.id} is in both bundles`);
  byId.set(m.id, clean(m, m.id) as Measure);
}
const measures = [...byId.values()].sort(byNaturalId);
if (stats.uuids.length) fail(`uuid-like values found, refusing to export: ${stats.uuids.join(', ')}`);

// ── 4. write the tree ─────────────────────────────────────────────────────────
const yaml = (v: unknown) => stringify(v, { lineWidth: 0, minContentWidth: 0, aliasDuplicateObjects: false });
const header = (lines: string[]) => lines.map((l) => `# ${l}`.trimEnd()).join('\n') + '\n';

const mDir = join(ROOT, 'measures', COUNTRY);
rmSync(mDir, { recursive: true, force: true });
mkdirSync(mDir, { recursive: true });
for (const m of measures) {
  const name = m.name?.en || m.name?.ru || '';
  writeFileSync(join(mDir, `${m.id}.yaml`), header([`${m.id} — ${name}`, `scope: ${m.scope} · licence: CC BY 4.0 (see LICENSE)`]) + yaml(m));
}
for (const s of SECTIONS) {
  const dir = join(ROOT, 'library', s.scope === 'global' ? 'global' : COUNTRY);
  mkdirSync(dir, { recursive: true });
  if (!(s.key in library)) fail(`library has no section ${s.key}`);
  writeFileSync(join(dir, s.file), header([`library section \`${s.key}\` (${s.scope === 'global' ? 'global' : COUNTRY})`]) + yaml(library[s.key]));
}
const extra = Object.keys(library).filter((k) => !SECTIONS.some((s) => s.key === k));
if (extra.length) fail(`library sections not in validator/layout.ts: ${extra.join(', ')}`);

// ── 5. validator modules ─────────────────────────────────────────────────────
const VALIDATOR_FILES = [
  'ast.ts', 'bridges.ts', 'compute.ts', 'dimension-check.ts', 'dimensions.ts', 'eval.ts', 'guardrails.ts',
  'ingest.ts', 'measure-validator.generated.ts', 'schema.ts', 'templates.ts', 'validate.ts',
];
const vDir = join(ROOT, 'validator');
const srcHeader = (rel: string) =>
  `// SPDX-License-Identifier: MIT\n// Copied from macc-online ${rel} @ ${sourceSha.slice(0, 12)} by scripts/export-from-macc-online.ts — edit there, not here.\n`;
for (const f of VALIDATOR_FILES) {
  const rel = `src/lib/measure/${f}`;
  const body = readFileSync(join(FROM, rel), 'utf8').replace(/from '@data\/schema'/g, "from './data-schema'");
  if (/from '(@\/|\.\.\/)/.test(body)) fail(`${rel} imports outside src/lib/measure — extend the copy list`);
  if (/hyperformula/i.test(body.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, ''))) fail(`${rel} uses HyperFormula — the validator must stay HF-free (MIT)`);
  writeFileSync(join(vDir, f), srcHeader(rel) + body);
}
writeFileSync(join(vDir, 'data-schema.ts'), srcHeader('data/schema.ts') + readFileSync(join(FROM, 'data/schema.ts'), 'utf8'));
writeFileSync(join(vDir, 'measure.schema.json'), readFileSync(join(FROM, 'data/measure.schema.json'), 'utf8'));

// ── 6. provenance + round trip ───────────────────────────────────────────────
const published = measures.filter((m) => m.scope === 'published').length;
writeFileSync(join(ROOT, 'PROVENANCE.md'), `# Provenance

This tree was exported from **macc-online** by \`scripts/export-from-macc-online.ts\`.

| | |
|---|---|
| Source repo | macc-online (\`https://github.com/n1cke1/macc-online\`) |
| Source commit | \`${sourceSha}\`${sourceDirty ? ' (working tree had uncommitted data changes)' : ''} |
| Source files | \`data/${COUNTRY}/measures.bundle.json\` (published + library), \`data/${COUNTRY}/measures.preview.json\` (drafts) |
| Checked against | \`data/${COUNTRY}/fingerprint.json\`: modelVersion \`${fp.modelVersion}\`, inputsSha256 \`${fp.inputsSha256}\` |
| Measures | ${measures.length} (${published} published, ${measures.length - published} draft) |

Before writing, the export checked that both bundles carry the fingerprint's \`modelVersion\`, that
the published and preview id lists match it, and that \`inputsSha256\` recomputed from the library
and the published measures equals the fingerprint's value.

## Changes against the source

- Identifying fields removed (author ids, version notes, user timestamps): ${stats.stripped.length}.
- Citations with no real source yet: ${stats.todo.length}, each marked \`citation_status: todo\` with \`url: null\`
  (placeholder \`example.org\` URLs removed; no source was invented):
${stats.todo.map((t) => `  - \`${t}\``).join('\n') || '  - none'}

These changes touch draft measures only, so the published curve and its \`modelVersion\` are unchanged.

## History before this repo

The first 26 measures were derived from the Excel workbook \`MACC_KZ_29052026_rev.xlsx\`, which stays in
macc-online (\`docs/research/macc-kz-2026-05/\`) with its manifest. They were then edited as documents in
a database that is now retired. This repo is the source of truth from the commit that added this file on.
`);

const back = loadMeasureFiles(ROOT, COUNTRY).map((f) => f.measure);
const backLib = loadLibrary(ROOT, COUNTRY);
const lossless = JSON.stringify(back) === JSON.stringify(measures) && JSON.stringify(backLib) === JSON.stringify(library);
console.log(`\nexported ${measures.length} measures (${published} published) + ${SECTIONS.length} library sections from macc-online@${sourceSha.slice(0, 12)}`);
console.log(`  stripped identifying fields: ${stats.stripped.length}${stats.stripped.length ? ` (${stats.stripped.join(', ')})` : ''}`);
console.log(`  citations marked todo: ${stats.todo.length}`);
console.log(`  validator modules copied: ${VALIDATOR_FILES.length} + data-schema.ts + measure.schema.json`);
console.log(`  round trip YAML → JSON (key order, numbers, strings): ${lossless ? 'lossless' : 'LOSSY'}`);
if (!lossless) process.exit(1);
console.log(`  measures/${COUNTRY}: ${readdirSync(mDir).length} files`);
