// SPDX-License-Identifier: MIT
// Read the measure tree of this repo into the shapes the validator (and the curve bake) use.
// Data only: nothing here executes content from the tree.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { SECTIONS, byNaturalId } from './layout';
import type { Library, Measure } from './schema';

export interface MeasureFile {
  file: string; // path relative to the repo root
  measure: Measure;
}

function readYaml(path: string): unknown {
  return parse(readFileSync(path, 'utf8'));
}

/** Assemble the library of one country from library/global + library/<cc>. */
export function loadLibrary(root: string, country: string): Library {
  const lib: Record<string, unknown> = {};
  for (const s of SECTIONS) {
    const dir = s.scope === 'global' ? 'global' : country;
    const path = join(root, 'library', dir, s.file);
    if (!existsSync(path)) throw new Error(`library section ${s.key}: missing ${join('library', dir, s.file)}`);
    lib[s.key] = readYaml(path);
  }
  return lib as unknown as Library;
}

/** Every measures/<cc>/*.yaml, parsed, in natural id order. Throws on a file whose id ≠ its name. */
export function loadMeasureFiles(root: string, country: string): MeasureFile[] {
  const dir = join(root, 'measures', country);
  const out: MeasureFile[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.yaml'))) {
    const rel = join('measures', country, name);
    const doc = readYaml(join(root, rel)) as Measure;
    if (!doc || typeof doc !== 'object' || typeof doc.id !== 'string') throw new Error(`${rel}: not a measure document (no id)`);
    if (`${doc.id}.yaml` !== name) throw new Error(`${rel}: id ${doc.id} does not match the file name`);
    out.push({ file: rel, measure: doc });
  }
  return out.sort((a, b) => byNaturalId(a.measure, b.measure));
}
