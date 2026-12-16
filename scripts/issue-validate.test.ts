// SPDX-License-Identifier: MIT
// Tests of the issue validator: `npm test` (or `npm run test:issue`).
// Fixtures: scripts/fixtures/issue/. The valid issue body is built from measures/kz/kz-28.yaml, so
// it follows the tree; the broken one is the same measure with an unknown `mechanism`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMENT_MARKER, MAX_YAML_BYTES, extractMeasureYaml, formatComment, issueLink, quoteBlock } from './issue-lib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'scripts/fixtures/issue');
const kz28 = readFileSync(join(ROOT, 'measures/kz/kz-28.yaml'), 'utf8').trimEnd();
const formBody = (id: string, yaml: string) =>
  readFileSync(join(FIX, 'form-body.template.md'), 'utf8').replace('{{MEASURE_ID}}', id).replace('{{MEASURE_YAML}}', () => yaml);

const bodies = {
  valid: formBody('kz-28', kz28),
  broken: formBody('kz-28', kz28.replace(/^mechanism: reduction$/m, 'mechanism: teleport')),
  invalidYaml: readFileSync(join(FIX, 'invalid-yaml.md'), 'utf8'),
  missing: readFileSync(join(FIX, 'missing-block.md'), 'utf8'),
  oversize: formBody('new', `id: kz-99\n# ${'x'.repeat(MAX_YAML_BYTES)}`),
};

/** Run scripts/issue-validate.ts on an issues event with this body, as the workflow does. */
function runIssue(body: string): { status: number | null; comment: string; stderr: string } {
  const dir = mkdtempSync(join(tmpdir(), 'macc-issue-test-'));
  try {
    const event = join(dir, 'event.json');
    const out = join(dir, 'comment.md');
    writeFileSync(event, JSON.stringify({ action: 'opened', issue: { number: 1, body, labels: [{ name: 'proposal' }] } }));
    const env = { ...process.env };
    delete env.GITHUB_OUTPUT;
    const r = spawnSync(process.execPath, ['--import', 'tsx', join(ROOT, 'scripts/issue-validate.ts'), '--event', event, '--out', out], { cwd: ROOT, encoding: 'utf8', env });
    let comment = '';
    try { comment = readFileSync(out, 'utf8'); } catch { /* no comment written */ }
    return { status: r.status, comment, stderr: r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('extract: takes the block under the YAML heading, not a later one', () => {
  const got = extractMeasureYaml(bodies.valid);
  assert.ok(got.ok);
  assert.equal(got.yaml, kz28 + '\n');
});

test('extract: CRLF bodies', () => {
  const got = extractMeasureYaml(bodies.valid.replace(/\n/g, '\r\n'));
  assert.ok(got.ok);
  assert.equal(got.yaml, kz28 + '\n');
});

test('extract: missing block, no heading, unclosed block, oversize', () => {
  const miss = extractMeasureYaml(bodies.missing);
  assert.ok(!miss.ok && /holds no YAML block/.test(miss.reason));
  const none = extractMeasureYaml('Just some text\n```yaml\nid: kz-1\n```\n');
  assert.ok(!none.ok && /No "Measure document \(YAML\)" section/.test(none.reason));
  const open = extractMeasureYaml('### Measure document (YAML)\n\n```yaml\nid: kz-1\n');
  assert.ok(!open.ok && /not closed/.test(open.reason));
  const big = extractMeasureYaml(bodies.oversize);
  assert.ok(!big.ok && new RegExp(`limit is ${MAX_YAML_BYTES}`).test(big.reason));
});

test('quoteBlock: no fence break-out, no mentions', () => {
  const q = quoteBlock('a ``` b\n@user');
  assert.ok(q.startsWith('````text\n'));
  assert.ok(q.endsWith('\n````'));
  assert.ok(!/@user/.test(q));
});

test('formatComment carries the marker and the verdict', () => {
  const c = formatComment({ pass: false, summary: 's', output: 'o', commit: 'abcdef0123' });
  assert.ok(c.startsWith(COMMENT_MARKER));
  assert.match(c, /### Validator: FAIL/);
  assert.match(c, /`abcdef0`/);
});

test('issueLink: field ids as query parameters, length flagged', () => {
  const { url, tooLong } = issueLink({ title: '[measure] new — test', measureId: 'new', kind: 'New measure', yaml: 'id: kz-29\nscope: draft\n' });
  const u = new URL(url);
  assert.equal(u.searchParams.get('template'), 'measure-proposal.yml');
  assert.equal(u.searchParams.get('measure_id'), 'new');
  assert.equal(u.searchParams.get('kind'), 'New measure');
  assert.equal(u.searchParams.get('measure_yaml'), 'id: kz-29\nscope: draft\n');
  assert.ok(!url.includes('+'));
  assert.equal(tooLong, false);
  assert.equal(issueLink({ title: 't', measureId: 'kz-28', yaml: kz28 }).tooLong, true); // Cyrillic text grows ~6× when encoded
});

test('end to end: kz-28 passes', () => {
  const r = runIssue(bodies.valid);
  assert.equal(r.status, 0, r.stderr + r.comment);
  assert.match(r.comment, /### Validator: PASS/);
  assert.match(r.comment, /✓ kz-28/);
  assert.ok(!r.comment.includes(tmpdir()), 'temp path leaked into the comment');
});

test('end to end: broken kz-28 fails', () => {
  const r = runIssue(bodies.broken);
  assert.equal(r.status, 1, r.stderr + r.comment);
  assert.match(r.comment, /### Validator: FAIL/);
  assert.match(r.comment, /error: /);
});

test('end to end: invalid YAML fails without running the validator', () => {
  const r = runIssue(bodies.invalidYaml);
  assert.equal(r.status, 1, r.stderr + r.comment);
  assert.match(r.comment, /The YAML block does not parse/);
});

test('end to end: missing block fails', () => {
  const r = runIssue(bodies.missing);
  assert.equal(r.status, 1, r.stderr + r.comment);
  assert.match(r.comment, /holds no YAML block/);
});

test('end to end: oversize block fails before parsing', () => {
  const r = runIssue(bodies.oversize);
  assert.equal(r.status, 1, r.stderr + r.comment);
  assert.match(r.comment, /the limit is 65536/);
});
