# Country data for the clones (W6b)

`<cc>.yaml` (uz, kg, tj, tm): one row per indicator of `library/kz/indicators.yaml` (plus `sub_*` rows),
with the status `country` / `global` / `absent` / `unknown`, the value in the KZ unit, year, source,
confidence and a note. Emission pools come from the national inventories (UZ BTR1 2022, KG NID 2023,
TJ BTR1 2022, TM BTR1 2021).

Copied unchanged from the Koregen research folder `research/macc-review-2026-12/country-data/`
(accepted 16.12.2026; SUMMARY.md there explains coverage and the weakest numbers). They are the input
of `scripts/clone-country.ts`: fix a value there, copy the file here, rerun
`npm run clone-country -- <cc>` — `library/<cc>/` and `measures/<cc>/` are regenerated, never hand-edited.

## marginal-fuel.yaml (W6d)

One block per country: the marginal fuel of power and of heat (what fuel-saving measures displace), the emission
pool of that generation, the heat boiler EF and the nuclear unit size. It is not a copy of the research folder:
it is derived from the rows of `<cc>.yaml` and the inventories they cite (the derivation is in each `source`
field). Rules that use it are in the header of `scripts/clone-lib.ts` (rules a-e); fix a value here and rerun
`npm run clone-country -- <cc>`.
