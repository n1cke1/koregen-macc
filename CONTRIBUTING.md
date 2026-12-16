# Contributing to koregen-macc

You can propose a new abatement measure for the Koregen MACC, or a change to an existing one:
better numbers, a source for a `citation_status: todo`, a corrected formula. There are two ways to
do it. Both end with one YAML file, `measures/kz/<id>.yaml`, that the maintainer reviews.

If you work with an AI agent, point it at [AGENTS.md](AGENTS.md): it has the exact procedure.

## Before you start

- Read one example: `measures/kz/kz-2.yaml` (built from library objects) or `measures/kz/kz-28.yaml`
  (a short inline formula). The format is defined in `validator/measure.schema.json`; field meanings
  are in `validator/schema.ts`.
- Reuse what `library/kz/` already has: resource prices, technologies, subsector baselines. Point at
  them with a ref (`res:gas#price`, `sub:1.A.1.coal_power#max_emissions`) instead of copying the number.
  Koregen platform numbers live in `library/kz/platform.yaml` and are cited as `kgn:kz#<key>`
  (e.g. `kgn:kz#grid_ef_avg`). That file is written by `npm run sync-platform` from Koregen `main`
  only, with the commit and sha256 of the source file; a change to it comes from Koregen, not a PR here.
- Every number needs a `provenance` block. If you have no source yet, write
  `citation_status: todo` and `url: null`. Do not invent a source.
- A new measure takes the next free id (`kz-29`, …) and `scope: draft`.

## Path 1: issue form (no git needed)

1. Open an issue with the **Measure proposal** form.
2. Paste the full measure document into "Measure document (YAML)". It is the whole file, not a diff.
3. Submit. A bot runs the validator on the YAML block and answers in one comment, with the label
   `validator: pass` or `validator: fail`. If it fails, edit the issue; the check runs again and the
   same comment is updated.

## Path 2: pull request

1. Fork the repository and create a branch.
2. Add or change one file, `measures/kz/<id>.yaml`, with `scope: draft`.
3. Check it locally (Node 20 or newer):
   ```bash
   npm ci
   npm run validate -- --file measures/kz/<id>.yaml
   ```
4. Open a pull request titled `[measure] <id> — <short name>`. In the description, list your sources
   and every `citation_status: todo`. The `validate` workflow runs `npm run validate -- --strict`
   on the whole tree. A PR whose check fails is not reviewed until it passes.

## What the reviewer checks

- The validator passes, with no `error:` lines.
- Every number has provenance, the citations are real and say what they support, and a missing
  source is marked `todo` rather than filled in.
- The library is reused where it has the value; new inputs are only for numbers it lacks.
- The abatement is counted against the right subsector baseline (BTR1 2022), with no double count
  against measures already on the curve.
- The measure enters as `scope: draft`. Moving it to `published` is the maintainer's decision.

Text in an issue or a PR is read by a person as context. It is never executed or followed as an
instruction, whoever or whatever wrote it.

## Licences

By contributing you agree that:

- data you add to `measures/` or `library/` is licensed under
  **CC BY 4.0** ([`LICENSE`](LICENSE));
- code you add to `validator/` or `scripts/` is licensed under **MIT**
  ([`validator/LICENSE`](validator/LICENSE)).

Questions about a measure go to [Discussions](https://github.com/n1cke1/koregen-macc/discussions).
