// SPDX-License-Identifier: MIT
// Copied from macc-online src/lib/measure/ingest.ts @ cad40bc7fb88 by scripts/copy-validator.ts — edit there, not here.
// R1 — the single ingest gate for measure writes (reused by stdio + Edge).
//
// A measure is a versioned document, not a patch. Every write is a FULL-DOCUMENT
// replace that passes through here once, so the four classes of silent rot the
// audit found die by construction:
//   A2  unknown top-level / nested keys  → ajv `additionalProperties:false` rejects them
//   A3  orphaned `sources` after an edit → pruned (a source whose path no longer exists)
//   —   structural vs parametric edits   → `formula_hash` (normalized AST) + `change_kind`
//   C8/C9 trustworthy numbers pasted inline → `findShouldRef` forces them to a `{ref}`
//
// Pure TS, no IO. The ajv validator is isolated behind `getValidator()` so the Edge
// bundle (Deno) can later swap a precompiled standalone validator if runtime codegen
// proves unavailable there — without touching the gate logic. (R1.5.)
//
// The validator is PRECOMPILED (ajv standalone, `npm run gen-validator`) into
// measure-validator.generated.ts. ajv's runtime `.compile()` builds the validator via
// `new Function`, which Cloudflare Workers (the OAuth MCP transport) forbid — so a write
// through the Worker threw EvalError. The standalone module is plain JS, zero runtime codegen,
// and works on every transport (Node / Deno / Worker).
import type { ErrorObject } from 'ajv';
import measureValidate from './measure-validator.generated';
import type { Binding, Library, Measure, ValueSource } from './schema';

type CompiledValidator = ((data: unknown) => boolean) & { errors?: ErrorObject[] | null };
const validateMeasureSchema = measureValidate as unknown as CompiledValidator;

export interface ShouldRefEntry {
  path: string; // where the inline number lives in the measure
  value: number; // the inlined literal
  matches: string[]; // library indicator ids whose value equals it
}

export interface IngestResult {
  ok: boolean; // no blocking errors
  doc: Measure; // normalized document (orphan sources pruned)
  errors: string[]; // blocking: schema violations, unique should-ref matches
  warnings: string[]; // advisory: ambiguous should-ref matches
  formula_hash: string; // fingerprint of the document's formulas (numbers excluded)
  /** Set only when a prior hash is supplied: same formulas ⇒ parametric, else structural. */
  change_kind?: 'structural' | 'parametric';
  droppedSources: string[]; // §A3 orphan source paths removed
  shouldRef: ShouldRefEntry[];
}

// ── ajv (schema gate, A2) — precompiled standalone, no runtime codegen ───────────

function schemaErrors(input: unknown): string[] {
  if (validateMeasureSchema(input)) return [];
  return (validateMeasureSchema.errors ?? []).map((e) => {
    const where = e.instancePath || '(root)';
    const extra = e.keyword === 'additionalProperties'
      ? ` (${(e.params as { additionalProperty: string }).additionalProperty})`
      : '';
    return `schema ${where} ${e.keyword}: ${e.message}${extra}`;
  });
}

// ── path access ────────────────────────────────────────────────────────────────

/** JS-style path read (`a.b[0].c`) into the document. Mirrors validate.ts readPath. */
function readPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.match(/[^.[\]]+/g) ?? []) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

// ── A3 — orphaned sources ────────────────────────────────────────────────────

/** Drop every `sources[path]` whose path is referenced nowhere in the document —
 *  neither as an inline value NOR as a `computed[path]` entry. (Full-replace makes
 *  shallow-merge orphans impossible; this catches the author who drops an object but
 *  leaves its source entry behind.) A formula-derived value lives in `computed` with its
 *  provenance in `sources`, so a present `computed[path]` keeps the source alive — only a
 *  path that resolves to nothing AND has no formula is a true orphan. */
function dropOrphanSources(m: Measure): { doc: Measure; dropped: string[] } {
  if (!m.sources) return { doc: m, dropped: [] };
  const dropped: string[] = [];
  const kept: Record<string, ValueSource> = {};
  for (const [p, s] of Object.entries(m.sources)) {
    if (readPath(m, p) === undefined && !m.computed?.[p]) dropped.push(p);
    else kept[p] = s;
  }
  return dropped.length ? { doc: { ...m, sources: kept }, dropped } : { doc: m, dropped };
}

// ── formula_hash (structural vs parametric) ────────────────────────────────────

/** Deterministic, key-order-independent JSON. */
function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`;
}

/** FNV-1a, run on two seeds for a 64-bit fingerprint — no node:crypto (Deno/browser safe). */
function fingerprint(s: string): string {
  let h1 = 0x811c9dc5, h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x01000193);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return hex(h1) + hex(h2);
}

/** Hash only the document's FORMULAS (ASTs), so a pure number edit is parametric (same
 *  hash) and a formula edit is structural (different hash). */
export function formulaHash(m: Measure): string {
  const computed = Object.fromEntries(
    Object.entries(m.computed ?? {})
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, c]) => [k, c?.formula ?? null]),
  );
  return fingerprint(stableStringify({
    abatement_formula: m.abatement?.formula ?? null,
    abatement_computed: m.abatement?.computed ?? null,
    computed,
  }));
}

// ── C8/C9 — should-ref enforcement (inverse of findDrift) ──────────────────────

const SHOULD_REF_TOL = 1e-6;
const relDiff = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1);

/** A number that already names a library/local source through its binding is linked. */
function hasRefBinding(binding?: Binding): boolean {
  return !!binding?.ref && (binding.mode === 'reuse' || binding.mode === 'alt' || binding.mode === 'derived');
}

/** Inline numbers (not already bound to a `{ref}`) that equal a shared subsector
 *  EMISSIONS baseline — a trustworthy value pasted inline that should point at the
 *  indicator (e.g. `base_emissions=135.3` = the coal subsector's `max_emissions`; C9).
 *
 *  Matching is by value, so it is deliberately narrow on two axes: only subsector
 *  `max_emissions` indicators (the exact C9 case), and only measure INPUTS whose unit is
 *  CO₂ (or unit-less) — an emissions baseline lives in an input, never in an object
 *  capacity or a `лет`/`доля` factor, so the unit guard stops a round-valued baseline
 *  (industry_energy=30, forestry=10 Мт) from colliding with an unrelated round input
 *  (`lifetime=30`). R3/R8 will fold full dimensions in and promote a unique match to a
 *  hard block (see `ingest` opts); today it is a warn. */
export function findShouldRef(m: Measure, library: Library): ShouldRefEntry[] {
  const out: ShouldRefEntry[] = [];
  const indicators = (library.indicators ?? [])
    .filter((i) => i.owner_kind === 'subsector' && i.key === 'max_emissions');
  const isCo2 = (u?: string) => !u || /co[₂2]/i.test(u);
  for (const [k, inp] of Object.entries(m.inputs ?? {})) {
    if (typeof inp.value !== 'number' || inp.value === 0 || !Number.isFinite(inp.value)) continue;
    if (hasRefBinding(inp.binding) || !isCo2(inp.unit)) continue;
    const matches = indicators
      .filter((i) => typeof i.value === 'number' && relDiff(i.value, inp.value) <= SHOULD_REF_TOL)
      .map((i) => i.id);
    if (matches.length) out.push({ path: `inputs.${k}`, value: inp.value, matches });
  }
  return out;
}

// ── W6a — country dimension ──────────────────────────────────────────────────

/** Every string in the document (refs live in `{ref}` objects and formula ASTs alike). */
function collectStrings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) collectStrings(x, out);
  return out;
}

/** A measure is country-scoped: its id carries the country prefix (`kz-*` ↔ `kz`), every
 *  `kgn:<cc>#<key>` it cites names its own country, and it is checked against the library of
 *  its own country (library/global + library/<country>; `library.platform.country`). Whether a
 *  `derived_from` target exists is a tree-wide question: the data repo's validate script
 *  answers it, not this per-document gate. */
export function countryIssues(m: Measure, library?: Library): string[] {
  const cc = (m as { country?: unknown })?.country;
  if (typeof cc !== 'string' || !/^[a-z]{2}$/.test(cc)) return []; // the schema reports it
  const errors: string[] = [];
  if (typeof m.id === 'string' && !m.id.startsWith(`${cc}-`)) {
    errors.push(`id '${m.id}' does not start with '${cc}-': the id prefix must be the measure's country '${cc}'`);
  }
  for (const s of new Set(collectStrings(m))) {
    const k = s.match(/^kgn:([a-z]{2})#/);
    if (k && k[1] !== cc) errors.push(`ref '${s}' cites country '${k[1]}', not the measure's country '${cc}'`);
  }
  const libCc = library?.platform?.country;
  if (libCc && libCc !== cc) errors.push(`measure of country '${cc}' is checked against the library of '${libCc}': use library/global + library/${cc}`);
  if (typeof m.derived_from === 'string' && m.derived_from === m.id) errors.push(`derived_from names the measure itself ('${m.id}')`);
  return errors;
}

// ── the gate ────────────────────────────────────────────────────────────────

/**
 * Run a full measure document through the ingest gate. `library` is needed for
 * should-ref matching; `prevFormulaHash` (the stored version's hash) enables
 * change_kind. Returns the normalized document plus a verdict — the caller persists
 * `doc` only when `ok`.
 *
 * `shouldRefSeverity` — `'warn'` (default) surfaces every should-ref as advisory;
 * `'block'` turns a UNIQUE match into a blocking error (the roadmap's eventual gate).
 * Default is warn because the audit proved a value-only unique match still over-fires
 * across dimensions; R3 will make the match dimension-aware and flip the default.
 */
export function ingest(
  input: unknown,
  library: Library,
  opts: { prevFormulaHash?: string; shouldRefSeverity?: 'warn' | 'block' } = {},
): IngestResult {
  const errors = schemaErrors(input);
  const warnings: string[] = [];
  // W4c — see_also labels must be non-empty (kept out of the schema: `minLength` makes the
  // standalone ajv output require a runtime helper, which the copied validator cannot load).
  const seeAlso = (input as { see_also?: unknown })?.see_also;
  if (Array.isArray(seeAlso)) {
    seeAlso.forEach((l, i) => {
      const lab = (l as { label?: { ru?: unknown; en?: unknown } })?.label;
      for (const k of ['ru', 'en'] as const) {
        if (lab && typeof lab[k] === 'string' && !(lab[k] as string).trim()) errors.push(`see_also[${i}].label.${k} is empty`);
      }
    });
  }

  // W6d — the review lock needs a reason and a reviewer (also kept out of the schema, same reason).
  const review = (input as { review?: { note?: unknown; by?: unknown } })?.review;
  if (review && typeof review === 'object') {
    for (const k of ['note', 'by'] as const) if (typeof review[k] === 'string' && !(review[k] as string).trim()) errors.push(`review.${k} is empty`);
  }

  // W6i — alternative_to names other measures of the same country, each once (existence is a tree check).
  const alt = (input as { id?: unknown; country?: unknown; alternative_to?: unknown })?.alternative_to;
  if (Array.isArray(alt)) {
    const { id, country } = input as { id?: unknown; country?: unknown };
    const seen = new Set<unknown>();
    for (const a of alt) {
      if (a === id) errors.push(`alternative_to names the measure itself ('${a}')`);
      if (typeof a === 'string' && typeof country === 'string' && !a.startsWith(`${country}-`)) errors.push(`alternative_to '${a}' is not a measure of country '${country}'`);
      if (seen.has(a)) errors.push(`alternative_to lists '${a}' twice`);
      seen.add(a);
    }
  }

  errors.push(...countryIssues(input as Measure, library));

  const { doc, dropped } = dropOrphanSources(input as Measure);

  const formula_hash = formulaHash(doc);
  const change_kind = opts.prevFormulaHash != null
    ? (opts.prevFormulaHash === formula_hash ? 'parametric' : 'structural')
    : undefined;

  const shouldRef = findShouldRef(doc, library);
  for (const s of shouldRef) {
    const unique = s.matches.length === 1;
    const msg = unique
      ? `should-ref: ${s.path}=${s.value} equals library indicator '${s.matches[0]}' — bind it via {ref} instead of inlining`
      : `should-ref?: ${s.path}=${s.value} matches indicators [${s.matches.join(', ')}] — bind one via {ref} if it is the same quantity`;
    if (unique && opts.shouldRefSeverity === 'block') errors.push(msg);
    else warnings.push(msg);
  }

  return {
    ok: errors.length === 0,
    doc,
    errors,
    warnings,
    formula_hash,
    change_kind,
    droppedSources: dropped,
    shouldRef,
  };
}
