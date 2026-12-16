// SPDX-License-Identifier: MIT
// Print a prefilled "Measure proposal" issue link for a measure file.
//
//   npm run issue-link -- --file my-measure.yaml [--kind "New measure"] [--title "..."]
//
// The link fills the form fields by their ids (measure_id, kind, measure_yaml). Opening it only
// shows the form; nothing is submitted. Links longer than ~8000 characters fail on GitHub
// (414 URI Too Long): then the script prints a short link without the YAML, and you paste the
// YAML into the form by hand.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { KIND_OPTIONS, MAX_URL_CHARS, issueLink } from './issue-lib';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const file = arg('file');
if (!file) { console.error('usage: npm run issue-link -- --file <measure.yaml> [--kind <option>] [--title <title>]'); process.exit(2); }
const yaml = readFileSync(file, 'utf8');
const doc = parse(yaml) as { id?: string; name?: { en?: string } } | null;
const kind = arg('kind') ?? KIND_OPTIONS[0];
if (!(KIND_OPTIONS as readonly string[]).includes(kind)) { console.error(`--kind must be one of: ${KIND_OPTIONS.join(' | ')}`); process.exit(2); }
const measureId = kind === KIND_OPTIONS[0] ? 'new' : String(doc?.id ?? 'new');
const title = arg('title') ?? `[measure] ${doc?.id ?? 'new'} — ${doc?.name?.en ?? 'proposal'}`;
const full = issueLink({ title, measureId, kind, yaml });
if (!full.tooLong) {
  console.log(full.url);
} else {
  const short = issueLink({ title, measureId, kind, yaml: '' });
  console.error(`The full link is ${full.url.length} characters (limit ~${MAX_URL_CHARS}). Open this link and paste the YAML of ${file} into "Measure document (YAML)":`);
  console.log(short.url);
}
