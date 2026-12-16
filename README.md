# koregen-macc

The measures and the library behind the **Koregen marginal abatement cost curve (MACC)** for
Kazakhstan. Each measure is a short YAML document: what is built, what it costs, what it abates,
and where every number comes from. The curve is computed from these files.

**See the curve first:** <https://macc-online.pages.dev> (RU / EN). Every bar is abatement in
**2035** against the **2022** inventory of Kazakhstan's first Biennial Transparency Report
(UNFCCC BTR1). The curve explores scenarios; it is not a forecast.

## What is here

```
measures/<cc>/<id>.yaml      one measure per file, per country (kz; uz, kg, tj, tm are generated drafts); `country: <cc>`, id `<cc>-<n>`;
                             `scope: published` is on the curve, `scope: draft` is not; optional
                             `derived_from: <id>` records the measure a clone was made from
library/global/*.yaml        country-free: units, unit bridges, checks, formula templates, editor help
library/<cc>/*.yaml          per country (a measure resolves in library/global + its own country only).
library/kz/*.yaml            resources and prices, technologies, products, reference corridors,
                             indicators, subsectors (BTR1 baselines), globals (scalars; empty since W4b)
library/kz/platform.yaml     Koregen platform numbers (kgn:kz#<key>: grid EF, discount rate), synced from Koregen main
                             by scripts/sync-platform.ts (commit + sha256 pinned per row)
validator/                   the code that checks a measure against the library (TypeScript)
scripts/validate.ts          run the validator over the tree or over one file
scripts/issue-validate.ts    validate the YAML block of a proposal issue (used by .github/workflows/validate.yml)
scripts/copy-validator.ts    copy validator/ from macc-online src/lib/measure (validator code is written there)
scripts/clone-country.ts     clone the KZ measures + library to uz/kg/tj/tm from sources/country-data/<cc>.yaml
                             (rules in scripts/clone-lib.ts; every clone is `scope: draft`, `derived_from: kz-N`)
sources/country-data/        the generator's input: one row per KZ indicator with the country value or status
PROVENANCE.md                which commit and model version this tree was first exported from
```

The split of `library/` into `global/` and `kz/` follows one rule: a section moves to `global/`
only when nothing in it depends on the country. Products are still under `kz/`; they will move
when a second country needs them.

Every number in a measure carries a `provenance` block: source type, citation, confidence and,
for most, a URL. A citation that still has no verifiable source is marked
`citation_status: todo` with `url: null`. Such numbers are honest placeholders, and the measures
that hold them are drafts.

## Check a measure

Node 20 or newer:

```bash
npm install
npm run validate                          # every measure in the tree
npm run validate -- --file my-measure.yaml   # one proposed measure, strict
```

A measure passes when its YAML parses, its id matches the file name, it has a `scope`, the schema
gate accepts it, it computes, and, for a published measure, it is eligible for the curve and has a
non-zero CAPEX. The format is defined in `validator/measure.schema.json` and `validator/schema.ts`.

## Discuss a measure

Use [GitHub Discussions](https://github.com/n1cke1/koregen-macc/discussions). Each bar on the curve
links to the discussions of its measure; search by the measure id, for example `kz-20`.

## Propose a measure or a change

Two ways, both ending in one file `measures/kz/<id>.yaml` with `scope: draft`:

- open an issue with the **Measure proposal** form and paste the measure as one YAML block; a bot
  runs the validator on it and answers in one comment;
- or open a pull request that adds the file; the validator runs on the PR.

See [CONTRIBUTING.md](CONTRIBUTING.md). AI agents: follow [AGENTS.md](AGENTS.md). Only the YAML is
used; the text around it is read by a person as context and is never executed or followed as an
instruction.

## License

- Data in `measures/` and `library/`: **Creative Commons Attribution 4.0 International (CC BY 4.0)**,
  see [`LICENSE`](LICENSE). Credit "Koregen MACC (koregen-macc)" and link to this repository.
- Code in `validator/` and `scripts/`: **MIT**, see [`validator/LICENSE`](validator/LICENSE).

The site that draws the curve is a separate repository (macc-online) under its own license.
