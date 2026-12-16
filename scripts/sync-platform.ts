// SPDX-License-Identifier: MIT
// Sync Koregen platform numbers into library/<cc>/platform.yaml (the `kgn:<cc>#<key>` refs).
//
//   npm run sync-platform                                  default --koregen-dir /opt/energy-platform
//   npm run sync-platform -- --koregen-dir /path/to/koregen [--check] [--ref <branch>]
//
// Koregen is read ONLY through `git show <ref>:<path>`, never the working tree. The ref defaults
// to `main` — the public contour, so an unpublished edit cannot reach the curve. `--ref <branch>`
// reads another branch (a Koregen indicator not yet promoted to main); every row records the ref
// in `source.ref`, and a non-main sync is a staging state: resync from main once Koregen is
// promoted, before koregen-macc is pushed. Each row pins the commit that last changed its file on
// the ref and the sha256 of that file, so a reader can check the number against Koregen. Output
// is deterministic (no timestamps): the same ref gives a byte-equal file. `--check` writes
// nothing and exits 1 if a file would change.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import type { PlatformRow, PlatformSection } from '../validator/schema';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name: string, dflt: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const REF = arg('ref', 'main');
const KOREGEN = resolve(arg('koregen-dir', '/opt/energy-platform'));
const CHECK = process.argv.includes('--check');

/** What to read for each key. `json_path`: dot-separated keys; `name[field=value]` picks the
 *  array element whose `field` equals `value`. Add a row here, then run the script. */
interface Mapping { key: string; path: string; json_path: string; unit: string; label: { ru: string; en: string }; status_date_path?: string; year_path?: string }
const MAPPING: Record<string, Mapping[]> = {
  kz: [
    {
      key: 'grid_ef_avg',
      path: 'site/lib/grid_ef.json',
      json_path: 'countries[cc=kz].koregen_avg',
      unit: 'tCO₂/MWh',
      label: { ru: 'Средний коэффициент выбросов энергосистемы Казахстана (Koregen)', en: 'Kazakhstan grid average emission factor (Koregen)' },
      status_date_path: 'meta.status_date',
    },
    {
      // W4b — the one home of the discount rate (assumption; sensitivity and the R8 WACC
      // replacement are in the file's meta). Engine NPV/discounted CO₂ and kz-13 read this row.
      key: 'discount_rate',
      path: 'site/lib/discount_rate.json',
      json_path: 'countries[cc=kz].discount_rate',
      unit: 'fraction',
      label: { ru: 'Ставка дисконтирования, Казахстан (допущение Koregen)', en: 'Discount rate, Kazakhstan (Koregen assumption)' },
      status_date_path: 'meta.status_date',
    },
  ],
};

const fail = (msg: string): never => { console.error(`sync-platform: ${msg}`); process.exit(1); };
const git = (args: string[]) => execFileSync('git', ['-C', KOREGEN, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

function pick(doc: unknown, path: string, where: string): unknown {
  let cur: unknown = doc;
  for (const seg of path.split('.')) {
    const m = seg.match(/^([^[\]]+)(?:\[([^=\]]+)=([^\]]+)\])?$/);
    if (!m) fail(`${where}: bad json_path segment '${seg}'`);
    const [, name, field, value] = m!;
    cur = (cur as Record<string, unknown> | null)?.[name];
    if (field !== undefined) {
      if (!Array.isArray(cur)) fail(`${where}: '${name}' is not an array`);
      const hits = (cur as Record<string, unknown>[]).filter((x) => String(x?.[field]) === value);
      if (hits.length !== 1) fail(`${where}: ${hits.length} elements of '${name}' have ${field}=${value} (need exactly 1)`);
      cur = hits[0];
    }
    if (cur === undefined) fail(`${where}: '${path}' not found`);
  }
  return cur;
}

if (!existsSync(join(KOREGEN, '.git'))) fail(`${KOREGEN} is not a git checkout of Koregen (pass --koregen-dir)`);
if (!/^[A-Za-z0-9._\/-]+$/.test(REF) || REF.startsWith('-')) fail(`bad --ref '${REF}'`);
try { git(['rev-parse', '--verify', '--quiet', `${REF}^{commit}`]); } catch { fail(`--ref '${REF}' is not a commit in ${KOREGEN}`); }
if (REF !== 'main') console.warn(`sync-platform: reading Koregen '${REF}', not main — resync from main after Koregen is promoted, before pushing`);
const units = parse(readFileSync(join(ROOT, 'library/global/units.yaml'), 'utf8')) as Record<string, unknown>;
const files = new Map<string, { bytes: Buffer; commit: string; sha256: string; json: unknown }>();
const readMain = (path: string) => {
  let f = files.get(path);
  if (!f) {
    const bytes = git(['show', `${REF}:${path}`]);
    const commit = git(['log', '-1', '--format=%H', REF, '--', path]).toString().trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) fail(`no commit on ${REF} touches ${path}`);
    f = { bytes, commit, sha256: createHash('sha256').update(bytes).digest('hex'), json: JSON.parse(bytes.toString('utf8')) };
    files.set(path, f);
  }
  return f;
};

let changed = 0;
for (const [cc, rows] of Object.entries(MAPPING)) {
  const keys = new Set<string>();
  const out: PlatformSection = { country: cc, rows: [] };
  for (const m of rows) {
    const where = `${cc}#${m.key} (${REF}:${m.path})`;
    if (keys.has(m.key)) fail(`duplicate key ${cc}#${m.key}`);
    keys.add(m.key);
    if (!(m.unit in units)) fail(`${where}: unit '${m.unit}' is not in library/global/units.yaml`);
    const f = readMain(m.path);
    const value = pick(f.json, m.json_path, where);
    if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${where}: ${m.json_path} is not a finite number (${JSON.stringify(value)})`);
    const year = m.year_path ? pick(f.json, m.year_path, where) : undefined;
    if (year !== undefined && typeof year !== 'number') fail(`${where}: ${m.year_path} is not a number`);
    const row: PlatformRow = {
      key: m.key, value: value as number, unit: m.unit, label: m.label,
      ...(year !== undefined ? { year: year as number } : {}),
      ...(m.status_date_path ? { status_date: String(pick(f.json, m.status_date_path, where)) } : {}),
      source: { repo: 'koregen', ref: REF, commit: f.commit, path: m.path, json_path: m.json_path, sha256: f.sha256 },
    };
    out.rows.push(row);
  }
  const text = `# library section \`platform\` (${cc}) — Koregen platform numbers, cited as kgn:${cc}#<key>.\n`
    + `# Written by scripts/sync-platform.ts from Koregen ${REF}; do not edit by hand.\n`
    + stringify(out, { lineWidth: 0, minContentWidth: 0, aliasDuplicateObjects: false });
  const target = join(ROOT, 'library', cc, 'platform.yaml');
  const before = existsSync(target) ? readFileSync(target, 'utf8') : '';
  const same = before === text;
  if (!same) changed++;
  if (!CHECK && !same) writeFileSync(target, text);
  console.log(`  ${same ? '=' : CHECK ? '≠' : '✎'} library/${cc}/platform.yaml — ${out.rows.map((r) => `${r.key}=${r.value} ${r.unit}`).join(', ')}`);
}
for (const [path, f] of files) console.log(`    ${REF}:${path} @ ${f.commit.slice(0, 12)} sha256 ${f.sha256.slice(0, 12)}`);
if (CHECK && changed) fail(`${changed} file(s) out of date — run npm run sync-platform`);
