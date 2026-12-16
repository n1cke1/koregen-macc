// SPDX-License-Identifier: MIT
// Validate the measure YAML of a "Measure proposal" issue and write the bot comment.
//
//   tsx scripts/issue-validate.ts [--event <event.json>] [--out <comment.md>]
//
// Reads the issue from the GitHub event JSON (default: $GITHUB_EVENT_PATH), never from the
// command line or the workflow text: the issue body is untrusted. Extracts the fenced YAML block of
// the `measure_yaml` field, caps its size, parses it, writes it to a temporary file and runs
// `scripts/validate.ts --file` on it. Writes the comment (Markdown) to --out or stdout and, under
// GitHub Actions, `verdict=pass|fail` to $GITHUB_OUTPUT.
// Exit code: 0 pass, 1 fail, 2 the script itself could not run.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { extractMeasureYaml, formatComment, type Verdict } from './issue-lib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

function run(body: string | null | undefined): Verdict {
  const commit = process.env.GITHUB_SHA;
  const got = extractMeasureYaml(body);
  if (!got.ok) return { pass: false, summary: got.reason, output: got.reason, commit };
  let doc: unknown;
  try {
    doc = parse(got.yaml, { maxAliasCount: 50 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { pass: false, summary: 'The YAML block does not parse.', output: msg, commit };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { pass: false, summary: 'The YAML block is not a measure document (expected a mapping with `id`, `scope`, …).', output: `parsed as ${Array.isArray(doc) ? 'a list' : typeof doc}`, commit };
  }
  const dir = mkdtempSync(join(tmpdir(), 'macc-issue-'));
  const file = join(dir, 'measure.yaml');
  try {
    writeFileSync(file, got.yaml);
    const r = spawnSync(process.execPath, ['--import', 'tsx', join(ROOT, 'scripts/validate.ts'), '--file', file], {
      cwd: ROOT, encoding: 'utf8', timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
    });
    const output = `${r.stdout ?? ''}${r.stderr ?? ''}`.split(file).join('measure.yaml').trim()
      || (r.error ? `validator did not run: ${r.error.message}` : '(no output)');
    const pass = r.status === 0;
    const summary = pass
      ? 'The measure document passes the validator. A maintainer reviews it before it is committed as `scope: draft`.'
      : r.status === null
        ? 'The validator did not finish (timeout or crash).'
        : 'The measure document does not pass the validator. Fix the errors below and edit the issue.';
    return { pass, summary, output, commit };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  const eventPath = arg('event') ?? process.env.GITHUB_EVENT_PATH;
  if (!eventPath) throw new Error('no event file: pass --event <path> or set GITHUB_EVENT_PATH');
  const event = JSON.parse(readFileSync(eventPath, 'utf8')) as { issue?: { body?: string | null } };
  if (!event.issue) throw new Error('the event has no issue');
  const v = run(event.issue.body);
  const comment = formatComment(v);
  const out = arg('out');
  if (out) writeFileSync(out, comment);
  else process.stdout.write(comment);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `verdict=${v.pass ? 'pass' : 'fail'}\n`);
  process.exit(v.pass ? 0 : 1);
} catch (e) {
  console.error(`issue-validate: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}
