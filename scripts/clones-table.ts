// SPDX-License-Identifier: MIT
// The measure × country table of the clones (W6b): abatement, CAPEX, MAC and status of every
// kz-N and its clones, sums vs. the inventory and the pools, and the MACs that move.
//
//   npm run clones-table -- [--out CLONES.md]        markdown to stdout or to --out
//
// Fails (exit 1) when a clone abates more than its pool: a clone exceeding its pool is a generator bug.
// The driver of a moved MAC is measured, not guessed: the clone is recomputed with its fuel/resource
// indicators (prices, LHV, …) reset to KZ, then with the grid EF reset to KZ; the reset that brings the
// MAC closest back to KZ names the driver. If neither does, the driver is the volume structure
// (inputs or amounts that do not scale with the pool: fixed costs, transferred shares, proxies).
// W6d: a measure with a `review` block shows its status and note; a `rejected` one is listed with its
// note but is off the sums, the pool check and the MAC flags (it is off every curve).
import { writeFileSync } from 'node:fs';
import { compute } from '../validator/compute';
import { loadLibrary, loadMeasureFiles } from '../validator/load';
import type { Library, Measure } from '../validator/schema';
import { CLONE_COUNTRIES, COUNTRY_NAME, FUEL_RULES, ROOT, fuelParams, loadCountryData, loadFuelCfg, loadKz, planCountry, poolOf, type ClonePlan } from './clone-lib';

const out = (() => { const i = process.argv.indexOf('--out'); return i > 0 ? process.argv[i + 1] : null; })();

/** National totals without LULUCF, Mt CO₂eq (Koregen site/lib/cop31.json `emissions.national` / totals). */
const INVENTORY: Record<string, { mt: number; src: string }> = {
  kz: { mt: 360.32, src: 'NID 2026, year 2024' },
  uz: { mt: 209.61, src: 'BTR1, 2022' },
  kg: { mt: 19.37, src: 'NID 2025, 2023' },
  tj: { mt: 20.19, src: 'BTR1, 2022' },
  tm: { mt: 116.86, src: 'BTR1, 2021' },
};

interface Cell { abat: number; capex: number; mac: number }
type Review = NonNullable<Measure['review']>;
const calc = (m: Measure, lib: Library): Cell => { const c = compute(m, lib); return { abat: c.abatementKt, capex: c.capex, mac: c.mac }; };
const f0 = (x: number) => (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2));
const fmac = (x: number) => x.toFixed(0);

const kz = loadKz(ROOT);
const kzLib = loadLibrary(ROOT, 'kz');
const kzCells = new Map(kz.measures.map((m) => [m.id, calc(m, kzLib)]));
const kzGrid = kzLib.platform!.rows.find((r) => r.key === 'grid_ef_avg')!.value;

/** The clone's library with the resource indicators (prices, LHV, carbon content …) back at KZ values. */
function kzFuel(lib: Library): Library {
  const kzVal = new Map(kzLib.indicators.map((i) => [i.id, i.value]));
  return { ...lib, indicators: lib.indicators.map((i) => (i.owner_kind === 'resource' && kzVal.has(i.id) ? { ...i, value: kzVal.get(i.id)! } : i)) };
}
const kzGridLib = (lib: Library): Library => ({ ...lib, platform: { ...lib.platform!, rows: lib.platform!.rows.map((r) => (r.key === 'grid_ef_avg' ? { ...r, value: kzGrid } : r)) } });

const lines: string[] = [];
const flags: Array<{ cc: string; id: string; kzMac: number; mac: number; why: string; size: number }> = [];
const summary: string[] = [];
const poolLines: string[] = [];
let overPool = 0;
const perCountry: Record<string, { plans: ClonePlan[]; cells: Map<string, Cell>; reviews: Map<string, Review>; gone: Map<string, ClonePlan> }> = {};

for (const cc of CLONE_COUNTRIES) {
  const { plans } = planCountry(ROOT, cc);
  const lib = loadLibrary(ROOT, cc);
  const files = new Map(loadMeasureFiles(ROOT, cc).map((f) => [f.measure.id, f.measure]));
  const data = loadCountryData(ROOT, cc);
  const cells = new Map<string, Cell>();
  const reviews = new Map<string, Review>();
  for (const p of plans) {
    const f = files.get(p.id);
    if (f?.review) reviews.set(p.kzId, f.review);
    if (p.status === 'n/a') continue;
    const m = f;
    if (!m) throw new Error(`measures/${cc}/${p.id}.yaml missing — run npm run clone-country -- ${cc}`);
    const c = calc(m, lib);
    if (m.review?.status === 'rejected') { cells.set(p.kzId, c); continue; }
    cells.set(p.kzId, c);
    const poolKt = (p.pool?.cc ?? 0) * 1000;
    if (c.abat > poolKt + 1e-6) { overPool++; console.error(`OVER POOL ${p.id}: ${c.abat.toFixed(1)} kt > pool ${poolKt.toFixed(1)} kt (${p.pool?.note})`); }
    const k = kzCells.get(p.kzId)!;
    const flip = Math.sign(c.mac) !== Math.sign(k.mac) && Math.abs(k.mac) > 0.5;
    const ratio = Math.abs(c.mac) / Math.max(Math.abs(k.mac), 1e-9);
    if (flip || ratio > 3 || ratio < 1 / 3) {
      const dist = (x: number) => Math.abs(x - k.mac);
      const fuel = calc(m, kzFuel(lib)).mac;
      const grid = JSON.stringify(m).includes(`kgn:${cc}#grid_ef_avg`) ? calc(m, kzGridLib(lib)).mac : c.mac;
      const both = calc(m, kzGridLib(kzFuel(lib))).mac;
      const fuelIds = kzLib.indicators.filter((i) => i.owner_kind === 'resource' && JSON.stringify(m).includes(`res:${i.owner_ref}#${i.key}`)
        && lib.indicators.find((j) => j.id === i.id)!.value !== i.value).map((i) => `${i.owner_ref} ${i.key} ${i.value}→${lib.indicators.find((j) => j.id === i.id)!.value}`);
      const gridTxt = `grid EF ${kzGrid}→${lib.platform!.rows.find((r) => r.key === 'grid_ef_avg')!.value}`;
      let why: string;
      const rule = FUEL_RULES[p.kzId];
      const fp = rule ? fuelParams(kz, data, loadFuelCfg(ROOT, cc)) : null;
      // The fuel savings of a rule measure are literals priced at the country's marginal fuel (W6d), so resetting
      // the resource indicators does not move them: name the fuel instead.
      if (rule && fp && dist(both) > 0.5 * dist(c.mac) && Object.values(rule.savings).length) {
        const f = fp[Object.values(rule.savings)[0]];
        why = `marginal fuel ${f.text}: ${fmac(f.rho)} $/tCO2 vs KZ coal ${fmac(fp.kz.rho)} (savings are literals repriced by the generator)`;
      } else if (dist(both) > 0.5 * dist(c.mac)) why = `volume structure (fixed or unscaled items, transferred inputs; MAC with KZ prices+EF ${fmac(both)})`;
      else if (dist(fuel) <= dist(grid)) why = `price/fuel: ${fuelIds.join(', ') || 'resource indicators'} (MAC at KZ prices ${fmac(fuel)})`;
      else why = `${gridTxt} (MAC at KZ grid EF ${fmac(grid)})`;
      flags.push({ cc, id: p.id, kzMac: k.mac, mac: c.mac, why: `${flip ? 'sign flip' : `×${ratio.toFixed(1)}`}; ${why}`, size: flip ? 1e9 : Math.max(ratio, 1 / ratio) });
    }
  }
  perCountry[cc] = { plans, cells, reviews, gone: new Map() };

  // Sums vs. pools and the inventory (rejected measures are off).
  const live = (id: string) => reviews.get(id)?.status !== 'rejected';
  const total = [...cells].filter(([id]) => live(id)).reduce((s, [, c]) => s + c.abat, 0);
  const n = (s: string) => plans.filter((p) => p.status === s).length;
  const rv = (s: string) => [...reviews.values()].filter((x) => x.status === s).length;
  summary.push(`| ${cc.toUpperCase()} | ${plans.filter((p) => p.status !== 'n/a').length} | ${n('auto')} | ${n('scaled')} | ${n('research')} | ${n('n/a')} | ${rv('reviewed')} / ${rv('rejected')} / ${rv('needs_data')} | ${f0(total / 1000)} | ${INVENTORY[cc].mt} (${INVENTORY[cc].src}) | ${(100 * total / 1000 / INVENTORY[cc].mt).toFixed(1)} % |`);
  const bySub = new Map<string, { kt: number; ids: string[]; pool: number; note: string }>();
  for (const p of plans) {
    if (p.status === 'n/a' || !live(p.kzId)) continue;
    const sub = p.pool!.sub;
    const e = bySub.get(sub) ?? { kt: 0, ids: [], pool: p.pool!.cc, note: p.pool!.status === 'proxy' ? ' (proxy)' : '' };
    e.kt += cells.get(p.kzId)!.abat; e.ids.push(p.id.split('-')[1]);
    bySub.set(sub, e);
  }
  for (const [sub, e] of [...bySub].sort()) {
    const share = e.kt / (e.pool * 1000);
    poolLines.push(`| ${cc.toUpperCase()} | ${sub} | ${f0(e.pool)}${e.note} | ${f0(e.kt / 1000)} | ${(100 * share).toFixed(0)} %${share > 1 ? ' **> pool**' : ''} | ${e.ids.join(', ')} |`);
  }
  void data; void poolOf;
}
// KZ reference row of the summary and pools.
{
  const total = [...kzCells.values()].reduce((s, c) => s + c.abat, 0);
  const pub = kz.measures.filter((m) => m.scope === 'published').reduce((s, m) => s + kzCells.get(m.id)!.abat, 0);
  summary.unshift(`| KZ (ref.) | ${kz.measures.length} | — | — | — | — | — | ${f0(total / 1000)} (published ${f0(pub / 1000)}) | ${INVENTORY.kz.mt} (${INVENTORY.kz.src}) | ${(100 * total / 1000 / INVENTORY.kz.mt).toFixed(1)} % |`);
}

const H = (s: string) => lines.push(s);
H('# KZ measures cloned to UZ, KG, TJ, TM (W6b, rules W6d)');
H('');
H('Generated by `koregen-macc/scripts/clones-table.ts` from the tree of branch `w6d-rules`; regenerate, do not edit.');
H('Every clone is `scope: draft` (`measures/<cc>/<cc>-N.yaml`, `derived_from: kz-N`), off every published curve.');
H('Rules: `scripts/clone-lib.ts` (a-e of W6d: displaced fuel, nuclear, gas pools, amounts, 1.A.1 split). Pools from the national inventories (`sources/country-data/<cc>.yaml`, `marginal-fuel.yaml`).');
H('A measure file with a `review` block (reviewed / rejected / needs_data) is never rewritten by the generator; `rejected` is struck through and is off the sums, the pool check and every curve.');
H('');
H('Status: **auto** = only pool / EF / price substitution · **scaled** = KZ absolute volumes (capacities, counts, mUSD amounts) × the pool ratio country/KZ ·');
H('**research** = a key input is unknown for the country (scaled proxy) or transferred and decisive · **n/a** = not generated (reason).');
H('Cells: abatement kt/yr · CAPEX mUSD · MAC $/t.');
H('');
H('## Per country');
H('');
H('| country | generated | auto | scaled | research | n/a | review: reviewed / rejected / needs_data | abatement, Mt/yr | inventory total w/o LULUCF, Mt | share |');
H('|---|---|---|---|---|---|---|---|---|---|');
for (const s of summary) H(s);
H('');
H('The clones of one subsector overlap (KZ too): several measures draw on the same pool, so the sum is an upper bound, not an additive potential.');
H('');
H('## Measure × country');
H('');
H('| measure | KZ | UZ | KG | TJ | TM |');
H('|---|---|---|---|---|---|');
const cell = (c: Cell) => `${f0(c.abat)} · ${f0(c.capex)} · ${fmac(c.mac)}`;
for (const m of kz.measures) {
  const row = [`${m.id} ${m.name.en}${m.scope === 'draft' ? ' *(KZ draft)*' : ''}`, cell(kzCells.get(m.id)!)];
  for (const cc of CLONE_COUNTRIES) {
    const p = perCountry[cc].plans.find((x) => x.kzId === m.id)!;
    const rev = perCountry[cc].reviews.get(m.id);
    const note = rev ? ` · review **${rev.status}**: ${rev.note}` : '';
    if (p.status === 'n/a') row.push(`n/a: ${p.reasons.join('; ')}${note}`);
    else if (rev?.status === 'rejected') row.push(`~~${cell(perCountry[cc].cells.get(m.id)!)}~~${note}`);
    else row.push(`${cell(perCountry[cc].cells.get(m.id)!)} · **${p.status}**${note}`);
  }
  H(`| ${row.join(' | ')} |`);
}
H('');
H('## Research reasons');
H('');
for (const cc of CLONE_COUNTRIES) {
  for (const p of perCountry[cc].plans.filter((x) => x.status === 'research')) H(`- ${p.id}: ${p.reasons.join('; ')}`);
}
H('');
H('## Pools: clone abatement vs. the country pool');
H('');
H('| country | pool (subsector) | pool, Mt | clones, Mt | share | measures |');
H('|---|---|---|---|---|---|');
for (const l of poolLines) H(l);
H('');
H('## MAC flips sign or moves more than 3× vs. KZ');
H('');
if (!flags.length) H('None.');
for (const f of flags.sort((a, b) => b.size - a.size)) H(`- ${f.id}: KZ ${fmac(f.kzMac)} → ${fmac(f.mac)} $/t — ${f.why}`);
H('');
H(`Country names: ${CLONE_COUNTRIES.map((c) => `${c.toUpperCase()} ${COUNTRY_NAME[c]}`).join(', ')}.`);

const text = lines.join('\n') + '\n';
if (out) writeFileSync(out, text); else process.stdout.write(text);
if (overPool) { console.error(`${overPool} clone(s) exceed their pool`); process.exit(1); }
