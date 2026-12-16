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
//
// W6d rules (sources/country-data/marginal-fuel.yaml; each is a table below):
//   a  displaced fuel — power / heat measures price the fuel they save with the country's marginal fuel
//      (FUEL_RULES): the saving literals follow displaced emissions × the fuel's cost per tCO2 (price, EF,
//      LHV of the country), `res:coal#ef` in the abatement becomes the marginal fuel's EF, the heat boiler EF
//      follows the fuel; volumes (MW, GWh, Gcal) are scaled on the displaced-emissions basis, so abatement
//      stays pool × KZ share;
//   b  nuclear (kz-5) — the unit size is the project (marginal-fuel.yaml), the EF is the displaced fuel's;
//   c  RES / nuclear / heat measures of a gas country sit on the gas power / gas heat pool (library rows
//      generated from marginal-fuel.yaml), not on the coal pool that is absent or tiny there;
//   d  an extensive amount is scaled whatever its geo flag says (KZ kz-17 `satellite_capex` was `global`);
//   e  KG/TJ: the 1.A.1 total is split once into power and heat pools (marginal-fuel.yaml), so heat
//      measures no longer proxy on the power pool.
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
  /** W6d: a row that has no KZ counterpart (the gas pools); it becomes an extra indicator of the country library. */
  extra?: { key: string; owner_kind: string; owner_ref: string };
}
export interface SectorFuel { fuel: 'coal' | 'gas'; pool_mt: number | null; boiler_ef?: number; source: string; confidence: 'high' | 'medium' | 'low' }
export interface FuelCfg { power: SectorFuel; heat: SectorFuel; nuclear?: { cap_mw: number; source: string; confidence: 'high' | 'medium' | 'low' } }
type Obj = Record<string, unknown>;
type Prov = Obj & { source_type: string; confidence: string; citation?: string };

const readYaml = (p: string) => parse(readFileSync(p, 'utf8'));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
/** Six significant digits: generated numbers stay readable and a rerun stays byte-equal. */
export const sig = (x: number) => (x === 0 ? 0 : Number(x.toPrecision(6)));
const join2 = (...xs: Array<string | null | undefined>) => xs.filter((x) => x && x.trim()).join(' — ');

export function loadFuelCfg(root: string, cc: string): FuelCfg {
  const p = join(root, 'sources/country-data/marginal-fuel.yaml');
  const all = existsSync(p) ? (readYaml(p) as Record<string, FuelCfg>) : {};
  if (!all[cc]) throw new Error(`sources/country-data/marginal-fuel.yaml has no block for ${cc}`);
  return all[cc];
}

const POOL_UNIT = 'Мт CO₂eq/год';
/** The country data with the W6d marginal-fuel layer: coal countries get their 1.A.1 power / heat split into the
 *  two coal pool rows (rule e); gas countries get the gas pool rows (rule c, library rows without a KZ twin). */
export function loadCountryData(root: string, cc: string): Map<string, DataRow> {
  const p = join(root, 'sources/country-data', `${cc}.yaml`);
  if (!existsSync(p)) throw new Error(`no sources/country-data/${cc}.yaml`);
  const rows = readYaml(p) as DataRow[];
  const map = new Map(rows.map((r) => [r.id, r]));
  const cfg = loadFuelCfg(root, cc);
  const gasEf = (readYaml(join(root, 'library/kz/resources.yaml')) as Record<string, { ef: number }>).gas.ef;
  const derived = (id: string, extra: DataRow['extra'], value: number, unit: string, src: string, conf: SectorFuel['confidence'], kzValue: number | null, kzUnit: string | null): DataRow => ({
    id, kz_value: kzValue, kz_unit: kzUnit, status: 'country', value, unit, year: null, source: src, url: 'sources/country-data/marginal-fuel.yaml',
    confidence: conf, method: 'estimate from the inventory split (W6d)', note: null, ...(extra ? { extra } : {}),
  });
  for (const [sector, row] of [['power', 'ind_coal_fleet_emissions'], ['heat', 'ind_coal_heat_emissions']] as const) {
    const f = cfg[sector];
    if (f.fuel !== 'coal' || f.pool_mt == null) continue;
    const old = map.get(row)!;
    map.set(row, { ...derived(row, undefined, f.pool_mt, POOL_UNIT, `${f.source} (W6d split; before: ${old.value ?? 'unknown'} ${old.source ?? ''})`.trim(), f.confidence, old.kz_value, old.kz_unit), url: old.url });
  }
  if (cfg.power.fuel === 'gas' && cfg.power.pool_mt != null) {
    map.set('ind_gas_power_emissions', derived('ind_gas_power_emissions', { key: 'max_emissions', owner_kind: 'subsector', owner_ref: '1.A.1.gas_power' },
      cfg.power.pool_mt, POOL_UNIT, cfg.power.source, cfg.power.confidence, null, null));
    map.set('ind_gas_generation', derived('ind_gas_generation', { key: 'max_generation', owner_kind: 'subsector', owner_ref: '1.A.1.gas_power' },
      sig(cfg.power.pool_mt * 1000 / gasEf), 'ГВт·ч/год', `gas power pool ${cfg.power.pool_mt} Mt / gas EF ${gasEf} tCO2/MWh; ${cfg.power.source}`, cfg.power.confidence, null, null));
  }
  if (cfg.heat.fuel === 'gas' && cfg.heat.pool_mt != null) {
    map.set('ind_gas_heat_emissions', derived('ind_gas_heat_emissions', { key: 'max_emissions', owner_kind: 'subsector', owner_ref: '1.A.1.gas_heat' },
      cfg.heat.pool_mt, POOL_UNIT, cfg.heat.source, cfg.heat.confidence, null, null));
    map.set('ind_gas_heat_supply', derived('ind_gas_heat_supply', { key: 'max_heat', owner_kind: 'subsector', owner_ref: '1.A.1.gas_heat' },
      sig(cfg.heat.pool_mt * 1000 / cfg.heat.boiler_ef!), 'тыс. Гкал/год', `gas heat pool ${cfg.heat.pool_mt} Mt / boiler EF ${cfg.heat.boiler_ef} tCO2/Gcal; ${cfg.heat.source}`, cfg.heat.confidence, null, null));
  }
  return map;
}

/** W6d review lock: the `review` block of an existing measure file, or null. A measure that has one is never
 *  rewritten or removed by the generator. */
export function reviewOf(path: string): { status: string; note: string; date: string; by: string } | null {
  if (!existsSync(path)) return null;
  const doc = readYaml(path) as { review?: { status: string; note: string; date: string; by: string } } | null;
  return doc?.review ?? null;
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
  row?: DataRow; // a pool without a KZ twin row (the gas pools): its data row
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
  // W6d: pools that have no KZ twin (gas power / gas heat of a gas country) are extra indicators + a subsector.
  for (const d of data.values()) {
    if (!d.extra) continue;
    indicators.push({
      id: d.id, key: d.extra.key, owner_kind: d.extra.owner_kind, owner_ref: d.extra.owner_ref, value: d.value as number, unit: d.unit as string,
      provenance: dataProv(d, cc),
    });
    if (d.id === 'ind_gas_heat_emissions') {
      const subs = (out.subsectors as Record<string, Array<Obj>>)['1.A.1'];
      subs.push({ id: '1.A.1.gas_heat', label: { ru: 'Централизованное теплоснабжение на газе (ТЭЦ и котельные)', en: 'Gas-based district heat (CHP + heat-only boilers)' } });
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

/** What a measure that saves fuel in power / heat does with the country's marginal fuel (rule a, b, c).
 *  kind      the sector of the measure's own volume (power: MWh at the fuel's EF; heat: Gcal at the boiler EF);
 *  fuelVol   volumes are scaled on the displaced-emissions basis (÷ the fuel EF); false = by the pool ratio only;
 *  savings   materials whose cost is the displaced fuel (resource_ref → the sector whose fuel it is);
 *  gasUse    materials that are gas bought by the measure (follow the country gas price);
 *  abateRef  `res:coal#ef` in the formulas is the displaced fuel's EF;
 *  efInput   the input that is the heat boiler EF (replaced by the country's);
 *  pool      the gas pool sector used when the country's fuel for that sector is gas;
 *  limitGas  the limit indicator of that gas pool. */
export interface FuelRule {
  kind: 'power' | 'heat'; fuelVol: boolean; savings: Record<string, 'power' | 'heat'>; gasUse?: string[];
  abateRef?: boolean; efInput?: string; pool?: 'power' | 'heat'; limitGas?: string; gridAbate?: boolean;
}
export const FUEL_RULES: Record<string, FuelRule> = {
  'kz-3': { kind: 'power', fuelVol: false, savings: { res_kz3_1: 'power' }, pool: 'power', gridAbate: true },
  'kz-4': { kind: 'power', fuelVol: true, savings: { res_kz4_3: 'heat' }, gasUse: ['res_kz4_2'], abateRef: true, pool: 'power', limitGas: 'ind_gas_generation' },
  'kz-5': { kind: 'power', fuelVol: false, savings: { res_kz5_2: 'power' }, abateRef: true, pool: 'power' },
  'kz-6': { kind: 'heat', fuelVol: true, savings: { res_kz6_3: 'heat' }, efInput: 'ef_boiler', pool: 'heat', limitGas: 'ind_gas_heat_supply' },
  'kz-7': { kind: 'heat', fuelVol: true, savings: { res_kz7_2: 'heat' }, efInput: 'ef_boiler', pool: 'heat', limitGas: 'ind_gas_heat_supply' },
  'kz-8': { kind: 'power', fuelVol: true, savings: { res_kz8_3: 'heat' }, gasUse: ['res_kz8_2'], abateRef: true, pool: 'power', limitGas: 'ind_gas_generation' },
  'kz-9': { kind: 'power', fuelVol: false, savings: { res_kz9_1: 'power' }, gridAbate: true },
  'kz-11': { kind: 'heat', fuelVol: true, savings: { res_kz11_2: 'heat' }, efInput: 'ef_boiler' },
  'kz-12': { kind: 'heat', fuelVol: false, savings: { res_kz12_2: 'heat' }, gasUse: ['res_kz12_1'] },
  'kz-13': { kind: 'heat', fuelVol: true, savings: { res_kz13_2: 'heat' }, efInput: 'ef_boiler' },
};
/** Inputs in emission units follow the pool ratio, not the energy-volume factor. */
const EMISSION_UNITS = new Set(['kt CO₂eq/yr', 'Мт CO₂eq/год']);

const rowValue = (data: Map<string, DataRow>, id: string, kzV: number): number => {
  const d = data.get(id);
  return d?.status === 'country' ? (d.value as number) : d?.status === 'absent' ? NaN : kzV;
};
export interface FuelParams {
  /** per sector: resource ref, EF per MWh_e (power) / Gcal of heat (heat), $ per tCO2 of the fuel, and the same for KZ coal */
  power: { res: 'coal' | 'gas'; ef: number; rho: number; text: string };
  heat: { res: 'coal' | 'gas'; ef: number; rho: number; text: string };
  kz: { rho: number; powerEf: number; boilerEf: number; gasPrice: number };
  gasPrice: number;
}
/** Marginal-fuel parameters of a country: cost of the displaced fuel per tCO2 (price / tCO2 per price unit) from the
 *  country's price, LHV and EF rows; KZ coal is the base the KZ literals were built on (carbon content × 44/12). */
export function fuelParams(kz: KzTree, data: Map<string, DataRow>, cfg: FuelCfg): FuelParams {
  const k = (id: string) => kz.indicators.find((i) => i.id === id)!.value;
  const kzRes = (kz.sections.resources as Record<string, { ef: number }>);
  const kzRho = k('ind_coal_price') / (k('ind_coal_carbon') * 44 / 12);
  const kzBoiler = kz.measures.find((x) => x.id === 'kz-6')!.inputs!.ef_boiler.value;
  const coalLhv = rowValue(data, 'ind_coal_lhv', k('ind_coal_lhv'));
  const coalRho = rowValue(data, 'ind_coal_price', k('ind_coal_price')) / (k('ind_coal_carbon') * 44 / 12 * coalLhv / k('ind_coal_lhv'));
  const gasPrice = rowValue(data, 'ind_gas_price', k('ind_gas_price'));
  const gasRho = gasPrice / (rowValue(data, 'ind_gas_comb', k('ind_gas_comb')) * rowValue(data, 'ind_gas_lhv', k('ind_gas_lhv')) / 1000);
  const sector = (f: SectorFuel, heat: boolean) => {
    const coal = f.fuel === 'coal';
    return {
      res: f.fuel, rho: coal ? coalRho : gasRho,
      ef: heat ? (f.boiler_ef ?? kzBoiler) : rowValue(data, coal ? 'ind_coal_ef' : 'ind_gas_ef', kzRes[f.fuel].ef),
      text: coal ? `coal ${rowValue(data, 'ind_coal_price', k('ind_coal_price'))} $/t, LHV ${coalLhv} GJ/t` : `gas ${gasPrice} $/thousand m³`,
    };
  };
  return { power: sector(cfg.power, false), heat: sector(cfg.heat, true), kz: { rho: kzRho, powerEf: kzRes.coal.ef, boilerEf: kzBoiler, gasPrice: k('ind_gas_price') }, gasPrice };
}

/** The gas pool (power or heat) of a country that burns gas there, or null when the country data have none. */
function gasPoolOf(kz: KzTree, data: Map<string, DataRow>, cc: string, sector: 'power' | 'heat'): Pool | null {
  const id = sector === 'power' ? 'ind_gas_power_emissions' : 'ind_gas_heat_emissions';
  const row = data.get(id);
  if (!row) return null;
  const kzInd = kz.indicators.find((i) => i.id === (sector === 'power' ? 'ind_coal_fleet_emissions' : 'ind_coal_heat_emissions'))!;
  const v = row.value as number;
  return { sub: sector === 'power' ? '1.A.1.gas_power' : '1.A.1.gas_heat', ind: id, kz: kzInd.value, cc: v, ratio: v / kzInd.value, status: 'country', row,
    note: `${id}: ${cc} ${v} / kz ${kzInd.id} ${kzInd.value} ${kzInd.unit}` };
}

export interface CloneCtx { gridEf: { kz: number; cc: number }; fuel: FuelCfg }

/** Plan (and build) the clone of one KZ measure for <cc>. */
export function planClone(kz: KzTree, data: Map<string, DataRow>, cc: string, m: Measure, ctx: CloneCtx): ClonePlan {
  const { gridEf, fuel: cfg } = ctx;
  const id = m.id.replace(/^kz-/, `${cc}-`);
  const base = { kzId: m.id, id, cc };
  if (NOT_CLONED[m.id]) return { ...base, status: 'n/a', reasons: [NOT_CLONED[m.id]] };
  const only = ONLY_FOR[m.id];
  if (only && !only.countries.includes(cc)) return { ...base, status: 'n/a', reasons: [only.reason] };
  const rule = FUEL_RULES[m.id];
  const fp = fuelParams(kz, data, cfg);
  const sub = poolSub(m);
  const research: string[] = [];
  const scaled: string[] = [];

  // Rule c: a gas country's power / heat measures sit on its gas pool.
  let pool: Pool;
  const gasSector = rule?.pool && cfg[rule.pool].fuel === 'gas' ? rule.pool : null;
  if (gasSector) {
    const gp = gasPoolOf(kz, data, cc, gasSector);
    if (!gp) return { ...base, status: 'n/a', reasons: [`no ${gasSector} pool of ${cc} in the data (${cfg[gasSector].source})`] };
    pool = gp;
  } else pool = poolOf(kz, data, cc, sub);
  if (pool.status === 'absent' || !(pool.cc > 0)) return { ...base, status: 'n/a', pool, reasons: [`pool ${pool.ind || sub} is ${pool.status === 'absent' ? 'absent' : pool.cc} in ${cc}`] };

  const doc = mapStrings(clone(m), (s) => s.replace(/^kgn:kz#/, `kgn:${cc}#`)) as Measure & Obj;
  if (gasSector) {
    (doc.potential as { pool_ref: string }).pool_ref = `sub:${pool.sub}#max_emissions`;
    const lim = (doc.potential as { limit?: { indicator_ref: string } }).limit;
    if (lim && rule.limitGas) lim.indicator_ref = rule.limitGas;
  }
  // Rule a/b: `res:coal#ef` in the formulas is the EF of the fuel the measure displaces.
  if (rule?.abateRef && fp.power.res !== 'coal') {
    for (const k of ['abatement', 'computed'] as const) if (doc[k]) doc[k] = mapStrings(doc[k], (x) => x.replace(/^res:coal#ef$/, `res:${fp.power.res}#ef`)) as never;
    scaled.push(`res:coal#ef → res:${fp.power.res}#ef`);
  }
  const deps = dependsOn(doc as Measure, kz);
  const absent = deps.filter((i) => data.get(i)?.status === 'absent');
  if (absent.length) return { ...base, status: 'n/a', pool, reasons: [`depends on ${absent.join(', ')}, absent in ${cc}`] };

  const r = pool.ratio;
  const poolLine = `pool ratio ${sig(r)} (${pool.note})`;
  if (pool.status === 'proxy') research.push(`pool proxied: ${pool.note}`);
  const lim = (doc.potential as { limit?: { indicator_ref: string } } | undefined)?.limit?.indicator_ref;
  if (lim && data.get(lim)?.status === 'unknown') research.push(`limit ${lim} unknown in ${cc} (scaled by the pool ratio)`);
  if (RESEARCH[m.id]) research.push(RESEARCH[m.id]);

  // Volume factor of the measure's extensive amounts. Plain: the pool ratio. Rule a: the pool ratio on the displaced-
  // emissions basis (÷ fuel EF / boiler EF, so abatement stays pool × KZ share). Rule b: the nuclear unit is a project.
  const sector = rule ? fp[rule.kind] : null;
  const kzEf = rule ? (rule.kind === 'power' ? fp.kz.powerEf : fp.kz.boilerEf) : 1;
  const nuclear = m.id === 'kz-5' ? cfg.nuclear : undefined;
  const kzCap = m.id === 'kz-5' ? m.inputs!.cap_mw.value : 0;
  const vol = nuclear ? nuclear.cap_mw / kzCap : rule?.fuelVol ? r * kzEf / sector!.ef : r;
  const volLine = nuclear ? `unit ${nuclear.cap_mw} MW / KZ ${kzCap} MW` : rule?.fuelVol ? `${poolLine} × KZ EF ${kzEf} / ${cc} ${sector!.res} EF ${sig(sector!.ef)} (displaced-emissions basis)` : poolLine;
  /** displaced-fuel emissions ratio of the measure: the savings literals follow it and the fuel's cost per tCO2 */
  const emis = vol * (sector ? sector.ef / kzEf : 1);

  const inputs = (doc.inputs ?? {}) as Record<string, { value: number; unit?: string; provenance: Prov }>;
  const newProv: Record<string, Prov> = {};
  for (const [k, inp] of Object.entries(inputs)) {
    const p = inp.provenance ?? ({ source_type: 'placeholder', confidence: 'low' } as Prov);
    const unit = inp.unit ?? '';
    const libInd = INPUT_INDICATOR[m.id]?.[k];
    const d = libInd ? data.get(libInd) : undefined;
    if (k === 'base_emissions') {
      const row = pool.row ?? data.get(pool.ind)!;
      inp.value = pool.cc;
      inp.provenance = pool.status === 'country' ? dataProv(row, cc, `sector baseline ${pool.ind}`)
        : { source_type: 'expert_estimate', citation: `sector baseline: ${pool.note}`, confidence: 'low', geo_applicability: 'other_country' };
    } else if (libInd && d?.status === 'country') {
      inp.value = d.value as number;
      inp.provenance = dataProv(d, cc, `library ${libInd}`);
    } else if (nuclear && k === 'cap_mw') {
      inp.value = nuclear.cap_mw;
      inp.provenance = { source_type: 'expert_estimate', citation: `unit size ${nuclear.cap_mw} MW: ${nuclear.source}; KZ ${kzCap} MW`, confidence: nuclear.confidence, geo_applicability: 'other_country',
        kz_reliability: `${cc} nuclear project size, not the KZ programme scaled by the coal pool` };
      scaled.push(`inputs.${k}`);
    } else if (rule?.efInput === k && sector!.ef !== inp.value) {
      // Rule a: the heat boiler EF of the displaced fuel.
      inp.value = sector!.ef;
      inp.provenance = { source_type: 'expert_estimate', citation: `${sector!.res} boiler EF ${sig(sector!.ef)} tCO2/Gcal (KZ coal boiler ${m.inputs![k].value}); ${cfg.heat.source}`,
        confidence: cfg.heat.confidence, geo_applicability: 'other_country', kz_reliability: `marginal heat fuel of ${cc} is ${sector!.res}` };
      scaled.push(`inputs.${k}`);
    } else if (p.geo_applicability === 'global' && !EXTENSIVE.has(unit)) {
      // unchanged: a global intensive value (rule d: a global-marked amount is still an amount and is scaled)
    } else if (EXTENSIVE.has(unit)) {
      const ef = GRID_EF_SCALED[m.id]?.includes(k);
      const emissionUnit = EMISSION_UNITS.has(unit);
      const f = (emissionUnit ? r : vol) * (ef ? gridEf.cc / gridEf.kz : 1);
      inp.value = sig(inp.value * f);
      inp.provenance = {
        source_type: 'expert_estimate',
        citation: join2(`KZ ${m.inputs![k].value} ${unit} × ${emissionUnit ? poolLine : volLine}`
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
      const res = typeof it.resource_ref === 'string' ? it.resource_ref : '';
      for (const f of LITERAL_FIELDS) {
        if (typeof it[f] !== 'number' || it[f] === 0) continue;
        const path = `${list}[${i}].${f}`;
        const kzv = it[f] as number;
        const savesIn = rule?.savings[res];
        if (savesIn) {
          // Rule a: the fuel saved is the country's marginal fuel — displaced emissions × its cost per tCO2.
          const fs = fp[savesIn];
          it[f] = sig(kzv * emis * fs.rho / fp.kz.rho);
          newProv[path] = {
            source_type: 'expert_estimate',
            citation: `KZ ${kzv} (coal saved) × displaced-emissions ratio ${sig(emis)} × fuel cost ratio ${sig(fs.rho / fp.kz.rho)} (${cc} ${savesIn} fuel: ${fs.text}, ${sig(fs.rho)} $/tCO2; KZ coal ${sig(fp.kz.rho)} $/tCO2); ${volLine}`,
            confidence: 'low', geo_applicability: 'other_country',
            kz_reliability: `KZ fuel saving repriced to the marginal ${savesIn} fuel of ${cc}; not verified for ${cc}`,
          };
        } else if (rule?.gasUse?.includes(res)) {
          it[f] = sig(kzv * vol * fp.gasPrice / fp.kz.gasPrice);
          newProv[path] = {
            source_type: 'expert_estimate',
            citation: `KZ ${kzv} (gas bought) × volume ${sig(vol)} × gas price ratio ${sig(fp.gasPrice / fp.kz.gasPrice)} (${cc} ${fp.gasPrice} / KZ ${fp.kz.gasPrice} $/thousand m³); ${volLine}`,
            confidence: 'low', geo_applicability: 'other_country',
            kz_reliability: `KZ gas cost repriced to ${cc}; not verified for ${cc}`,
          };
        } else {
          it[f] = sig(kzv * vol);
          newProv[path] = {
            source_type: 'expert_estimate',
            citation: `KZ ${kzv} × ${volLine}; KZ prices and costs`,
            confidence: 'low', geo_applicability: 'other_country',
            kz_reliability: `KZ amount scaled to ${cc}; not verified for ${cc}`,
          };
        }
        scaled.push(path);
      }
    });
  }
  // Reasons the substitution is not mechanical (status research).
  if (rule?.gridAbate && sector) {
    const g = gridEf.cc, e = sector.ef;
    if (Math.abs(g - e) / e > 0.5) research.push(`abatement at ${cc} grid EF ${g} but displaced ${sector.res} EF ${sig(e)} tCO2/MWh (hydro-dominated system): what the measure displaces is not mechanical`);
  }
  if ((m.id === 'kz-4' || m.id === 'kz-8') && fp.power.res === 'gas') {
    research.push('displaced plant is gas CHP: CHP OPEX and retired-CHP maintenance are KZ coal-CHP values; abatement is the efficiency difference only');
  }
  if (m.id === 'kz-12' && fp.heat.res === 'gas') research.push(`residential heat of ${cc} is already gas: gasification abates only the non-gas share (unknown)`);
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
  const ctx: CloneCtx = { gridEf: { kz: gridEfOf(root, 'kz'), cc: gridEfOf(root, cc) }, fuel: loadFuelCfg(root, cc) };
  return { library: cloneLibrary(kz, data, cc), plans: kz.measures.map((m) => planClone(kz, data, cc, m, ctx)) };
}
