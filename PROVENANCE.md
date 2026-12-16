# Provenance

This tree was exported once from **macc-online** by `scripts/export-from-macc-online.ts`. That script is
retired (W3d, removed after commit `dea1f96`): this repo is the source of `measures/` and `library/`, and a
re-export would overwrite fixes made here. Only the validator still comes from macc-online, through
`scripts/copy-validator.ts`, which writes `validator/` and nothing else.

| | |
|---|---|
| Source repo | macc-online (`https://github.com/n1cke1/macc-online`) |
| Source commit | `9cb5a23413c612823437b9e2352a5f535ffbf71c` |
| Source files | `data/kz/measures.bundle.json` (published + library), `data/kz/measures.preview.json` (drafts) |
| Checked against | `data/kz/fingerprint.json`: modelVersion `kz-aae613dc7e8f`, inputsSha256 `06744429fdde60a5a2484d07237c2451d45d3a7803606b95881149e5be645f88` |
| Measures | 28 (24 published, 4 draft) |

Before writing, the export checked that both bundles carry the fingerprint's `modelVersion`, that
the published and preview id lists match it, and that `inputsSha256` recomputed from the library
and the published measures equals the fingerprint's value.

## Changes against the source

- Identifying fields removed (author ids, version notes, user timestamps): 0.
- Citations with no real source yet: 4, each marked `citation_status: todo` with `url: null`
  (placeholder `example.org` URLs removed; no source was invented):
  - `kz-2.inputs.q_gas.provenance (https://example.org/TODO-gas-lhv)`
  - `kz-2.inputs.q_coal.provenance (https://example.org/TODO-coal-lhv)`
  - `kz-2.inputs.eff_gas.provenance (https://example.org/TODO-gas-efficiency)`
  - `kz-2.inputs.eff_coal.provenance (https://example.org/TODO-coal-efficiency)`

These changes touch draft measures only, so the published curve and its `modelVersion` are unchanged.

## History before this repo

The first 26 measures were derived from the Excel workbook `MACC_KZ_29052026_rev.xlsx`, which stays in
macc-online (`docs/research/macc-kz-2026-05/`) with its manifest. They were then edited as documents in
a database that is now retired. This repo is the source of truth from the commit that added this file on.
