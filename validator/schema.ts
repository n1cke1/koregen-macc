// SPDX-License-Identifier: MIT
// Copied from macc-online src/lib/measure/schema.ts @ cb71c7736b9d by scripts/copy-validator.ts — edit there, not here.
// The measure-authoring data contract — the *input* side of the model.
//
// `data/schema.ts` defines the *output* (`MaccPoint`, one rendered bar). This file
// defines the *input* «measure» object (§2 of `docs/macc-ui-concept.md`) plus the §1
// reference entities and the §6 provenance/binding wrappers. One JSON Schema
// (`measure.schema.json`) mirrors `Measure` and is the single source for the
// authoring form, the MCP contract and `validate()`. `compute(measure, library)`
// turns a measure into a `MaccPoint`-compatible output for plotting.
//
// This module is framework-free on purpose: it is imported unchanged by the
// browser UI, the Node stdio MCP server and the Deno Edge Function (see
// docs/measure-authoring-prototype.md, risk #2 «isomorphic calc core»).
import type { Localized, SectorCode } from './data-schema';
import type { Ast } from './ast';
import type { UnitInfo } from './dimensions';
import type { Bridge } from './bridges';

export type { Localized, SectorCode };

/** Current measure schema version. Bumped when the `Measure` shape changes (§7, §10). */
export const MEASURE_SCHEMA_VERSION = 1;

// ─────────────────────────────────────────────────────────────────────────────
// §6 — Provenance & binding (cross-cutting; attached to every number)
// ─────────────────────────────────────────────────────────────────────────────

export type SourceType =
  | 'official_stat'
  | 'literature'
  | 'standard'
  | 'expert_estimate'
  | 'assumption'
  | 'placeholder';

export type Confidence = 'high' | 'medium' | 'low';

/** §6 — where a number came from. Missing source ⇒ treated as `placeholder`. */
/** §B geo-applicability — how transferable a number is to a Kazakhstan assessment.
 *  `global` = low geo-sensitivity · `kz_specific` = KZ economics/climate/construction ·
 *  `other_country` = sourced from another country (state KZ-reliability in `kz_reliability`). */
export type GeoApplicability = 'global' | 'kz_specific' | 'other_country';

export interface Provenance {
  source_type: SourceType;
  citation?: string;
  /** null = no source URL known yet; then `citation_status` is `todo`. */
  url?: string | null;
  /** `todo` = the citation still has to be sourced (SECURITY F11). Never invent a source to clear it. */
  citation_status?: 'todo';
  date?: string; // ISO yyyy-mm-dd
  confidence: Confidence;
  /** §B — geo-applicability class + a short note on its reliability for assessing the
   *  measure in Kazakhstan. Optional; expected on the numbers that move MAC/volume before
   *  a measure is published. */
  geo_applicability?: GeoApplicability;
  kz_reliability?: string;
}

/**
 * §6 — assumption discipline. Every agent-supplied numeric assumption declares
 * how it relates to library, so LLMs reuse / explain divergence / admit locality
 * rather than inventing numbers.
 *  - `reuse` (default): points at a library key; `value` taken from library.
 *  - `alt`: own `value` diverging from `ref`; `divergence_reason` REQUIRED.
 *  - `new`: local value, no library analogue yet ⇒ keeps the measure draft.
 *  - `derived`: the number is produced by a formula (its formula lives in
 *    `Measure.computed` at the same path), not entered; optional `ref` names the basis.
 */
export interface Binding {
  mode: 'reuse' | 'alt' | 'new' | 'derived';
  ref?: string; // library key (reuse / alt)
  value?: number; // alt / new
  divergence_reason?: string; // required for `alt`
}

/** A single numeric input carrying its provenance and (optional) binding. */
export interface ValueWithSource {
  value: number;
  unit?: string;
  provenance: Provenance;
  binding?: Binding;
  /** §7 — optional reference corridor this number is sanity-checked against (e.g. the
   *  per-unit abatement factor named by `abatement.factor_ref`). */
  reference_ref?: string;
}

/**
 * §6 — provenance + binding for a bare number that lives on the measure as a plain
 * value (object capacity, material qty/price, abatement share/activity…). Attached
 * NOT inline but via `Measure.sources`, keyed by the value's path (e.g.
 * `"created_technologies[0].capacity"`), so `compute()` keeps reading the plain numbers
 * and parity is untouched. This is how the measure-notation `sourcing` discipline
 * («accompany every number with a reference») is satisfied without re-shaping the data.
 */
export interface ValueSource {
  provenance: Provenance;
  binding?: Binding;
}

/**
 * §3 — a bare number that is COMPUTED by a formula, not entered. Stored in
 * `Measure.computed`, keyed by the value's path (symmetric to `Measure.sources`),
 * so the same plain numbers stay in place for parity while gaining a formula. The
 * notation rule: a derived number MUST carry its formula here — no black-box pasted
 * values; a number is either an input (`sources[path]`) or computed (`computed[path]`),
 * never neither. `economicsRollup`/`compute` evaluate it (live recompute); the «?»
 * renders it. Leaves: `{ref}` (a measure input, or `res:<id>` for a resource EF),
 * `{const}`; ops `add/sub/mul/div/sum`.
 */
export interface ComputedValue {
  formula: Ast;
  label?: Localized;
}

// ─────────────────────────────────────────────────────────────────────────────
// §2 — The measure object (core = MCP contract)
// ─────────────────────────────────────────────────────────────────────────────

// `published` = passed every automatic guardrail and belongs to the trusted model
// curve (UI label «Готово»); `draft` = not yet passing the automatic checks. The
// status is PLATFORM-decided, never author-set: validate() derives it from the
// script (`published` ⟺ eligibleForModel), so there is no manual «mark as ready».
// `archived` (soft-delete) is the only author/governance lifecycle action and lives
// at the DB/MCP layer, not in this core outcome type.
export type Scope = 'published' | 'draft';
// §5 — `raw` (baseline × share) was retired (R5): every measure is bottom-up `computed`
// (an inline `abatement.formula` or a template). The enum keeps one value.
export type MaturityStage = 'computed';
export type ReviewStatus = 'open' | 'accepted' | 'rejected' | 'wontfix';
/** W6d — status of the per-country review lock (`Measure.review`). */
export type ReviewLockStatus = 'reviewed' | 'rejected' | 'needs_data';

/** A flow line: how much of a resource is consumed/produced per service unit. */
export interface Flow {
  resource_ref: string;
  qty_per_unit: number;
  unit?: string;
}

// ── Iteration-2 composition: objects + materials (economics derives from these) ──

/**
 * §C — a scalar that is either a literal number or a `{ref:'<key>'}` pointer into
 * the registry/inputs (the resolver namespace from compute.ts: `res:<id>#<key>`,
 * `obj:<id>#<key>`, `prd:<id>#<key>`, `sub:<id>#<key>`, `glb:<key>`,
 * `kgn:<cc>#<key>` (a Koregen platform number, `library.platform`), `in:<key>`,
 * a bare measure input key, or a JS path). Used on the line-item fields where
 * the same physical quantity already lives in the registry or in `measure.inputs`
 * — point at it instead of duplicating, and the engine reads it live.
 */
export type NumberOrRef = number | { ref: string };

/**
 * An object we BUILD (a library `technology` instance at a measure-specific
 * `capacity`). CAPEX rolls up as `capex_musd ?? capacity × tech.capex_ud × factor / 1e6`
 * (the factor converts the capacity unit to the capex_ud denominator unit, e.g.
 * MW→kW = 1000). `opex_musd` is this object's annual OPEX line (signed).
 * Each scalar is `NumberOrRef` so a measure can point at an input/indicator
 * instead of carrying a duplicated copy.
 */
export interface BuiltTechnology {
  technology_ref: string; // technology id (library)
  capacity?: NumberOrRef;
  unit?: string;
  capex_ud_factor?: NumberOrRef; // capacity-unit → capex_ud-unit (default 1)
  capex_musd?: NumberOrRef; // explicit CAPEX when it isn't capacity-driven
  opex_musd?: NumberOrRef; // annual OPEX line for this object (signed)
}

/** An object we CLOSE/retire — its maintenance CAPEX/OPEX become avoided (negative). */
export interface RetiredTechnology {
  technology_ref: string;
  capacity?: NumberOrRef;
  unit?: string;
  capex_ud_factor?: NumberOrRef;
  maintenance_capex_musd?: NumberOrRef; // avoided maintenance CAPEX (subtracted)
  opex_musd?: NumberOrRef; // avoided OPEX (signed)
}

/**
 * A key raw material flow. `+` (side='new') for the new objects, `−` (side='retired')
 * for the displaced ones. Cost rolls up as `cost_musd ?? qty × price / 1e6`, signed
 * by side, so a displaced fuel is a saving and sold output (e.g. methane) is revenue.
 */
export interface Material {
  resource_ref: string;
  side: 'new' | 'retired';
  qty?: NumberOrRef;
  price?: NumberOrRef;
  cost_musd?: NumberOrRef; // explicit cost when qty/price aren't both known
  unit?: string;
}

/** §2 `abatement` — a bottom-up formula (inline AST) or a template binding (§5). */
export interface AbatementComputed {
  formula_ref: string; // FormulaTemplate.id or inline-AST id
  bindings: Record<string, FormulaBinding>; // slot name → key/const it maps to
  derived_share?: number; // (ro)
}
export interface Abatement {
  computed?: AbatementComputed;
  /**
   * §3/§10 — an inline abatement AST over the measure's own inputs (and `res:<id>`
   * EFs / recursive `computed` leaves), evaluated directly by `eval.ts`. This is the
   * general path that ports each Excel «Расчёты» abatement formula faithfully when it
   * fits neither the `share` nor the `delta_ef` template. When present it WINS over the
   * maturity-stage block; `label` renders the formula in the UI «?».
   */
  formula?: Ast;
  formula_label?: Localized;
  /**
   * §7 X-axis — names the measure input that holds the per-unit abatement factor
   * (abatement ÷ activity). That input carries a `reference_ref`; the `factor` guardrail
   * sanity-checks its value against that reference corridor. Bottom-up replacement for
   * the retired `back_calc` implied-factor check.
   */
  factor_ref?: string;
}

/** Maps a template slot to a measure input key, a resource property, or a const. */
export type FormulaBinding =
  | { ref: string } // named key (measure input / resource.ef / …)
  | { const: number };

/**
 * §2/§4 `economics` — same on every maturity stage. CAPEX/OPEX are entered where
 * they arise (build / baseline / project panels) and only *rolled up* here; each
 * line carries provenance + binding so the implied $/unit is checkable (§7 Y-axis).
 */
export interface Economics {
  capex: ValueWithSource[]; // build cost − residual value of what's retired
  opex: ValueWithSource[]; // Σ(Δflow × price) + maintenance %, signed
  revenue: ValueWithSource[];
}

/** §7 — potential ceiling: which dimension caps the measure and against which pool. */
export type CeilingDim = 'cut_resource' | 'output_product' | 'n_objects' | 'activity';
/**
 * §7 — the per-measure limiting factor: an industry ceiling the unit measure's own
 * consumption may not exceed. Independent of the pool (the pool is a shared ceiling
 * measures *combine* against; the limit caps this one measure's scale). It does NOT
 * enter the bottom-up formulas and does NOT change the MAC — it bounds the volume.
 * `validate` checks `consumption ≤ ceiling`; on overflow the author lowers the scale
 * input until it fits (the engine never auto-clips here, unlike pool stacking).
 */
export interface PotentialLimit {
  indicator_ref: string;   // library indicator holding the ceiling (value + unit + source)
  consumption_ref: string; // measure input/computed key = unit-measure consumption in the limit's dimension
}
export interface Potential {
  ceiling_dim: CeilingDim;
  // §1 pool — R3: an indicator ref to the subsector emissions baseline measures compete
  // for (`sub:<subsector>#max_emissions`). The ceiling is that indicator's value.
  pool_ref: string;
  // Measures sharing a pool «combine»: their summed potential can't exceed the
  // pool ceiling, so on oversubscription the cheaper (lower-MAC) ones claim it
  // first and the rest are clipped (see stackPools in validate.ts).
  combination_group?: string;
  /** §7 limiting factor — required for model eligibility (validation marks the potential
   *  panel incomplete if absent); optional in the type so a draft can be built incrementally. */
  limit?: PotentialLimit;
}

/** §A classification — what the measure does to emissions. Absent ⇒ 'reduction' (default). */
export type Mechanism = 'reduction' | 'removal';
/** §A soft subtype tag (optional). reduction: efficiency|fuel_switch|electrification|
 *  process_change|demand_reduction|non_co2 · removal: nature_based|engineered. */
export type MechanismSubtype =
  | 'efficiency' | 'fuel_switch' | 'electrification' | 'process_change'
  | 'demand_reduction' | 'non_co2' | 'nature_based' | 'engineered';
/** §A removal storage durability (optional flag). */
export type Permanence = 'short_lived' | 'durable';

/** §B classification — how the baseline is constructed (axis parallel to mechanism).
 *  `comparison` = measured against a service-unit baseline (baseline & project products
 *  matched, see `comparison.service_unit_ref`); `standalone` = absolute project footprint
 *  with no like-for-like baseline product (CCS, many agro measures). Required for model
 *  eligibility (validation marks the baseline panel incomplete if absent); the field stays
 *  optional in the type so a half-authored draft can still be constructed. */
export type BaselineBasis = 'comparison' | 'standalone';

/** W4c — a cross-link from a measure to a page on a known site. `path` is a route on the
 *  site's public contour ('/briefs/cbam'); the data repo checks that it exists. */
export type SeeAlsoSite = 'koregen';
export interface SeeAlsoLink {
  site: SeeAlsoSite;
  path: string;
  label: { ru: string; en: string };
}

/** §2 — the measure. One JSON Schema (`measure.schema.json`) mirrors this type. */
export interface Measure {
  id: string; // '<country>-<n>', e.g. 'kz-2'
  /** W6a — ISO-2 country, lower case. The id starts with `<country>-` and the measure's refs
   *  resolve in library/global + library/<country> only (ingest `countryIssues`). */
  country: string;
  /** W6a — lineage of a clone: the id of the measure it was derived from (any country). */
  derived_from?: string;
  schema_version: number; // MEASURE_SCHEMA_VERSION at write time
  name: Localized;
  sector_ref: SectorCode; // primary sector (curve color / filter)
  /** Iteration-2: a measure may span several sectors/subsectors (CCS/CCUS). */
  sectors?: Array<{ sector_ref: SectorCode; subsector_ref?: string }>;
  /** Product we produce (displacing conventional production); optional for practices/capture. */
  product_ref?: string;
  technology_ref?: string; // primary object (kept for the economics guardrail)

  /** §A classification — abatement mechanism (required). */
  mechanism: Mechanism;
  mechanism_subtype?: MechanismSubtype; // soft tag (optional)
  permanence?: Permanence; // removal only: storage durability flag (optional)

  /** §B classification — baseline construction axis (optional until all measures authored). */
  baseline_basis?: BaselineBasis;

  scope: Scope; // §7/§9 — promotion to `published` is server-authoritative
  /** Year the abatement is realised, against the 2022 BTR1 baseline. One horizon for the
   *  whole curve (2035); the bake defaults a missing value to it. */
  horizon_year?: number;
  /** W4c — pages elsewhere on the measure's subject (cross-links). Data only: compute() never
   *  reads it. The UI turns `site` into a base URL (src/lib/config.ts `seeAlsoSites`). */
  see_also?: SeeAlsoLink[];
  owner_ref?: string; // identity-claim from the write path (§9); required to persist
  maturity_stage: MaturityStage; // §5 — inferred, shown read-only
  /** W6d — review lock: the clone generator never rewrites a measure that has it. `rejected` is off every curve
   *  and off the drafts preview. note = RU reason / what was checked. */
  review?: { status: ReviewLockStatus; note: string; date: string; by: string };
  /** W6i — ids of measures (same country) this one is an alternative to: they cannot both happen. An
   *  alternative stays on the curve, drawn apart, but is off the country totals and off the pool sum. */
  alternative_to?: string[];
  review_status?: ReviewStatus; // governance; does NOT gate library at start (§7)

  // §2 comparison — service-unit baseline; present for baseline_basis='comparison'.
  comparison?: {
    service_unit_ref?: string; // baseline & project products validated for match
  };

  // §4 flows — steps 3–4; empty on `raw`.
  flows?: {
    baseline: Flow[];
    project: Flow[];
  };

  // §1 local indicators (IN-L): the engineering premises a measure rests on
  // (installed capacity, capacity factor, shares, …). Referenced by formula
  // bindings (`{ref: '<key>'}`) and by the economics line items.
  inputs?: Record<string, ValueWithSource>;

  // §6 — provenance + binding for the measure's INPUT bare numbers (object/material/
  // abatement values), keyed by value path (e.g. "created_technologies[0].capacity",
  // "materials[1].price"). Read-only metadata: it does
  // NOT feed compute(); it powers the «?» source/binding display and the §6 rollup.
  sources?: Record<string, ValueSource>;

  // §3 — formulas for the measure's COMPUTED bare numbers, keyed by the same value
  // paths as `sources`. A path appears in `sources` (input) XOR `computed` (derived).
  // compute()/economicsRollup evaluate these (e.g. fuel qty = capacity × КИУМ × hours
  // × intensity); the «?» renders the formula. validate() flags any computed number
  // without a formula and any taggable number that is in neither map.
  computed?: Record<string, ComputedValue>;

  abatement: Abatement; // §5 — exactly one stage block populated
  // Iteration-2: economics derives from these (see economicsRollup). The legacy
  // free-form `economics` is kept only as a fallback for un-migrated measures.
  created_technologies?: BuiltTechnology[]; // «Что создаём»
  retired_technologies?: RetiredTechnology[]; // «Что закрываем»
  materials?: Material[]; // key raw materials (OPEX)
  economics?: Economics; // legacy free-form CAPEX/OPEX line items (fallback)
  potential?: Potential; // §7

  // (ro) §6 — weakest confidence along the whole chain; filled by the engine.
  provenance_rollup?: Confidence;
}

// ─────────────────────────────────────────────────────────────────────────────
// §1 — Reference entities (the library). Stratified by "is it a check, or its subject".
// ─────────────────────────────────────────────────────────────────────────────

/** §1 — energy carrier / carbon-bearing substance. `ef`/`price` validated vs a reference. */
export interface Resource {
  id: string;
  name: Localized;
  unit: string;
  /** Emission factor. Scalar, or a year/scenario time series (e.g. grid electricity). */
  ef: number | Record<string, number>;
  price?: number;
  provenance?: Provenance;
}

/**
 * §1 — technology. `kind` says what sort of thing it is, which drives the
 * descriptive rules and the economics expectation:
 *  - `structure`   — a new capital-intensive object (a plant, an installation);
 *                        expects a unit CAPEX + a physical denominator.
 *  - `modernization`   — an upgrade/conversion of an existing asset.
 *  - `practice`        — an operational/organizational measure; CAPEX may be ~0.
 *  - `infrastructure`  — networks, pipelines, capture/storage systems.
 * `capex_ud` (unit CAPEX) is validated vs a reference for asset-like kinds.
 */
export type TechnologyKind = 'structure' | 'modernization' | 'practice' | 'infrastructure';
export interface Technology {
  id: string;
  name: Localized;
  kind: TechnologyKind;
  description?: Localized;
  rules?: Localized; // human-readable expectations (what CAPEX/denominator look like)
  capex_ud?: number; // unit CAPEX (e.g. $/kW) — denormalized from its indicator
  capex_ud_unit?: string; // the unit CAPEX denominator (e.g. "$/kW", "$/head")
  capex_ud_reference_ref?: string; // reference the capex_ud indicator is checked against (§7 economics)
  opex_ud?: number; // unit OPEX (e.g. $/kW/yr)
  maintenance_capex_ud?: number; // unit maintenance CAPEX (for retired objects)
  eff?: number; // efficiency / COP
  lifetimeYrs?: number;
  /** Individual performance indicators (capacity factor, recovery rate, …). */
  indicators?: Array<{ key: string; label: Localized; value: number; unit?: string }>;
  opex_profile?: ValueWithSource[];
  resource_refs?: string[];
  provenance?: Provenance;
}

/** §1 — product / service; `service_unit` is the comparability anchor (axis A). */
export interface Product {
  id: string;
  name: Localized;
  unit: string;
  service_unit?: string;
  /** IPCC sector the product belongs to — used by the A1.3 classification-coherence check. */
  sector_ref?: string;
  /** Carbon footprint of the conventional production this product displaces. */
  carbon_footprint?: { value: number; unit: string };
}

/** A sector subsector (e.g. Energy → coal power). Seeded from «Выбросы», extendable. */
export interface Subsector {
  id: string;
  label: Localized;
}

/**
 * UI help strings for the measure editor — the «?» tooltips for panels, fields, enum values,
 * plus the dual-use `sourcing` and `formulas` help (`data/kz/library/measure-ui-help.json`,
 * read via `library.uiHelp`). Slimmed from the former measure-notation framework in the
 * notation/skill split: the agent-only blocks (procedure/requirements/conventions/checks)
 * moved to the `macc-measure-authoring` skill (served to LLMs via the MCP `guide://measure`
 * resource, step 4); `sourcing`/`formulas` stay here for the «?» tooltips and are mirrored in
 * the skill for the agent. ENGLISH-BASE: one language inline; RU returns via a separate
 * `translations` layer. Design rationale: `docs/macc-ui-concept.md`; structural validation:
 * `data/measure.schema.json`.
 */
export interface NotationEntry { help: string }
export interface UiHelp {
  /** Per-panel «what this panel is for / what to fill». */
  panels: Record<string, NotationEntry>;
  /** Per-field «how to fill it / what reference to attach». */
  fields: Record<string, NotationEntry>;
  /** Per-enum-value meaning. */
  enums: Record<string, Record<string, NotationEntry>>;
  /** §6 provenance/binding/reference discipline. Dual-use: UI «?» here + the fuller
   *  treatment in the skill (`references/sourcing.md`). */
  sourcing: Record<string, NotationEntry>;
  /** §3 AST notation: operators, signatures, namespaces, example. Dual-use: UI «?» here +
   *  the full spec in the skill (`references/formula-ast.md`). */
  formulas: Record<string, NotationEntry>;
}

/** §3 — a stored formula template: AST over named slots, compiled to HyperFormula. */
export interface FormulaTemplate {
  id: string;
  /** Human name + plain-language description of the method (shown in the UI). */
  label: Localized;
  description?: Localized;
  output: 'abatement' | 'capex' | 'opex' | 'revenue';
  expr: Ast;
  slots: Array<{ name: string; accepts: 'input' | 'resource.ef' | 'const'; label?: Localized }>;
  provenance?: Provenance;
}

/**
 * §7 — a guardrail check stored as data: the formula that computes the checked
 * quantity (AST over slots) and the predicate it must satisfy (AST over the
 * computed `value` and the corridor/ceiling slots). validate() binds the slots,
 * evaluates both through HyperFormula, and renders the formula for the UI — the
 * check lives in library notation, not in code.
 */
export interface CheckDef {
  id: 'factor' | 'economics' | 'pool' | 'sector' | 'limit';
  label: Localized;
  quantity: Ast; // value being checked (e.g. implied factor = abatement / activity)
  predicate: Ast; // e.g. between(value, min, max) or lte(value, ceiling)
}

// ── Iteration-3 entity graph: the Indicator is the hub ───────────────────────
export type IndicatorOwnerKind = 'object' | 'resource' | 'product' | 'subsector' | 'global';

/**
 * §1 hub — every library number (capex_ud, ef, price, carbon_footprint, eff …) is an
 * indicator owned by an object/resource/product/global and optionally validated by a
 * reference. This is the normalized storage form (`graph.seed.json` / the Supabase
 * `indicators` table). The loader also denormalizes each value onto its owner so the
 * engine keeps reading `technology.capex_ud` / `resource.ef` unchanged (parity-safe).
 */
export interface Indicator {
  id: string;
  key: string; // capex_ud | maintenance_capex_ud | opex_ud | eff | ef | price | carbon_footprint
  owner_kind: IndicatorOwnerKind;
  owner_ref: string;
  value: number;
  unit?: string;
  reference_ref?: string;
  provenance?: Provenance;
}

/** §1/§7 — the single reference concept for both axes: a corridor a value is checked against. */
export interface Reference {
  id: string;
  type: string; // e.g. "factor:CH4/head", "capex_ud:CHP"
  range: [number, number]; // [min, max]
  unit: string;
  source?: Provenance;
}

// §1/§7 — R3: the `Pool` entity is DISSOLVED into the indicator hub. A pool is now just
// the subsector's emissions baseline (`sub:<subsector>#max_emissions`) — the shared volume
// measures compete for. `potential.pool_ref` holds that indicator ref; the ceiling is the
// indicator's value. The per-measure physical cap lives in `potential.limit` (also an
// indicator). One value type (indicator), one owner, one provenance.

/** §1 — global parameters: read-only, shared across measures. */
export interface GlobalParams {
  /** Legacy home of the discount rate. Since W4b the rate is the Koregen platform number
   *  `discount_rate` (`library.platform`, cited as `kgn:<cc>#discount_rate`); this field is only
   *  the fallback for a library without a platform section (the bundled file seed). Read it
   *  through `discountRateOf()`, never directly. */
  discountRate?: number;
  year?: string; // year / scenario selector for time-series EFs
  gridEf?: Record<string, number>; // grid electricity EF time series
}

/** Where a Koregen platform number was read: one JSON value in one file of the Koregen repo,
 *  pinned to the commit that last changed that file on `ref` and to the file's sha256. */
export interface PlatformSource {
  repo: string; // 'koregen'
  ref: string; // 'main' — the public contour; nothing else is read
  commit: string; // last commit on `ref` that touched `path`
  path: string; // e.g. site/lib/grid_ef.json
  json_path: string; // e.g. countries[cc=kz].koregen_avg
  sha256: string; // of the file bytes at `commit`
}

/** One Koregen platform number a measure can cite as `kgn:<cc>#<key>`. */
export interface PlatformRow {
  key: string;
  value: number;
  unit: string; // must resolve in `library.units`
  label: Localized;
  year?: number;
  status_date?: string; // ISO yyyy-mm-dd, as stated by the source file
  source: PlatformSource;
}

/** `library/<cc>/platform.yaml` — Koregen platform numbers of one country, synced from Koregen
 *  `main` by koregen-macc `scripts/sync-platform.ts`. Data only; never edited by hand. */
export interface PlatformSection {
  country: string; // ISO-2, lower case; `kgn:<cc>#…` must name this country
  rows: PlatformRow[];
}

/** The published bundle `compute()`/`validate()` resolve refs against. */
export interface Library {
  resources: Record<string, Resource>;
  technologies: Record<string, Technology>;
  products: Record<string, Product>;
  formulaTemplates: Record<string, FormulaTemplate>;
  references: Record<string, Reference>;
  /** §7 guardrail definitions as stored AST formulas (keyed by check id). */
  checks: Record<string, CheckDef>;
  /** §1 hub — every library number as an indicator (storage form; also denormalized onto owners). */
  indicators: Indicator[];
  /** Sector → subsectors (seeded from «Выбросы», extendable). */
  subsectors: Record<string, Subsector[]>;
  /** UI help strings for the editor «?» tooltips (panels/fields/enums); also served by
   *  the MCP `schema://measure` resource. The authoring judgment lives in `guide://measure`. */
  uiHelp: UiHelp;
  globals: GlobalParams;
  /** L3 — the dimensional vocabulary (unit string → dimension + scale): code seed + data
   *  overlay, so an author can add/correct a unit. Read by the dimensional check. */
  units: Record<string, UnitInfo>;
  /** L3 — the typed unit-conversion bridges (code seed + data overlay; author-extendable). */
  bridges: Record<string, Bridge>;
  /** Koregen platform numbers of this library's country (`kgn:<cc>#<key>`). Optional so
   *  libraries built before W4a1 (seed, older bundles) still type-check; a `kgn:` ref against
   *  a library without it fails with a clear error. */
  platform?: PlatformSection;
}
