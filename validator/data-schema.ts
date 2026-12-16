// SPDX-License-Identifier: MIT
// Copied from macc-online data/schema.ts @ af559b0d5fce by scripts/copy-validator.ts — edit there, not here.
// Universal, country-agnostic dataset schema for the open MACC tool.
// Both the v1 HyperFormula engine and the future v2 native port produce data
// conforming to these types. `scripts/etl.py` emits `model.data.json` against
// the `Dataset` shape and `workbook.engine.json` against `WorkbookEngine`.
//
// This file is the single source of truth for the data contract; keep it and
// the ETL output in lockstep.

export type SectorCode =
  | '1.A.1' // Energy industries (power & heat generation)
  | '1.A.2' // Manufacturing industries & construction
  | '1.A.3' // Transport
  | '1.A.4' // Other sectors (buildings, residential, commercial)
  | '1.B'   // Fugitive emissions (oil, gas, coal)
  | '2'     // Industrial processes & product use (IPPU)
  | '3'     // Agriculture
  | '4'     // Land use (LULUCF)
  | '5';    // Waste

/** Bilingual label. `en` falls back to `ru` when empty/missing. */
export interface Localized {
  ru: string;
  en: string;
}

/** A single CAPEX or OPEX line item, extracted from the Расчёты project block. */
export interface CostItem {
  label: Localized;
  value: number; // mUSD (CAPEX) or mUSD/yr (OPEX, signed)
  cell: string;  // provenance, e.g. "Расчёты!C511"
}

/**
 * A tangible, non-monetary scale indicator behind a measure's CAPEX — what the
 * money physically buys/builds (installed MW, hectares planted, km of pipeline,
 * head of cattle, capture capacity). Extracted from the Расчёты project block;
 * `unit` is kept verbatim from the workbook (RU). Sector baselines are excluded.
 */
export interface PhysicalItem {
  label: Localized;
  value: number;
  unit: string; // e.g. "МВт", "тыс. га", "млн m3"
  cell: string; // provenance, e.g. "Расчёты!C74"
}

/**
 * An editable per-measure assumption — a row tagged `IN-L` in the Расчёты
 * classifier column D: the engineering/economic premises behind a measure
 * (efficiency gain, capacity factor, lifetime, installed capacity, shares).
 * Surfaced read-only in the drill-down so reviewers can see (and comment on)
 * what each result rests on. Centralizing these onto a «Допущения» sheet with
 * ranges is Phase C of the Excel restructure (see docs/excel-restructure-plan*).
 */
export interface LocalInput {
  label: Localized;
  value: number;
  unit: string;   // verbatim from col E (RU), may be empty
  source: string; // citation/note from col F (RU), may be empty
  cell: string;   // provenance, e.g. "Расчёты!C8"
}

/** One abatement measure = one bar of the curve. Mirrors MACC sheet cols A..K. */
export interface MaccPoint {
  id: number;              // B — stable measure id (1..26)
  sector: SectorCode;      // A — IPCC sector code
  variant: number | null;  // C — within-sector variant index
  name: Localized;         // D
  capex: number;           // E — mUSD
  opex: number;            // F — mUSD/yr (signed; negative = net saving)
  durationYrs: number;     // G
  abatementKt: number;     // H — kt CO2eq/yr  (bar WIDTH; always positive)
  npv: number;             // I — mUSD
  discCo2Kt: number;       // J — discounted kt CO2
  mac: number;             // K — USD/tCO2 (bar HEIGHT; <0 = no-regrets, below axis)
  // Pre-computed cumulative span (ascending-MAC order) for a ready-to-plot baseline.
  cumAbatementStartKt: number;
  cumAbatementEndKt: number;
  // Render-time: this (community) measure's pool share is clipped by cheaper peers
  // competing for the same ceiling — a scenario-dependent allocation outcome, not a
  // quality verdict. Hidden from the curve unless the user opts to show displaced
  // measures. Undefined on the canonical file points (never displaced).
  displaced?: boolean;
  /** Year the abatement is realised (single curve horizon, 2035 vs the 2022 BTR1 baseline). */
  horizonYear?: number;
  // Provenance: the Расчёты source cell feeding each MACC output.
  sourceCells?: { capex: string; opex: string; durationYrs: string; abatementKt: string };
  // Breakdown of CAPEX / OPEX into their main line items (from the Расчёты block).
  capexItems?: CostItem[];
  opexItems?: CostItem[];
  // Tangible physical-scale indicators behind the CAPEX (MW, ha, km, head, …).
  physicalItems?: PhysicalItem[];
  // Editable per-measure assumptions (IN-L rows): the premises behind the result.
  localInputs?: LocalInput[];
}

/** Live levers the user can move (subset of `assumptions` where isLever=true). */
export interface Levers {
  coalPrice: number;        // MACC!E36 — $/t
  gasPrice: number;         // MACC!E37 — $/1000 m³
  electricityPrice: number; // MACC!E38 — $/MWh
  discountRate: number;     // MACC!C2  — fraction (WACC)
}

/** Layer-1 "General input": price/emission/CAPEX assumptions. */
export interface Assumption {
  key: string;              // stable anchor for assumption-level comments
  cell: string;             // source cell, e.g. "MACC!E36"
  label: Localized;
  value: number;
  unit: string;
  group: 'lever' | 'emission_factor' | 'capex_unit';
  isLever: boolean;
  // present only when isLever
  min?: number;
  max?: number;
  step?: number;
}

export interface SectorMeta {
  label: Localized;
  color: string; // hex, for the chart legend
}

export interface DatasetMeta {
  sourceFile: string;
  sourceDate: string;            // ISO yyyy-mm-dd, parsed from the workbook
  discountRate: number;          // baseline WACC (MACC!C2)
  totalEmissionsMt: number;      // net incl. LULUCF (Выбросы!C33)
  totalEmissionsExclLulucfMt: number;
  emissionsSource: string;
  enTranslationStatus: 'machine-draft-pending-review' | 'reviewed';
  /** The single horizon every bar is measured at (abatement in this year)… */
  horizonYear?: number;
  /** …against this inventory year and source (UNFCCC BTR1, 2022 inventory). */
  baselineYear?: number;
  baselineSource?: string;
}

export interface DatasetTotals {
  capexMUsd: number;
  abatementKt: number;
  npvMUsd: number;
  discCo2Kt: number;
  weightedAvgMac: number; // USD/tCO2 = npv/discCo2*1000
  noRegretsAbatementKt: number; // sum of abatement where mac < 0
}

/** `data/<country>/model.data.json` */
export interface Dataset {
  schemaVersion: number;
  country: string;
  modelVersion: string; // fingerprint string, also shown in the version badge
  meta: DatasetMeta;
  sectors: Record<SectorCode, SectorMeta>;
  assumptions: Assumption[];
  projects: MaccPoint[]; // sorted ascending by mac (curve order)
  totals: DatasetTotals;
  _provenance?: BakeProvenance;
}

/** Who baked a data file and from which commits (W3b). The same block is written into
 *  model.data.json, both bundles and fingerprint.json. Not part of the modelVersion hash. */
export interface BakeProvenance {
  producer: string; // e.g. "macc-online scripts/bake.ts"
  maccOnlineSha: string; // commit of the bake code (suffix -dirty when it had local changes)
  dataRepo: string; // "koregen-macc"
  dataSha: string; // commit of the measure tree (suffix -dirty when measures/ or library/ had local changes)
}

/** `data/<country>/workbook.engine.json` — seeds HyperFormula.buildFromSheets. */
export interface WorkbookEngine {
  meta: {
    sourceFile: string;
    excelVersion: string; // the workbook's id (xlsx-…), not the curve's modelVersion
    sheetOrder: string[];
  };
  // sheet name -> dense grid of cells (formula strings, literals, or null)
  sheets: Record<string, Array<Array<string | number | boolean | null>>>;
}

/** `data/<country>/fingerprint.json` — written by the bake; the curve's one `modelVersion`
 *  (same string as model.data.json and both bundles). See TRUST.md. */
export interface Fingerprint {
  modelVersion: string; // <country>-<12 hex of sha256(inputsSha256 + curveSha256)>
  country: string;
  sourceFile: string; // where the measures were read from (git:koregen-macc@<sha>)
  sourceDate: string; // ISO date: commit date of that tree (the date of the read if it was dirty)
  horizonYear: number;
  baselineYear: number;
  baselineSource: string;
  inputsSha256: string; // library + published measure documents (key-sorted JSON)
  curveSha256: string; // baked bars (model.data.json projects)
  publishedMeasures: string[];
  previewMeasures: string[];
  excelProvenance?: { // only a country seeded from an Excel workbook (kz)
    file: string;
    sha256: string;
    sourceDate: string;
    excelVersion: string; // the workbook's own id (xlsx-…), never the model version
    role: string;
  };
  display: string;
  _provenance?: BakeProvenance;
}

// Sector palette + EN labels are overridden by the ETL's translation overlay,
// but this map is the default used across the app.
export const SECTORS: Record<SectorCode, SectorMeta> = {
  '1.A.1': { color: '#c0392b', label: { ru: 'Энергетические отрасли', en: 'Energy industries (power & heat generation)' } },
  '1.A.2': { color: '#e67e22', label: { ru: 'Обрабатывающая промышленность', en: 'Manufacturing industries & construction' } },
  '1.A.3': { color: '#f1c40f', label: { ru: 'Транспорт', en: 'Transport' } },
  '1.A.4': { color: '#16a085', label: { ru: 'Другие секторы (ЖКХ, здания)', en: 'Other sectors (buildings, residential, commercial)' } },
  '1.B':   { color: '#8e44ad', label: { ru: 'Фугитивные выбросы', en: 'Fugitive emissions (oil, gas, coal)' } },
  '2':     { color: '#2980b9', label: { ru: 'Промышленные процессы (IPPU)', en: 'Industrial processes & product use (IPPU)' } },
  '3':     { color: '#27ae60', label: { ru: 'Сельское хозяйство', en: 'Agriculture' } },
  '4':     { color: '#2ecc71', label: { ru: 'Землепользование (LULUCF)', en: 'Land use (LULUCF)' } },
  '5':     { color: '#7f8c8d', label: { ru: 'Отходы', en: 'Waste' } },
};
