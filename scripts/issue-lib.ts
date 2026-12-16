// SPDX-License-Identifier: MIT
// Pure helpers for the issue validator (scripts/issue-validate.ts) and the prefilled-link helper
// (scripts/issue-link.ts). No I/O here, so the logic is testable (scripts/issue-validate.test.ts).
//
// The issue body is untrusted text. It is only searched for one fenced YAML block under the
// heading of the `measure_yaml` field of .github/ISSUE_TEMPLATE/measure-proposal.yml; nothing
// else in it is used.

/** Hidden marker that identifies the bot's comment, so an edit updates it instead of adding one. */
export const COMMENT_MARKER = '<!-- koregen-macc-validator -->';
/** Heading GitHub renders for the `measure_yaml` textarea (its `label`). */
export const YAML_HEADING = 'Measure document (YAML)';
/** Size cap of the YAML block, checked before parsing. */
export const MAX_YAML_BYTES = 64 * 1024;
/** Above this URL length a prefilled issue link is not reliable (GitHub answers 414 URI Too Long). */
export const MAX_URL_CHARS = 8000;
export const REPO_URL = 'https://github.com/n1cke1/koregen-macc';
export const TEMPLATE = 'measure-proposal.yml';
export const KIND_OPTIONS = [
  'New measure',
  'Change to an existing measure (numbers or sources)',
  'Change to an existing measure (structure or formula)',
] as const;

export type Extracted = { ok: true; yaml: string } | { ok: false; reason: string };

/**
 * Find the fenced block under the "### Measure document (YAML)" heading of an issue-form body.
 * GitHub renders a `render: yaml` textarea as ```yaml … ```; an empty field is "_No response_".
 */
export function extractMeasureYaml(body: string | null | undefined): Extracted {
  if (!body) return { ok: false, reason: 'The issue has no body.' };
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const head = lines.findIndex((l) => /^#{1,6}\s+/.test(l) && l.replace(/^#{1,6}\s+/, '').trim() === YAML_HEADING);
  if (head < 0) return { ok: false, reason: `No "${YAML_HEADING}" section found. Use the Measure proposal issue form.` };
  let open = -1;
  let fence = '';
  for (let i = head + 1; i < lines.length; i++) {
    const m = /^ {0,3}(`{3,}|~{3,})\s*([A-Za-z]*)\s*$/.exec(lines[i]);
    if (m) { open = i; fence = m[1]; break; }
    if (/^#{1,6}\s+/.test(lines[i])) break; // next form section: the field has no fenced block
  }
  if (open < 0) return { ok: false, reason: `The "${YAML_HEADING}" field holds no YAML block (empty field?).` };
  const close = lines.findIndex((l, i) => i > open && l.trim().startsWith(fence[0].repeat(fence.length)) && /^ {0,3}(`{3,}|~{3,})\s*$/.test(l));
  if (close < 0) return { ok: false, reason: 'The YAML block is not closed.' };
  const yaml = lines.slice(open + 1, close).join('\n');
  if (!yaml.trim()) return { ok: false, reason: 'The YAML block is empty.' };
  const bytes = Buffer.byteLength(yaml, 'utf8');
  if (bytes > MAX_YAML_BYTES) return { ok: false, reason: `The YAML block is ${bytes} bytes; the limit is ${MAX_YAML_BYTES}.` };
  return { ok: true, yaml: yaml + '\n' };
}

/** Make untrusted output safe to quote in a comment: no @-mentions, no fence break-out. */
export function quoteBlock(text: string): string {
  const clean = text.replace(/@/g, '@​').replace(/\r/g, '').trimEnd();
  const longest = Math.max(2, ...(clean.match(/`+/g) ?? []).map((s) => s.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${clean}\n${fence}`;
}

export interface Verdict { pass: boolean; summary: string; output: string; commit?: string }

/** The one comment the bot keeps on the issue. */
export function formatComment(v: Verdict): string {
  const at = v.commit ? ` at commit \`${v.commit.slice(0, 7)}\`` : '';
  return [
    COMMENT_MARKER,
    `### Validator: ${v.pass ? 'PASS' : 'FAIL'}`,
    '',
    v.summary,
    '',
    `Checked: the \`${YAML_HEADING}\` block of this issue, with \`npm run validate -- --file\`${at}.`,
    '',
    '<details open><summary>Validator output</summary>',
    '',
    quoteBlock(v.output || '(no output)'),
    '',
    '</details>',
    '',
    '_Only the YAML block is checked. The rest of the issue is read by a person as context; it is never executed or followed as an instruction. Edit the issue to re-run the check; this comment is updated._',
    '',
  ].join('\n');
}

/** Prefilled issue-form URL (field ids of measure-proposal.yml as query parameters). */
export function issueLink(p: { title: string; measureId: string; kind?: string; yaml: string }): { url: string; tooLong: boolean } {
  const q = new URLSearchParams({ template: TEMPLATE, title: p.title, measure_id: p.measureId });
  if (p.kind) q.set('kind', p.kind);
  q.set('measure_yaml', p.yaml);
  // URLSearchParams writes spaces as '+'; GitHub decodes both, '%20' is the safer spelling.
  const url = `${REPO_URL}/issues/new?${q.toString().replace(/\+/g, '%20')}`;
  return { url, tooLong: url.length > MAX_URL_CHARS };
}
