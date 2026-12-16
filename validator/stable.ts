// SPDX-License-Identifier: MIT
// Key-sorted JSON + sha256 — the hashing macc-online uses for `inputsSha256` / `modelVersion`
// (scripts/model-version.ts there). Kept identical so an export can be checked against
// fingerprint.json.
import { createHash } from 'node:crypto';

export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
