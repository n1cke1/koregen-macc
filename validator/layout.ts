// SPDX-License-Identifier: MIT
// The on-disk layout of this repo: where each library section and each measure lives.
//
//   measures/<cc>/<id>.yaml            one measure document per file (published and drafts; `scope` says which)
//   library/global/<section>.yaml      sections that do not depend on the country
//   library/<cc>/<section>.yaml        country-specific sections
//   library/<cc>/platform.yaml          Koregen platform numbers (synced from Koregen main, not hand-edited)
//
// Strata (W6a): a section is global only if none of its rows depends on the country. Today:
//   global  — checks, uiHelp, formulaTemplates, units, bridges (rules, notation, physics; no values
//             tied to a place);
//   country — resources (prices, EFs), indicators (subsector baselines, object values), subsectors
//             (BTR1 baselines), globals, platform (Koregen numbers of that country), technologies
//             (per-measure objects obj_kz<N>_<i> with KZ-scale lump costs, e.g. 50 mUSD/plant),
//             products (carbon footprints on the KZ coal baseline), references (the enteric
//             corridor is a KZ/regional factor; capex corridors are cited for the KZ measures).
// A measure resolves in library/global + library/<its country> only (scripts/country-checks.ts).
//
// SECTIONS is also the key order of the assembled library object; the curve bake
// (macc-online) reproduces its bundles byte for byte only if this order is kept.

export type SectionScope = 'global' | 'country';

export interface Section {
  key: string; // key in the assembled library object
  file: string; // file name under library/global/ or library/<cc>/
  scope: SectionScope;
}

export const SECTIONS: Section[] = [
  { key: 'resources', file: 'resources.yaml', scope: 'country' },
  { key: 'technologies', file: 'technologies.yaml', scope: 'country' },
  { key: 'products', file: 'products.yaml', scope: 'country' },
  { key: 'references', file: 'references.yaml', scope: 'country' },
  { key: 'checks', file: 'checks.yaml', scope: 'global' },
  { key: 'indicators', file: 'indicators.yaml', scope: 'country' },
  { key: 'subsectors', file: 'subsectors.yaml', scope: 'country' },
  { key: 'uiHelp', file: 'ui-help.yaml', scope: 'global' },
  { key: 'formulaTemplates', file: 'formula-templates.yaml', scope: 'global' },
  { key: 'globals', file: 'globals.yaml', scope: 'country' },
  { key: 'units', file: 'units.yaml', scope: 'global' },
  { key: 'bridges', file: 'bridges.yaml', scope: 'global' },
  // Koregen platform numbers cited as `kgn:<cc>#<key>`; written by scripts/sync-platform.ts only.
  { key: 'platform', file: 'platform.yaml', scope: 'country' },
];

/** Natural id order: kz-1, kz-2, …, kz-10. */
export const byNaturalId = (a: { id: string }, b: { id: string }) =>
  a.id.localeCompare(b.id, 'en', { numeric: true });
