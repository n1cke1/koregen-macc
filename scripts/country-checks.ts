// SPDX-License-Identifier: MIT
// Tree-wide country rules (W6a) that a single measure document cannot check on its own:
//
//   - a measure in measures/<cc>/ has `country: <cc>`;
//   - `derived_from` names a measure that exists (in any country);
//   - a measure's refs resolve in library/global + library/<its country> only: an id that lives
//     only in another country's stratum (library/<other>/) is an error with that name.
//
// The per-document rules (country required, id prefix, `kgn:<cc>` = country) are in the validator
// itself (validator/ingest.ts `countryIssues`), so the MCP and the curve bake apply them too.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Library, Measure } from '../validator/schema';

/** Every library id in a value: map keys whose value is an object with that `id`, and every `id` field. */
function collectIds(v: unknown, out: Set<string>): Set<string> {
  if (Array.isArray(v)) for (const x of v) collectIds(x, out);
  else if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.id === 'string') out.add(o.id);
    for (const x of Object.values(o)) collectIds(x, out);
  }
  return out;
}

/** Library ids of the assembled library of one country (global + <cc> strata). */
export const libraryIds = (library: Library): Set<string> => collectIds(library, new Set());

/** Ids of every country stratum present under library/ (any sections it has), by country. */
export function countryStrata(root: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const lib = join(root, 'library');
  for (const d of readdirSync(lib, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name === 'global') continue;
    const ids = new Set<string>();
    for (const f of readdirSync(join(lib, d.name)).filter((x) => x.endsWith('.yaml'))) {
      collectIds(parse(readFileSync(join(lib, d.name, f), 'utf8')), ids);
    }
    out.set(d.name, ids);
  }
  return out;
}

/** Every measure id of the tree, all countries. */
export function allMeasureIds(root: string): Set<string> {
  const ids = new Set<string>();
  const dir = join(root, 'measures');
  if (!existsSync(dir)) return ids;
  for (const cc of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const f of readdirSync(join(dir, cc.name)).filter((x) => x.endsWith('.yaml'))) ids.add(f.replace(/\.yaml$/, ''));
  }
  return ids;
}

/** Library ids a measure points at: `res|obj|prd|sub:<id>` refs and `*_ref` fields. */
function referencedIds(m: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(m)) for (const x of m) referencedIds(x, out);
  else if (m && typeof m === 'object') {
    for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
      if (typeof v === 'string') {
        const r = v.match(/^(?:res|obj|prd|sub):([^#]+)/);
        if (r) out.add(r[1]);
        else if (k.endsWith('_ref') && k !== 'sector_ref' && k !== 'owner_ref') out.add(v);
      } else referencedIds(v, out);
    }
  }
  return out;
}

export interface CountryContext {
  cc: string; // the measure's directory country (or the --file country)
  ownIds: Set<string>; // ids of library/global + library/<cc>
  strata: Map<string, Set<string>>; // ids per country stratum
  measureIds: Set<string>; // every measure id of the tree
  checkDir: boolean; // a tree file: country must equal its directory
}

export function countryTreeIssues(m: Measure, ctx: CountryContext): string[] {
  const errs: string[] = [];
  const country = (m as { country?: unknown }).country;
  if (ctx.checkDir && typeof country === 'string' && country !== ctx.cc) {
    errs.push(`country '${country}' but the file is in measures/${ctx.cc}/`);
  }
  if (typeof m.derived_from === 'string' && !ctx.measureIds.has(m.derived_from)) {
    errs.push(`derived_from '${m.derived_from}': no such measure in measures/*/`);
  }
  for (const id of referencedIds(m)) {
    if (ctx.ownIds.has(id)) continue;
    const homes = [...ctx.strata].filter(([cc, ids]) => cc !== ctx.cc && ids.has(id)).map(([cc]) => `library/${cc}/`);
    if (homes.length) errs.push(`ref '${id}' is in ${homes.join(', ')}, not in library/global or library/${ctx.cc}/: a measure resolves only in its own country's strata`);
  }
  return errs;
}
