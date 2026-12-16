// SPDX-License-Identifier: MIT
// Clone the KZ library and measures to another country (W6b). Pure planning: nothing here writes
// files — scripts/clone-country.ts writes, scripts/clones-table.ts reports.
//
// Input: library/kz/ + measures/kz/ + sources/country-data/<cc>.yaml (one row per KZ indicator,
// status country / global / absent / unknown, value in the KZ unit).
//
// Library (library/<cc>/, country sections only):
//   country  → the country value, provenance from the data row;
//   global   → the KZ value, provenance «global, same as KZ»;
//   absent   → 0 (measures that depend on it are not generated);
//   unknown  → KZ value × the pool ratio of its subsector (country pool / KZ pool), confidence low.
// The value fields that mirror an indicator (resource price/ef, technology capex_ud, product
// carbon_footprint) follow the indicator. platform.yaml comes from scripts/sync-platform.ts.
//
// Measures (measures/<cc>/<cc>-N.yaml from kz-N): `country`, `derived_from: kz-N`, `scope: draft`,
// names unchanged, `kgn:kz#` → `kgn:<cc>#`. Inputs:
//   base_emissions (sector baseline)         → the country pool;
//   an input the data file has for <cc>      → that value (INPUT_INDICATOR);
//   global inputs                            → unchanged;
//   absolute KZ volumes (EXTENSIVE units)    → × pool ratio of the measure's pool, confidence low;
//   other kz_specific inputs (shares, …)     → carried over, «transferred from KZ, not verified».
// Literal amounts in materials / created / retired technologies (mUSD, capacities, quantities) are
// KZ volumes too and get the same pool ratio.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { Measure } from '../validator/schema';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CLONE_COUNTRIES = ['uz', 'kg', 'tj', 'tm'] as const;
export const COUNTRY_NAME: Record<string, string> = { uz: 'Uzbekistan', kg: 'Kyrgyzstan', tj: 'Tajikistan', tm: 'Turkmenistan', kz: 'Kazakhstan' };

/** Country sections of library/kz that are cloned (platform.yaml is synced, not cloned). */
export const CLONED_SECTIONS = ['resources', 'technologies', 'products', 'references', 'indicators', 'subsectors', 'globals'] as const;
const SECTION_FILE: Record<string, string> = {
  resources: 'resources.yaml', technologies: 'technologies.yaml', products: 'products.yaml', references: 'references.yaml',
  indicators: 'indicators.yaml', subsectors: 'subsectors.yaml', globals: 'globals.yaml',
};
export const sectionFile = (key: string) => SECTION_FILE[key];

/** Measures never cloned, with the reason. */
export const NOT_CLONED: Record<string, string> = {
  'kz-24': 'afforestation: the sign convention of the forestry pool is unresolved (KZ 10 Mt placeholder vs. country net sinks)',
};
/** Measures cloned only to some countries. */
export const ONLY_FOR: Record<string, { countries: string[]; reason: string }> = {
  'kz-5': { countries: ['uz'], reason: 'nuclear: only Uzbekistan has a nuclear programme' },
};
/** A pool the country data leave `unknown`: the subsector whose pool ratio stands in for it. */
export const POOL_PROXY: Record<string, string> = {
  // KG/TJ «coal fleet» is 1.A.1 all fuels (coal CHP + heat); UZ is a coal-share estimate. Coal-based
  // district heat has no own inventory line in any of the four documents.
  '1.A.1.coal_heat': '1.A.1.coal_power',
  // No pool of its own (RES potential): the measures that use it sit on the coal-power pool.
  '1.A.1.res_power': '1.A.1.coal_power',
};
/** A measure input that is the same quantity as a library indicator: the country value replaces it
 *  when the data file has one (status `country`). */
export const INPUT_INDICATOR: Record<string, Record<string, string>> = {
  'kz-2': { q_coal: 'ind_coal_lhv', q_gas: 'ind_gas_lhv' },
  'kz-27': { q_coal: 'ind_coal_lhv', q_gas: 'ind_gas_lhv', comb_coal: 'ind_coal_comb', comb_gas: 'ind_gas_comb' },
  'kz-16': { methane_price: 'ind_methane_price' },
};
/** An absolute volume that also scales with the grid EF (an EF substitution, not only a volume). */
export const GRID_EF_SCALED: Record<string, string[]> = {
  'kz-10': ['grid_growth_kt'], // grid emissions of the EV fleet's electricity
};
/** Clones whose key input stays a KZ number that decides the result (status `research`). */
export const RESEARCH: Record<string, string> = {
  'kz-5': 'NPP size scaled by the coal-power pool ratio (not a real unit size); UZ nuclear would displace gas, not coal (EF 1 t/MWh kept)',
  'kz-16': 'emission factor 194 kt/mln m³ transferred from KZ (already outside ref_degas_factor)',
};

/** Units of absolute volumes (scaled by the pool ratio). Every input unit must be in one of the two lists. */
const EXTENSIVE = new Set(['МВт', 'МВт(т)', 'кВт', 'ГВт·ч/год', 'тыс. Гкал/год', 'шт', 'тыс. шт', 'км', 'mUSD', 'mUSD/yr',
  'млрд м³/год', 'млн м³', 'тыс. га', 'тыс. голов', 'голов', 'kt CO₂eq/yr', 'Мт CO₂eq/год']);
const INTENSIVE = new Set(['доля', 'коэф.', 'COP', 'лет', 'км/год', 'л/100км', 'кгCO₂/л', '$/авто', 'тCO₂/Гкал', 'tCO₂/Гкал',
  'эт', 'м', '$/кВт/год', 'ГДж/т', 'ГДж/тыс. м³', '$/тыс. м³', 'kt CO₂eq/(млн м³)', 'kt CO₂eq/(тыс. голов·год)',
  'тCO₂/(га·год)', 'кг CO₂/ГДж']);
const isIntensive = (u: string) => INTENSIVE.has(u) || /^доля( |$)/.test(u);
/** Literal amounts on materials / technologies that are KZ volumes. */
const LITERAL_FIELDS = ['capacity', 'capex_musd', 'opex_musd', 'maintenance_capex_musd', 'cost_musd', 'qty'];

export interface DataRow {
  id: string; kz_value: number | null; kz_unit: string | null;
  status: 'country' | 'global' | 'absent' | 'unknown';
  value: number | null; unit: string | null; year: number | null; source: string | null; url: string | null;
  confidence: 'high' | 'medium' | 'low' | null; method: string | null; note: string | null;
}
type Obj = Record<string, unknown>;
type Prov = Obj & { source_type: string; confidence: string; citation?: string };

const readYaml = (p: string) => parse(readFileSync(p, 'utf8'));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
/** Six significant digits: generated numbers stay readable and a rerun stays byte-equal. */
export const sig = (x: number) => (x === 0 ? 0 : Number(x.toPrecision(6)));
const join2 = (...xs: Array<string | null | undefined>) => xs.filter((x) => x && x.trim()).join(' — ');

export function loadCountryData(root: string, cc: string): Map<string, DataRow> {
  const p = join(root, 'sources/country-data', `${cc}.yaml`);
  if (!existsSync(p)) throw new Error(`no sources/country-data/${cc}.yaml`);
  const rows = readYaml(p) as DataRow[];
  return new Map(rows.map((r) => [r.id, r]));
}

export interface KzTree {
  sections: Record<string, unknown>;
  indicators: Array<Obj & { id: string; key: string; owner_kind: string; owner_ref: string; value: number; unit: string; provenance?: Prov }>;
  measures: Measure[];
}
export function loadKz(root: string): KzTree {
  const sections: Record<string, unknown> = {};
  for (const k of CLONED_SECTIONS) sections[k] = readYaml(join(root, 'library/kz', SECTION_FILE[k]));
  const mdir = join(root, 'measures/kz');
  const measures = readdirSync(mdir).filter((f) => f.endsWith('.yaml')).map((f) => readYaml(join(mdir, f)) as Measure)
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  return { sections, indicators: sections.indicators as KzTree['indicators'], measures };
}

const SOURCE_TYPE = (method: string | null, source: string | null): string => {
  const m = `${method ?? ''} ${source ?? ''}`.toLowerCase();
  if (/inventory|national statistics/.test(m)) return 'official_stat';
  if (/^\s*estimate|estimate from/.test(m)) return 'expert_estimate';
  return 'literature';
};
const isUrl = (u: string | null) => !!u && /^https?:\/\//.test(u);

/** Provenance of a value taken from the country data file. */
function dataProv(d: DataRow, cc: string, prefix = ''): Prov {
  const where = d.url && !isUrl(d.url) ? `file ${d.url}` : '';
  return {
    source_type: SOURCE_TYPE(d.method, d.source),
    citation: join2(prefix, d.source, d.year ? `year ${d.year}` : '', d.method ? `method: ${d.method}` : '', d.note, where,
      `sources/country-data/${cc}.yaml#${d.id}`),
    ...(isUrl(d.url) ? { url: d.url } : {}),
    confidence: d.confidence ?? 'low',
    geo_applicability: 'kz_specific', // country-specific (the enum predates other countries)
  };
}

export interface Pool {
  sub: string; ind: string; kz: number; cc: number; ratio: number;
  status: 'country' | 'absent' | 'proxy' | 'none';
  proxy?: string; // subsector whose ratio stands in
  note: string; // one line for provenance
}

/** The `max_emissions` pool of a subsector in <cc> and its ratio to KZ. */
export function poolOf(kz: KzTree, data: Map<string, DataRow>, cc: string, sub: string, seen: string[] = []): Pool {
  const ind = kz.indicators.find((i) => i.owner_kind === 'subsector' && i.owner_ref === sub && i.key === 'max_emissions');
  const proxySub = POOL_PROXY[sub];
  if (!ind) {
    if (!proxySub || seen.includes(sub)) return { sub, ind: '', kz: 0, cc: 0, ratio: NaN, status: 'none', note: `no pool for ${sub}` };
    const p = poolOf(kz, data, cc, proxySub, [...seen, sub]);
    return { ...p, sub, ind: '', status: 'proxy', proxy: proxySub, note: `${sub} has no pool; ratio of ${proxySub} (${p.note})` };
  }
  const d = data.get(ind.id);
  if (!d) throw new Error(`sources/country-data/${cc}.yaml has no row ${ind.id}`);
  if (d.status === 'country') {
    const v = d.value as number;
    return { sub, ind: ind.id, kz: ind.value, cc: v, ratio: v / ind.value, status: 'country', note: `${ind.id}: ${cc} ${v} / kz ${ind.value} ${ind.unit}` };
  }
  if (d.status === 'absent') return { sub, ind: ind.id, kz: ind.value, cc: 0, ratio: 0, status: 'absent', note: `${ind.id} absent in ${cc}` };
  if (d.status === 'unknown' && proxySub && !seen.includes(sub)) {
    const p = poolOf(kz, data, cc, proxySub, [...seen, sub]);
    return { sub, ind: ind.id, kz: ind.value, cc: sig(ind.value * p.ratio), ratio: p.ratio, status: 'proxy', proxy: proxySub,
      note: `${ind.id} unknown in ${cc}; ratio of ${proxySub} (${p.note})` };
  }
  throw new Error(`${cc}: pool ${ind.id} is '${d.status}' and ${sub} has no POOL_PROXY`);
}

/** The cloned library sections of <cc> (platform.yaml excluded). */
export function cloneLibrary(kz: KzTree, data: Map<string, DataRow>, cc: string): Record<string, unknown> {
  const out = clone(kz.sections);
  const indicators = out.indicators as KzTree['indicators'];
  for (const row of indicators) {
    const d = data.get(row.id);
    if (!d) throw new Error(`sources/country-data/${cc}.yaml has no row ${row.id} — every KZ indicator needs one`);
    const kzProv = (row.provenance ?? { source_type: 'placeholder', confidence: 'low' }) as Prov;
    if (d.status === 'country') {
      row.value = d.value as number;
      row.provenance = dataProv(d, cc);
    } else if (d.status === 'global') {
      row.provenance = { ...kzProv, citation: join2(kzProv.citation, 'global, same as KZ') };
    } else if (d.status === 'absent') {
      row.value = 0;
      row.provenance = dataProv(d, cc, `absent in ${cc}`);
    } else {
      const ratio = row.owner_kind === 'subsector' ? poolOf(kz, data, cc, row.owner_ref) : null;
      if (ratio && Number.isFinite(ratio.ratio) && ratio.ratio > 0) {
        row.value = sig(row.value * ratio.ratio);
        row.provenance = {
          source_type: 'expert_estimate',
          citation: join2(`unknown for ${cc}: KZ ${kzValue(kz, row.id)} ${row.unit} × pool ratio ${sig(ratio.ratio)} (${ratio.note})`, d.note),
          confidence: 'low', geo_applicability: 'other_country',
          kz_reliability: `scaled from KZ by the subsector pool ratio; not verified for ${cc}`,
        };
      } else {
        // No usable ratio (e.g. a net-sink pool): the KZ value stays as a placeholder.
        row.provenance = {
          source_type: 'placeholder',
          citation: join2(`unknown for ${cc}; no usable pool ratio${ratio ? ` (${ratio.note})` : ''} — KZ value kept as a placeholder`, d.note),
          confidence: 'low', geo_applicability: 'other_country',
        };
      }
    }
  }
  // Value fields that mirror an indicator follow it.
  const res = out.resources as Record<string, Obj>;
  const tech = out.technologies as Record<string, Obj & { indicators?: Array<{ key: string; value: number }> }>;
  const prod = out.products as Record<string, Obj>;
  for (const i of indicators) {
    if (i.owner_kind === 'resource' && res[i.owner_ref] && i.key in res[i.owner_ref] && typeof res[i.owner_ref][i.key] === 'number') res[i.owner_ref][i.key] = i.value;
    if (i.owner_kind === 'object' && tech[i.owner_ref]) {
      const t = tech[i.owner_ref];
      if (typeof t[i.key] === 'number') t[i.key] = i.value;
      for (const x of t.indicators ?? []) if (x.key === i.key) x.value = i.value;
    }
    if (i.owner_kind === 'product' && prod[i.owner_ref]) {
      const f = prod[i.owner_ref][i.key] as { value?: number } | undefined;
      if (f && typeof f.value === 'number') f.value = i.value;
    }
  }
  return out;
}
const kzValue = (kz: KzTree, id: string) => kz.indicators.find((i) => i.id === id)!.value;

export type CloneStatus = 'auto' | 'scaled' | 'research' | 'n/a';
export interface ClonePlan {
  kzId: string; id: string; cc: string; status: CloneStatus;
  reasons: string[]; // why n/a or research; scaled items for scaled
  pool?: Pool;
  doc?: Measure;
}

/** Library rows a measure depends on: `res|obj|prd|sub:<id>#<key>` refs + the limit indicator. */
function dependsOn(m: Measure, kz: KzTree): string[] {
  const text = JSON.stringify(m);
  const ids = new Set<string>();
  const kind: Record<string, string> = { res: 'resource', obj: 'object', prd: 'product', sub: 'subsector' };
  for (const [, p, owner, key] of text.matchAll(/"(res|obj|prd|sub):([^"#]+)#([a-z_0-9]+)"/g)) {
    const ind = kz.indicators.find((i) => i.owner_kind === kind[p] && i.owner_ref === owner && i.key === key);
    if (ind) ids.add(ind.id);
  }
  const lim = m.potential?.limit?.indicator_ref;
  if (lim) ids.add(lim);
  return [...ids].sort();
}

const poolSub = (m: Measure) => {
  const r = m.potential?.pool_ref;
  const mm = typeof r === 'string' ? r.match(/^sub:([^#]+)#max_emissions$/) : null;
  if (!mm) throw new Error(`${m.id}: potential.pool_ref '${r}' is not sub:<subsector>#max_emissions`);
  return mm[1];
};

/** Deep string replace (kgn refs). */
function mapStrings(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === 'string') return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, f)]));
  return v;
}

/** Plan (and build) the clone of one KZ measure for <cc>. `gridEf` = {kz, cc} Koregen grid EF averages. */
export function planClone(kz: KzTree, data: Map<string, DataRow>, cc: string, m: Measure, gridEf: { kz: number; cc: number }): ClonePlan {
  const id = m.id.replace(/^kz-/, `${cc}-`);
  const base = { kzId: m.id, id, cc };
  if (NOT_CLONED[m.id]) return { ...base, status: 'n/a', reasons: [NOT_CLONED[m.id]] };
  const only = ONLY_FOR[m.id];
  if (only && !only.countries.includes(cc)) return { ...base, status: 'n/a', reasons: [only.reason] };
  const sub = poolSub(m);
  const pool = poolOf(kz, data, cc, sub);
  if (pool.status === 'absent' || !(pool.cc > 0)) return { ...base, status: 'n/a', pool, reasons: [`pool ${pool.ind || sub} is ${pool.status === 'absent' ? 'absent' : pool.cc} in ${cc}`] };
  const deps = dependsOn(m, kz);
  const absent = deps.filter((i) => data.get(i)?.status === 'absent');
  if (absent.length) return { ...base, status: 'n/a', pool, reasons: [`depends on ${absent.join(', ')}, absent in ${cc}`] };

  const r = pool.ratio;
  const poolLine = `pool ratio ${sig(r)} (${pool.note})`;
  const research: string[] = [];
  if (pool.status === 'proxy') research.push(`pool proxied: ${pool.note}`);
  const lim = m.potential?.limit?.indicator_ref;
  if (lim && data.get(lim)?.status === 'unknown') research.push(`limit ${lim} unknown in ${cc} (scaled by the pool ratio)`);
  if (RESEARCH[m.id]) research.push(RESEARCH[m.id]);
  const scaled: string[] = [];

  const doc = mapStrings(clone(m), (s) => s.replace(/^kgn:kz#/, `kgn:${cc}#`)) as Measure & Obj;
  const inputs = (doc.inputs ?? {}) as Record<string, { value: number; unit?: string; provenance: Prov }>;
  const newProv: Record<string, Prov> = {};
  for (const [k, inp] of Object.entries(inputs)) {
    const p = inp.provenance ?? ({ source_type: 'placeholder', confidence: 'low' } as Prov);
    const unit = inp.unit ?? '';
    const libInd = INPUT_INDICATOR[m.id]?.[k];
    const d = libInd ? data.get(libInd) : undefined;
    if (k === 'base_emissions') {
      const row = data.get(pool.ind)!;
      inp.value = pool.cc;
      inp.provenance = pool.status === 'country' ? dataProv(row, cc, `sector baseline ${pool.ind}`)
        : { source_type: 'expert_estimate', citation: `sector baseline: ${pool.note}`, confidence: 'low', geo_applicability: 'other_country' };
    } else if (libInd && d?.status === 'country') {
      inp.value = d.value as number;
      inp.provenance = dataProv(d, cc, `library ${libInd}`);
    } else if (p.geo_applicability === 'global') {
      // unchanged
    } else if (EXTENSIVE.has(unit)) {
      const ef = GRID_EF_SCALED[m.id]?.includes(k);
      const f = ef ? r * (gridEf.cc / gridEf.kz) : r;
      inp.value = sig(inp.value * f);
      inp.provenance = {
        source_type: 'expert_estimate',
        citation: join2(`KZ ${m.inputs![k].value} ${unit} × ${poolLine}`
          + (ef ? ` × grid EF ratio ${sig(gridEf.cc / gridEf.kz)} (kgn:${cc}#grid_ef_avg ${gridEf.cc} / kgn:kz#grid_ef_avg ${gridEf.kz})` : ''),
        `KZ: ${p.citation ?? ''}`),
        confidence: 'low', geo_applicability: 'other_country',
        kz_reliability: `KZ volume scaled to ${cc}; not verified for ${cc}`,
      };
      scaled.push(`inputs.${k}`);
    } else if (isIntensive(unit)) {
      inp.provenance = { ...p, confidence: 'low', geo_applicability: 'other_country', kz_reliability: `transferred from KZ, not verified for ${cc}` };
    } else {
      throw new Error(`${m.id}.inputs.${k}: unit '${unit}' is neither EXTENSIVE nor INTENSIVE in scripts/clone-lib.ts — classify it`);
    }
    newProv[`inputs.${k}`] = inp.provenance;
  }
  // Literal KZ amounts on materials and technologies.
  for (const list of ['materials', 'created_technologies', 'retired_technologies'] as const) {
    const arr = doc[list] as Obj[] | undefined;
    (arr ?? []).forEach((it, i) => {
      for (const f of LITERAL_FIELDS) {
        if (typeof it[f] !== 'number' || it[f] === 0) continue;
        const path = `${list}[${i}].${f}`;
        const kzv = it[f] as number;
        it[f] = sig(kzv * r);
        newProv[path] = {
          source_type: 'expert_estimate',
          citation: `KZ ${kzv} × ${poolLine}; KZ prices and costs`,
          confidence: 'low', geo_applicability: 'other_country',
          kz_reliability: `KZ amount scaled to ${cc}; not verified for ${cc}`,
        };
        scaled.push(path);
      }
    });
  }
  // sources (provenance of the bare numbers, keyed by path) follow the new provenance.
  const sources = (doc.sources ?? {}) as Record<string, { provenance: Prov }>;
  for (const [path, prov] of Object.entries(newProv)) {
    if (path.startsWith('inputs.') && !sources[path]) continue;
    sources[path] = { ...(sources[path] ?? {}), provenance: prov };
  }
  if (doc.sources !== undefined || Object.keys(sources).length) doc.sources = sources;

  // Key order: id, country, derived_from, then as in kz-N; scope draft.
  const out: Obj = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === 'id') out.id = id;
    else if (k === 'country') { out.country = cc; out.derived_from = m.id; }
    else if (k === 'derived_from') continue;
    else if (k === 'scope') out.scope = 'draft';
    else out[k] = v;
  }
  const status: CloneStatus = research.length ? 'research' : scaled.length ? 'scaled' : 'auto';
  return { ...base, status, pool, reasons: status === 'research' ? research : scaled, doc: out as unknown as Measure };
}

/** Koregen grid EF average of a country from its synced platform.yaml. */
export function gridEfOf(root: string, cc: string): number {
  const p = join(root, 'library', cc, 'platform.yaml');
  if (!existsSync(p)) throw new Error(`library/${cc}/platform.yaml missing — run scripts/sync-platform.ts`);
  const row = ((readYaml(p) as { rows: Array<{ key: string; value: number }> }).rows ?? []).find((x) => x.key === 'grid_ef_avg');
  if (!row) throw new Error(`library/${cc}/platform.yaml has no grid_ef_avg`);
  return row.value;
}

export function planCountry(root: string, cc: string): { library: Record<string, unknown>; plans: ClonePlan[] } {
  const kz = loadKz(root);
  const data = loadCountryData(root, cc);
  const gridEf = { kz: gridEfOf(root, 'kz'), cc: gridEfOf(root, cc) };
  return { library: cloneLibrary(kz, data, cc), plans: kz.measures.map((m) => planClone(kz, data, cc, m, gridEf)) };
}
