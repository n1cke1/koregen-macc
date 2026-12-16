// SPDX-License-Identifier: MIT
// Copy the validator modules from a macc-online checkout into validator/.
//
//   npx tsx scripts/copy-validator.ts --from /path/to/macc-online      (or: npm run copy-validator -- --from …)
//
// The validator code is written in macc-online `src/lib/measure/` (it also drives the curve UI there)
// and reaches this repo only through this script. It writes validator/ and nothing else: measures/
// and library/ are edited here — this repo is their source.
//
// The copy refuses a module that imports outside src/lib/measure (extend the list instead) or uses
// HyperFormula (the validator stays MIT), and a dirty macc-online tree unless --allow-dirty.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name: string, dflt?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const FROM = resolve(arg('from') ?? process.env.MACC_ONLINE_DIR ?? join(ROOT, '..', 'macc-online'));
const fail = (msg: string): never => { console.error(`copy-validator: ${msg}`); process.exit(1); };

if (!existsSync(join(FROM, 'src/lib/measure'))) fail(`no macc-online checkout at ${FROM} (pass --from)`);
const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: FROM, encoding: 'utf8' }).trim();
const sourceSha = git('rev-parse HEAD');
const dirty = git('status --porcelain -- src/lib/measure data/measure.schema.json data/schema.ts') !== '';
if (dirty && !process.argv.includes('--allow-dirty')) fail('macc-online has uncommitted changes in src/lib/measure or data/ schema files (pass --allow-dirty to copy anyway)');

const VALIDATOR_FILES = [
  'ast.ts', 'bridges.ts', 'compute.ts', 'dimension-check.ts', 'dimensions.ts', 'eval.ts', 'guardrails.ts',
  'hygiene.ts', 'ingest.ts', 'measure-validator.generated.ts', 'schema.ts', 'templates.ts', 'validate.ts',
];
const vDir = join(ROOT, 'validator');
const srcHeader = (rel: string) =>
  `// SPDX-License-Identifier: MIT\n// Copied from macc-online ${rel} @ ${sourceSha.slice(0, 12)} by scripts/copy-validator.ts — edit there, not here.\n`;
for (const f of VALIDATOR_FILES) {
  const rel = `src/lib/measure/${f}`;
  const body = readFileSync(join(FROM, rel), 'utf8').replace(/from '@data\/schema'/g, "from './data-schema'");
  if (/from '(@\/|\.\.\/)/.test(body)) fail(`${rel} imports outside src/lib/measure — extend the copy list`);
  if (/hyperformula/i.test(body.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, ''))) fail(`${rel} uses HyperFormula — the validator must stay HF-free (MIT)`);
  writeFileSync(join(vDir, f), srcHeader(rel) + body);
}
writeFileSync(join(vDir, 'data-schema.ts'), srcHeader('data/schema.ts') + readFileSync(join(FROM, 'data/schema.ts'), 'utf8'));
writeFileSync(join(vDir, 'measure.schema.json'), readFileSync(join(FROM, 'data/measure.schema.json'), 'utf8'));
console.log(`copied ${VALIDATOR_FILES.length} validator modules + data-schema.ts + measure.schema.json from macc-online@${sourceSha.slice(0, 12)}${dirty ? ' (dirty tree)' : ''}`);
