// SPDX-License-Identifier: MIT
// Route check of `see_also` links (W4c): every `{site: koregen, path}` must be a page of the PUBLIC
// Koregen site (koregen-energy.com), i.e. a route on Koregen `main` built by the public contour.
//
// Koregen is read ONLY through `git ls-tree main` (published routes), never the working tree and
// never another branch: a link to a page that waits for promotion fails until it is on main.
// The public build sees `page.jsx` / `page.js` only (Koregen site/next.config.mjs pageExtensions);
// `page.internal.jsx` is lock-only, `page.showcase.jsx` / `page.ru.jsx` are not on every locale —
// a link to them fails with the reason. Dynamic segments (`[slug]`) are not accepted: a link must
// name one concrete static page.
//
// Without a Koregen checkout (the GitHub Action, the MCP Worker) the check is skipped with a note;
// the format gate (schema: site enum, path pattern) still runs there.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Measure } from '../validator/schema';

export const KOREGEN_REF = 'main';

export interface RouteIndex { dir: string; commit: string; files: Set<string> }

/** Published Koregen page files on main, or null when no checkout is available. */
export function loadKoregenRoutes(dir = process.env.KOREGEN_DIR ?? '/opt/energy-platform'): RouteIndex | null {
  const d = resolve(dir);
  if (!existsSync(join(d, '.git'))) return null;
  const git = (args: string[]) => execFileSync('git', ['-C', d, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  const commit = git(['rev-parse', `${KOREGEN_REF}^{commit}`]).trim();
  const files = new Set(git(['ls-tree', '-r', '--name-only', KOREGEN_REF, 'site/app']).split('\n').filter(Boolean));
  return { dir: d, commit, files };
}

const PUBLIC = ['page.jsx', 'page.js'];
const NOT_PUBLIC: Record<string, string> = {
  'page.internal.jsx': 'an internal page (koregen-lock only, not on koregen-energy.com)',
  'page.showcase.jsx': 'a /data showcase page (Russian build only, no /en twin)',
  'page.ru.jsx': 'a Russian-only page (no /en twin)',
};

/** Errors for one measure's links (empty = all good). */
export function checkSeeAlso(m: Measure, routes: RouteIndex): string[] {
  const errs: string[] = [];
  const seen = new Set<string>();
  for (const [i, l] of (m.see_also ?? []).entries()) {
    const at = `see_also[${i}] ${l?.site}:${l?.path}`;
    if (l?.site !== 'koregen') { errs.push(`${at}: unknown site`); continue; }
    if (seen.has(l.path)) errs.push(`${at}: duplicate link`);
    seen.add(l.path);
    if (typeof l.path !== 'string' || !/^(\/[a-z0-9]+(-[a-z0-9]+)*)+$/.test(l.path)) { errs.push(`${at}: path must look like '/briefs/cbam'`); continue; }
    const base = `site/app${l.path}/`;
    if (PUBLIC.some((f) => routes.files.has(base + f))) continue;
    const other = Object.keys(NOT_PUBLIC).find((f) => routes.files.has(base + f));
    errs.push(other
      ? `${at}: is ${NOT_PUBLIC[other]} — link only to public pages`
      : `${at}: no such page on Koregen ${KOREGEN_REF}@${routes.commit.slice(0, 12)} (looked for ${base}page.jsx)`);
  }
  return errs;
}
