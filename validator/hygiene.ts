// SPDX-License-Identifier: MIT
// Copied from macc-online src/lib/measure/hygiene.ts @ de7137e2697f by scripts/copy-validator.ts — edit there, not here.
// Library and measure hygiene (W3d): two checks over the whole tree, not only inside a formula.
//
//   • units — every unit string (`unit`, `capex_ud_unit`, `service_unit`) resolves in the unit
//     vocabulary: the code seed (`dimensions.ts` UNIT_TABLE) plus the library overlay
//     (`library.units`). An empty string is unknown too. The dimensional fold only sees the units
//     inside an abatement formula; this check sees every unit a reader is shown.
//   • Russian names — every `name.ru` / `label.ru` is Russian text. Flagged: `ru` with no Cyrillic
//     letter that reads as Latin words (a run of 3+ lowercase Latin letters). Abbreviations and
//     formulas pass (CCS, CO₂, LNG, O&M, 3-NOP); so does any `ru` with a Cyrillic letter.
//
// Pure functions over plain data: the koregen-macc `validate` script runs them; nothing here
// changes how a measure computes.
import { mergeUnits, validateUnit, type Dimension, type UnitInfo } from './dimensions';

/** Keys whose string value is a unit of measure. (`service_unit_ref` is a product ref, not a unit.) */
export const UNIT_KEYS: readonly string[] = ['unit', 'capex_ud_unit', 'service_unit'];

/** Seed + overlay, the same table the dimensional fold uses (overlay wins by id). */
export function unitVocabulary(overlay: Record<string, UnitInfo> | undefined): Record<string, UnitInfo> {
  const list = Object.entries(overlay ?? {}).map(([id, u]) => ({ id, dim: u.dim, scale: u.scale }));
  return mergeUnits(list);
}

/** Problems in the overlay itself: each entry must be a valid unit (fixed base dims, integer exponents, non-zero scale). */
export function overlayUnitIssues(overlay: Record<string, { dim?: Dimension; scale?: number }> | undefined): string[] {
  const out: string[] = [];
  for (const [id, u] of Object.entries(overlay ?? {})) {
    for (const e of validateUnit({ id, dim: u?.dim, scale: u?.scale })) out.push(`units['${id}']: ${e}`);
  }
  return out;
}

/** Every unit string under `doc` that does not resolve; one message per occurrence, with its path. */
export function unknownUnits(doc: unknown, vocab: Record<string, UnitInfo>, at: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`)); return; }
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (UNIT_KEYS.includes(k) && typeof x === 'string' && !(x.trim() in vocab)) {
        out.push(`${path}.${k}: unknown unit '${x}' (add it to library/global/units.yaml or use an existing spelling)`);
      }
      walk(x, `${path}.${k}`);
    }
  };
  walk(doc, at);
  return out;
}

const CYRILLIC = /[Ѐ-ӿ]/;
const LATIN_WORD = /[a-z]{3,}/;

/** True when `ru` is acceptable as Russian text (see the header for the rule). */
export function isRussianText(ru: string): boolean {
  if (CYRILLIC.test(ru)) return true;
  return !LATIN_WORD.test(ru);
}

/** Every `name` / `label` object under `doc` whose `ru` is not Russian; one message per occurrence. */
export function nonRussianNames(doc: unknown, at: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`)); return; }
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if ((k === 'name' || k === 'label') && x && typeof x === 'object' && !Array.isArray(x)) {
        const ru = (x as Record<string, unknown>).ru;
        if (typeof ru === 'string' && !isRussianText(ru)) {
          const en = (x as Record<string, unknown>).en;
          out.push(`${path}.${k}.ru is not Russian: '${ru}'${ru === en ? ' (same as en)' : ''}`);
        }
      }
      walk(x, `${path}.${k}`);
    }
  };
  walk(doc, at);
  return out;
}
