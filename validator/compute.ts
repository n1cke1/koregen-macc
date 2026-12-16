// SPDX-License-Identifier: MIT
// Copied from macc-online src/lib/measure/compute.ts @ 260c396821ca by scripts/export-from-macc-online.ts — edit there, not here.
// §0/§5 — turn a `Measure` into a plottable result.
//
// One economic core (§0) for every maturity stage; abatement is derived per stage
// (§5): `raw` = baseline × share, `computed` = an inline AST / formula template
// evaluated through HyperFormula (§3). The output mirrors `MaccPoint` field names
// (`data/schema.ts`) so the chart/drilldown can render a measure as one more bar.
import type { CostItem, Localized, LocalInput, PhysicalItem, SectorCode } from './data-schema';
import { economicCore, evalAst, type RefResolver } from './eval';
import { bindTemplate, getTemplate } from './templates';
import { economicsRollup } from './guardrails';
import type { IndicatorOwnerKind, Library, Measure, NumberOrRef, PlatformRow, PlatformSource, Provenance } from './schema';

/** §C — turn a `NumberOrRef` into a number, resolving `{ref}` through `resolve`. */
export const isRef = (v: NumberOrRef | undefined): v is { ref: string } =>
  typeof v === 'object' && v !== null && typeof (v as { ref?: unknown }).ref === 'string';

export function unboxNumber(v: NumberOrRef | undefined, resolve: RefResolver): number | undefined {
  if (v == null) return undefined;
  if (typeof v === 'number') return v;
  if (isRef(v)) return resolve(v.ref);
  return undefined;
}

/** Plottable result of a measure — `MaccPoint`-compatible plus authoring extras. */
export interface ComputedMeasure {
  id: string;
  sector: SectorCode;
  name: Localized;
  maturity: Measure['maturity_stage'];
  capex: number; // mUSD
  opex: number; // mUSD/yr, signed
  durationYrs: number;
  abatementKt: number; // kt CO2eq/yr
  npv: number; // mUSD
  discCo2Kt: number;
  mac: number; // USD/tCO2
  /** §7 X-axis — the per-unit abatement factor the measure asserts (the `factor_ref`
   *  input), compared to a reference corridor. Present only when `abatement.factor_ref` is set. */
  impliedFactor?: number;
  /** Drill-down breakdown — `MaccPoint`-compatible. Derived from the §2 composition
   *  (created/retired technologies, materials, inputs) via `buildBreakdown`; the capex/opex
   *  item sums equal `capex`/`opex` by construction (same `pick()` logic as economicsRollup). */
  capexItems?: CostItem[];
  opexItems?: CostItem[];
  physicalItems?: PhysicalItem[];
  localInputs?: LocalInput[];
}

/**
 * Resolve a `{ref}` key. Phase-B syntax:
 *   • `res:<id>`            — resource EF (shortcut for `res:<id>#ef`, honors year-series EFs)
 *   • `res:<id>#<key>`      — resource indicator (price, lhv, comb_factor, …)
 *   • `obj:<id>#<key>`      — object/technology indicator (capex_ud, eff, maintenance_capex_ud, …)
 *   • `prd:<id>#<key>`      — product indicator (carbon_footprint, …)
 *   • `sub:<id>#<key>`      — subsector indicator (max_emissions, max_capacity, …)
 *   • `glb:<key>`           — `library.globals[<key>]` (year, …; the discount rate is `kgn:<cc>#discount_rate`, W4b)
 *   • `kgn:<cc>#<key>`      — Koregen platform number `library.platform` (row `<key>`); `<cc>` must
 *                             be the library's country, i.e. the measure's country
 *   • `in:<key>`            — measure input value (explicit form of the bare key below)
 *   • bare `<key>`          — either `measure.computed[<key>]` (recurses) or `measure.inputs[<key>]`
 *
 * Indicator lookup hits `library.indicators` (the §1 hub). Unknown prefix falls
 * through to the bare-key path so legacy refs keep working.
 */
const INDICATOR_PREFIX: Record<string, IndicatorOwnerKind> = {
  res: 'resource', obj: 'object', prd: 'product', sub: 'subsector',
};

/**
 * `kgn:<cc>#<key>` → the row of `library.platform` (synced from Koregen `main` into
 * koregen-macc `library/<cc>/platform.yaml`). A measure is evaluated against the library of its
 * country, so `<cc>` must equal `library.platform.country`; anything else is an error, never a
 * silent fallback. `rest` is the part after `kgn:`.
 */
export function platformRow(ref: string, rest: string, library: Library): PlatformRow {
  const m = rest.match(/^([a-z]{2})#(.+)$/);
  if (!m) throw new Error(`unresolved ref '${ref}': platform refs have the form 'kgn:<cc>#<key>' (e.g. 'kgn:kz#grid_ef_avg')`);
  const [, cc, key] = m;
  const p = library.platform;
  if (!p) throw new Error(`unresolved ref '${ref}': the library has no platform section (library/<cc>/platform.yaml)`);
  if (cc !== p.country) throw new Error(`unresolved ref '${ref}': country '${cc}' is not the measure's country '${p.country}' — a measure may cite only its own country's platform numbers`);
  const row = p.rows.find((r) => r.key === key);
  if (!row) throw new Error(`unresolved ref '${ref}': no platform number '${key}' for '${cc}' (known: ${p.rows.map((r) => r.key).join(', ') || 'none'})`);
  if (typeof row.value !== 'number') throw new Error(`unresolved ref '${ref}': platform number '${key}' is not a number`);
  return row;
}

/** Key of the discount rate among the Koregen platform numbers (W4b). */
export const DISCOUNT_RATE_KEY = 'discount_rate';

/**
 * The discount rate the engine uses for NPV and discounted CO₂ (W4b — one home). The Koregen
 * platform number `discount_rate` (`library.platform`, the same row a measure cites as
 * `kgn:<cc>#discount_rate`) wins. `library.globals.discountRate` is read ONLY when the library
 * has no such row (the bundled file seed has no platform section); both present and different
 * is an error — two homes for one number is exactly what W4b removed.
 */
export function discountRateOf(library: Library): number {
  const row = library.platform?.rows.find((r) => r.key === DISCOUNT_RATE_KEY);
  const legacy = library.globals?.discountRate;
  if (row) {
    if (typeof row.value !== 'number' || !Number.isFinite(row.value)) throw new Error(`platform number '${DISCOUNT_RATE_KEY}' is not a finite number`);
    if (typeof legacy === 'number' && legacy !== row.value) {
      throw new Error(`discount rate has two homes: platform '${DISCOUNT_RATE_KEY}' = ${row.value} and globals.discountRate = ${legacy} — drop the globals key`);
    }
    return row.value;
  }
  if (typeof legacy === 'number') return legacy;
  throw new Error(`no discount rate: the library has neither a platform number '${DISCOUNT_RATE_KEY}' nor globals.discountRate`);
}

/** A shallow copy of the library with the discount rate set to `rate` wherever
 *  `discountRateOf()` reads it (the platform row if present, else the legacy global) — the
 *  WACC lever. `kgn:<cc>#discount_rate` refs resolve through the same row, so they move too. */
export function withDiscountRate(library: Library, rate: number): Library {
  const p = library.platform;
  if (p?.rows.some((r) => r.key === DISCOUNT_RATE_KEY)) {
    return { ...library, platform: { ...p, rows: p.rows.map((r) => (r.key === DISCOUNT_RATE_KEY ? { ...r, value: rate } : r)) } };
  }
  return { ...library, globals: { ...library.globals, discountRate: rate } };
}

export function makeResolver(measure: Measure, library: Library): RefResolver {
  const resolve: RefResolver = (key: string): number => {
    const m = key.match(/^([a-z]+):(.+)$/);
    if (m) {
      const [, prefix, rest] = m;
      if (prefix === 'glb') {
        const v = (library.globals as unknown as Record<string, unknown>)[rest];
        if (typeof v !== 'number') throw new Error(`unresolved ref '${key}': library.globals.${rest} is not a number`);
        return v;
      }
      if (prefix === 'kgn') return platformRow(key, rest, library).value;
      if (prefix === 'in') {
        const inp = measure.inputs?.[rest];
        if (!inp) throw new Error(`unresolved ref '${key}': measure '${measure.id}' has no input '${rest}'`);
        return inp.value;
      }
      const owner_kind = INDICATOR_PREFIX[prefix];
      if (owner_kind) {
        const hashAt = rest.indexOf('#');
        const id = hashAt >= 0 ? rest.slice(0, hashAt) : rest;
        const indKey = hashAt >= 0 ? rest.slice(hashAt + 1) : undefined;
        // res:<id> ≡ res:<id>#ef — keeps the year-series fast path the engine relied on.
        if (prefix === 'res' && (indKey === undefined || indKey === 'ef')) {
          const r = library.resources[id];
          if (!r) throw new Error(`unresolved ref '${key}': resource '${id}' not in library (registry not hydrated?)`);
          const ef = typeof r.ef === 'number' ? r.ef : r.ef[library.globals.year ?? ''];
          if (typeof ef !== 'number') throw new Error(`unresolved ref '${key}': resource '${id}' has no scalar EF for the active year`);
          return ef;
        }
        if (indKey === undefined) {
          throw new Error(`unresolved ref '${key}': '${prefix}:' refs require '#<indicator-key>' (e.g. '${prefix}:${id}#capex_ud')`);
        }
        const ind = library.indicators.find(
          (i) => i.owner_kind === owner_kind && i.owner_ref === id && i.key === indKey,
        );
        if (!ind) throw new Error(`unresolved ref '${key}': indicator (owner_kind=${owner_kind}, owner_ref='${id}', key='${indKey}') absent from library.indicators`);
        return ind.value;
      }
      // Unknown prefix — fall through.
    }
    const c = measure.computed?.[key];
    if (c) return evalAst(c.formula, resolve);
    const inp = measure.inputs?.[key];
    if (!inp) throw new Error(`unresolved ref '${key}': not a known prefix and measure '${measure.id}' has no input/computed '${key}'`);
    return inp.value;
  };
  return resolve;
}

/** R4 — what `resolve_ref` returns: the value plus its full audit chain in one call. */
export interface RefDetail {
  ref: string;
  value: number;
  unit?: string;
  owner_kind?: IndicatorOwnerKind;
  owner_ref?: string;
  key?: string;
  provenance?: Provenance;
  /** `kgn:` only — the platform number's label, date and pinned source (repo, commit, path, sha256). */
  label?: PlatformRow['label'];
  status_date?: string;
  year?: number;
  source?: PlatformSource;
  /** The plausibility corridor (reference_ref → Reference), null when the indicator has none. */
  corridor?: { range: [number, number]; unit: string; source?: Provenance } | null;
}

/**
 * R4 — resolve a LIBRARY ref to its value + owner + key + provenance + corridor (the audit
 * chain R3 makes first-class on every indicator). Library-scoped: `sub:`/`obj:`/`prd:`/`res:`/
 * `glb:`/`kgn:` only; measure-scoped `in:`/bare keys belong to compute_measure.
 */
export function resolveRefDetail(ref: string, library: Library): RefDetail {
  const m = ref.match(/^([a-z]+):(.+)$/);
  if (!m) throw new Error(`resolve_ref: '${ref}' is not a prefixed library ref (sub:/obj:/prd:/res:/glb:/kgn:)`);
  const [, prefix, rest] = m;
  if (prefix === 'glb') {
    const v = (library.globals as unknown as Record<string, unknown>)[rest];
    if (typeof v !== 'number') throw new Error(`resolve_ref '${ref}': library.globals.${rest} is not a number`);
    return { ref, value: v, key: rest };
  }
  if (prefix === 'kgn') {
    let row: PlatformRow;
    try { row = platformRow(ref, rest, library); } catch (e) {
      throw new Error(String(e instanceof Error ? e.message : e).replace(/^unresolved ref/, 'resolve_ref'));
    }
    return {
      ref, value: row.value, unit: row.unit, key: row.key, label: row.label,
      ...(row.status_date ? { status_date: row.status_date } : {}),
      ...(row.year != null ? { year: row.year } : {}),
      source: row.source,
    };
  }
  if (prefix === 'in') throw new Error(`resolve_ref '${ref}': 'in:' is measure-scoped — use compute_measure`);
  const owner_kind = INDICATOR_PREFIX[prefix];
  if (!owner_kind) throw new Error(`resolve_ref '${ref}': unknown prefix '${prefix}:'`);
  const hashAt = rest.indexOf('#');
  const id = hashAt >= 0 ? rest.slice(0, hashAt) : rest;
  const indKey = hashAt >= 0 ? rest.slice(hashAt + 1) : undefined;
  if (prefix === 'res' && (indKey === undefined || indKey === 'ef')) {
    const r = library.resources[id];
    if (!r) throw new Error(`resolve_ref '${ref}': resource '${id}' not in library`);
    const ef = typeof r.ef === 'number' ? r.ef : r.ef[library.globals.year ?? ''];
    if (typeof ef !== 'number') throw new Error(`resolve_ref '${ref}': resource '${id}' has no scalar EF for the active year`);
    return { ref, value: ef, owner_kind: 'resource', owner_ref: id, key: 'ef', unit: r.unit };
  }
  if (indKey === undefined) throw new Error(`resolve_ref '${ref}': '${prefix}:' refs need '#<key>' (e.g. '${prefix}:${id}#capex_ud')`);
  const ind = library.indicators.find((i) => i.owner_kind === owner_kind && i.owner_ref === id && i.key === indKey);
  if (!ind) throw new Error(`resolve_ref '${ref}': indicator (${owner_kind} '${id}' #${indKey}) absent from library.indicators`);
  const corridor = ind.reference_ref ? library.references[ind.reference_ref] : undefined;
  return {
    ref, value: ind.value, unit: ind.unit, owner_kind, owner_ref: id, key: indKey, provenance: ind.provenance,
    corridor: corridor ? { range: corridor.range, unit: corridor.unit, source: corridor.source } : null,
  };
}

/**
 * R3 — the pool/sector ceiling (kt CO₂eq/yr) the measure competes against: the subsector
 * emissions baseline named by `potential.pool_ref` (`sub:<subsector>#max_emissions`). The
 * `Pool` entity is gone; the ceiling AND the sub-category baseline are now this one indicator
 * (so the §7 pool ceiling and the sector backstop can't drift). Indicators are stored in
 * Мт CO₂eq → ×1000 to the kt the engine works in.
 */
export function poolCeilingKt(poolRef: string | undefined, library: Library): number | undefined {
  if (!poolRef) return undefined;
  const m = poolRef.match(/^sub:(.+)#(.+)$/);
  if (!m) return undefined;
  const ind = library.indicators.find((i) => i.owner_kind === 'subsector' && i.owner_ref === m[1] && i.key === m[2]);
  return ind ? ind.value * 1000 : undefined;
}

function computeAbatement(
  measure: Measure,
  library: Library,
  resolve: RefResolver,
): { abatementKt: number; impliedFactor?: number } {
  const a = measure.abatement;
  // Guard a malformed by-document doc: no abatement block at all → clear error, never a
  // `Cannot read 'formula' of undefined` TypeError (the tools surface this as advisory).
  if (!a) throw new Error(`Measure '${measure.id}': no 'abatement' block (provide abatement.formula, .computed or .raw)`);
  // §7 X-axis — the per-unit factor the measure asserts (abatement ÷ activity), surfaced
  // for the corridor check + UI. It is the value of the input named by `abatement.factor_ref`.
  const impliedFactor = a.factor_ref ? measure.inputs?.[a.factor_ref]?.value : undefined;
  // §3/§10 — an inline abatement AST wins over the maturity-stage block. It ports the
  // Excel «Расчёты» formula directly (physics or activity×factor), evaluated by eval.ts.
  if (a.formula) {
    return { abatementKt: evalAst(a.formula, resolve), impliedFactor };
  }
  switch (measure.maturity_stage) {
    case 'computed': {
      if (!a.computed) throw new Error(`Measure '${measure.id}': maturity=computed but no computed block`);
      const tmpl = getTemplate(a.computed.formula_ref);
      if (!tmpl) throw new Error(`Unknown formula template '${a.computed.formula_ref}'`);
      const ast = bindTemplate(tmpl, a.computed.bindings, resolve);
      return { abatementKt: evalAst(ast, resolve), impliedFactor };
    }
    // Total by construction: an unknown/absent maturity_stage with no inline formula
    // gets a descriptive error (never `undefined`), so the caller's destructure can't
    // crash — the tools surface this as an advisory message, not a hard failure.
    default:
      throw new Error(
        `Measure '${measure.id}': cannot derive abatement — provide an inline 'abatement.formula' or a valid stage block (maturity_stage='${String(measure.maturity_stage)}')`,
      );
  }
}

function resolveDuration(measure: Measure, library: Library): number {
  const tech = measure.technology_ref ? library.technologies[measure.technology_ref] : undefined;
  const dur = tech?.lifetimeYrs ?? measure.inputs?.lifetime?.value;
  if (dur == null) throw new Error(`Measure '${measure.id}': cannot resolve duration (technology.lifetimeYrs or inputs.lifetime)`);
  return dur;
}

/**
 * Per-statement drill-down breakdown, mirroring `economicsRollup`'s `pick()` logic so
 * the capex/opex item sums equal the scalar `capex`/`opex` by construction. Each line's
 * `cell` carries the §6 provenance pointer (technology/resource id or `in:<key>`) in place
 * of the Excel cell the old ETL used. Empty for un-composed (legacy) measures.
 */
function buildBreakdown(
  measure: Measure,
  library: Library,
  resolve: RefResolver,
): Pick<ComputedMeasure, 'capexItems' | 'opexItems' | 'physicalItems' | 'localInputs'> {
  const created = measure.created_technologies ?? [];
  const retired = measure.retired_technologies ?? [];
  const materials = measure.materials ?? [];

  const tech = (ref: string) => library.technologies[ref];
  const pick = (path: string, inline?: NumberOrRef): number | undefined => {
    const c = measure.computed?.[path];
    if (c) return evalAst(c.formula, resolve);
    return unboxNumber(inline, resolve);
  };
  const techName = (ref: string): Localized => library.technologies[ref]?.name ?? { ru: ref, en: ref };
  const resName = (ref: string): Localized => library.resources[ref]?.name ?? { ru: ref, en: ref };

  const capexItems: CostItem[] = [];
  const opexItems: CostItem[] = [];
  const physicalItems: PhysicalItem[] = [];

  created.forEach((o, i) => {
    const capacity = pick(`created_technologies[${i}].capacity`, o.capacity);
    const capex = pick(`created_technologies[${i}].capex_musd`, o.capex_musd)
      ?? (capacity ?? 0) * (tech(o.technology_ref)?.capex_ud ?? 0) * (unboxNumber(o.capex_ud_factor, resolve) ?? 1) / 1e6;
    if (capex) capexItems.push({ label: techName(o.technology_ref), value: capex, cell: o.technology_ref });
    const opex = pick(`created_technologies[${i}].opex_musd`, o.opex_musd);
    if (opex) opexItems.push({ label: techName(o.technology_ref), value: opex, cell: o.technology_ref });
    if (capacity != null) {
      physicalItems.push({ label: techName(o.technology_ref), value: capacity, unit: o.unit ?? tech(o.technology_ref)?.capex_ud_unit ?? '', cell: o.technology_ref });
    }
  });

  retired.forEach((r, i) => {
    const capacity = pick(`retired_technologies[${i}].capacity`, r.capacity);
    const maint = pick(`retired_technologies[${i}].maintenance_capex_musd`, r.maintenance_capex_musd)
      ?? (capacity ?? 0) * (tech(r.technology_ref)?.maintenance_capex_ud ?? 0) * (unboxNumber(r.capex_ud_factor, resolve) ?? 1) / 1e6;
    if (maint) capexItems.push({ label: techName(r.technology_ref), value: -maint, cell: r.technology_ref });
    const opex = pick(`retired_technologies[${i}].opex_musd`, r.opex_musd);
    if (opex) opexItems.push({ label: techName(r.technology_ref), value: -opex, cell: r.technology_ref });
    if (capacity != null) {
      physicalItems.push({ label: techName(r.technology_ref), value: capacity, unit: r.unit ?? '', cell: r.technology_ref });
    }
  });

  materials.forEach((m, i) => {
    const explicit = unboxNumber(m.cost_musd, resolve);
    const qty = pick(`materials[${i}].qty`, m.qty);
    const price = pick(`materials[${i}].price`, m.price);
    const cost = explicit ?? (qty ?? 0) * (price ?? 0) / 1e6;
    const signed = m.side === 'retired' ? -cost : cost;
    if (signed) opexItems.push({ label: resName(m.resource_ref), value: signed, cell: m.resource_ref });
    if (qty != null) {
      physicalItems.push({ label: resName(m.resource_ref), value: qty, unit: m.unit ?? library.resources[m.resource_ref]?.unit ?? '', cell: m.resource_ref });
    }
  });

  const localInputs: LocalInput[] = Object.entries(measure.inputs ?? {}).map(([key, inp]) => ({
    label: { ru: key, en: key },
    value: inp.value,
    unit: inp.unit ?? '',
    source: inp.provenance?.citation ?? '',
    // Measure-scoped so the in-memory override store (keyed by `cell`) never collides
    // when two measures share an input name (e.g. `lifetime`). measure-recalc parses
    // `in:<measureId>#<key>` back to that measure's input.
    cell: `in:${measure.id}#${key}`,
  }));

  return { capexItems, opexItems, physicalItems, localInputs };
}

/** Compute a measure's plottable outputs from its inputs + the library. */
export function compute(measure: Measure, library: Library): ComputedMeasure {
  const resolve = makeResolver(measure, library);
  const { abatementKt, impliedFactor } = computeAbatement(measure, library, resolve);
  const { capex, opex } = economicsRollup(measure, library);
  const durationYrs = resolveDuration(measure, library);
  const { npv, discCo2Kt, mac } = economicCore({
    capex,
    opex,
    abatementKt,
    durationYrs,
    discountRate: discountRateOf(library),
  });
  return {
    id: measure.id,
    sector: measure.sector_ref,
    name: measure.name,
    maturity: measure.maturity_stage,
    capex,
    opex,
    durationYrs,
    abatementKt,
    npv,
    discCo2Kt,
    mac,
    impliedFactor,
    ...buildBreakdown(measure, library, resolve),
  };
}
