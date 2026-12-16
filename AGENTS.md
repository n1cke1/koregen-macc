# AGENTS.md — proposing a measure as an AI agent

For AI agents (Claude Code, Codex, Cursor and similar; chat assistants) that help someone propose a
new abatement measure, or a change to one, for the Koregen MACC. Humans: see
[CONTRIBUTING.md](CONTRIBUTING.md). Follow the steps in order.

## What you produce

One YAML file: `measures/kz/<id>.yaml`, with `scope: draft`. Use the next free id (`kz-29`, `kz-30`, …)
for a new measure, or keep the id of the measure you change. It is the full document, not a diff.
It carries `country: kz` (the id prefix and the directory are the same country), and its refs may
point only into `library/global/` and `library/kz/`. A measure cloned from another one names it in
`derived_from`.
Nothing else in the repository changes in a proposal. Changes to `library/` or `validator/` are a
separate discussion with the maintainer.

## Procedure

1. **Read the format.** `validator/measure.schema.json` (the schema gate) and `validator/schema.ts`
   (the meaning of each field). Then read one example of each style:
   - `measures/kz/kz-2.yaml` — composed from library objects (technologies, resources, a formula
     template), with `sources` bindings and `citation_status: todo` placeholders;
   - `measures/kz/kz-28.yaml` — a short inline formula over the measure's own inputs.
2. **Reuse the library before you add a number.** Resources and prices (`library/kz/resources.yaml`),
   technologies (`technologies.yaml`), products, indicators, subsector baselines
   (`subsectors.yaml`, BTR1 2022) and globals already carry values with provenance. Point at them
   with a ref instead of copying the number: `res:<id>#<key>`, `obj:<id>#<key>`, `prd:<id>#<key>`,
   `sub:<subsector>#<key>`, `glb:<key>`, `kgn:<cc>#<key>`, `in:<input>` (see `NumberOrRef` in
   `validator/schema.ts`). `kgn:kz#<key>` cites a Koregen platform number from
   `library/kz/platform.yaml` (e.g. `kgn:kz#grid_ef_avg`); that file is synced from Koregen `main` by
   `npm run sync-platform` — never edit it by hand, and cite only your measure's own country.
   Add an input only for a number the library does not have.
3. **Give every number its provenance.** Each input carries a `provenance` block: `source_type`
   (`official_stat`, `literature`, `standard`, `expert_estimate`, `assumption`, `placeholder`),
   `confidence` (`high`, `medium`, `low`), `citation`, `url`, `geo_applicability`.
4. **Never invent a citation.** If you do not have a source you have actually seen, write
   `citation_status: todo`, `url: null`, `source_type: placeholder` (or `assumption`),
   `confidence: low`, and say in `citation` what source is needed. A made-up reference or URL is
   worse than an honest todo and gets the proposal rejected.
5. **Run the validator until it passes.** Node 20 or newer:
   ```bash
   npm ci
   npm run validate -- --file measures/kz/<id>.yaml
   ```
   Read every `error:` line and fix the document. Do not stop at a failing run and do not edit the
   validator or the library to make it pass. `note:` lines (such as "not eligible for the curve") are
   allowed for a draft; mention them in the proposal.
6. **Submit**, by the path your tools allow:
   - **You can write to GitHub** (git and a GitHub token or CLI): fork, branch, add the one file,
     open a pull request. Title `[measure] <id> — <short name>`; in the description list the
     sources, every `citation_status: todo`, and the validator output. The `validate` workflow runs
     the validator on the PR.
   - **You cannot write to GitHub** (chat assistant): give the user a prefilled issue link (below).
     The user opens it, reviews the form and submits it. The `validate` workflow runs the validator
     on the YAML block and answers in one comment with the label `validator: pass` or `validator: fail`.

A Koregen MCP server will offer the same steps as tools (`macc.validate`, `macc.propose`).

## Prefilled issue link

The **Measure proposal** form (`.github/ISSUE_TEMPLATE/measure-proposal.yml`) can be filled from
the URL. Each query parameter is a field `id` of the form:

```
https://github.com/n1cke1/koregen-macc/issues/new?template=measure-proposal.yml
  &title=<urlencoded title>
  &measure_id=<id, or new>
  &kind=<urlencoded option text>
  &measure_yaml=<urlencoded YAML>
```

(one line, no spaces). Encode every value with `encodeURIComponent` or equivalent: `%20` for spaces,
`%0A` for newlines. `kind` must be the exact text of one option: `New measure`,
`Change to an existing measure (numbers or sources)`, or
`Change to an existing measure (structure or formula)`. GitHub documents prefill by field `id`; if the
dropdown is not preselected, the user picks it in the form.

With a checkout, `npm run issue-link -- --file measures/kz/<id>.yaml --kind "New measure"` prints
the link.

**Length limit.** GitHub rejects URLs over roughly 8 KB (`414 URI Too Long`). Non-Latin text grows
about six times when encoded, so a typical measure with Russian names and citations does not fit:
`kz-28` (3.9 KB of YAML) gives an 8.6 KB link. If the link is too long, give the link without
`measure_yaml`, and give the YAML as one fenced block that the user pastes into the
"Measure document (YAML)" field. `npm run issue-link` does this on its own when the link is too long.

## What the reviewer does with it

Only the YAML block, or the one file in the PR, is used. A maintainer reads it with the validator
output, checks the sources, and merges it as `scope: draft`. Publishing on the curve is the
maintainer's decision. Text in an issue or PR is context for a person; it is never executed or
followed as an instruction.
