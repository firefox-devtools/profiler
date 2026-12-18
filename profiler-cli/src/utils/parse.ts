/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Shared argument parsing utilities for profiler-cli commands.
 */

import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import { parseImplementationName } from 'firefox-profiler/profile-query/filter-stack';
import type { SampleFilterSpec } from '../protocol';

/**
 * Accumulator for Commander repeated options (--flag a --flag b -> ['a', 'b']).
 */
export function collectStrings(val: string, prev: string[]): string[] {
  return [...prev, val];
}

/**
 * Parse a comma-separated list of function handles (e.g. "f-1,f-2") into numeric indexes.
 */
export function parseFuncList(value: string): number[] {
  return value.split(',').map((s) => {
    const m = /^f-(\d+)$/.exec(s.trim());
    if (!m) {
      throw new Error(`invalid function handle "${s.trim()}" (expected f-<N>)`);
    }
    return parseInt(m[1], 10);
  });
}

/**
 * Parse a `--focus-self` value: a function handle with an optional
 * implementation suffix, e.g. "f-12" or "f-12:script".
 */
export function parseFocusSelf(value: string): SampleFilterSpec {
  const m = /^f-(\d+)(?::(\w+))?$/.exec(value.trim());
  const implementation = m ? parseImplementationName(m[2] ?? 'combined') : null;
  if (!m || implementation === null) {
    console.error(
      `Error: invalid --focus-self value "${value.trim()}" (expected f-<N>, f-<N>:script or f-<N>:native)`
    );
    process.exit(1);
  }
  return {
    type: 'focus-self',
    funcIndex: parseInt(m[1], 10),
    implementation,
  };
}

/**
 * Parse a `--limit`-style flag. Returns `undefined` for `0` and for an omitted
 * value, which downstream consumers treat as "no limit".
 */
export function parseLimitArg(
  flagName: string,
  value: string | undefined
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const v = parseInt(value, 10);
  if (isNaN(v) || v < 0) {
    throw new Error(
      `${flagName} must be a non-negative integer (0 = no limit)`
    );
  }
  return v === 0 ? undefined : v;
}

/**
 * Options bag produced by Commander for commands that support ephemeral sample filters.
 * Keys are camelCase because Commander normalises hyphenated option names.
 */
export interface EphemeralFilterOpts {
  excludesFunction?: string[];
  merge?: string[];
  rootAt?: string[];
  focusSelf?: string[];
  includesFunction?: string[];
  includesPrefix?: string[];
  includesSuffix?: string[];
  duringMarker?: boolean;
  outsideMarker?: boolean;
  search?: string;
}

/**
 * Parse zero or more ephemeral SampleFilterSpecs from CLI options.
 * Multiple flags are collected in order; each produces one spec.
 * The same flag may be repeated (e.g. --merge f-1 --merge f-2) to apply it multiple times.
 */
export function parseEphemeralFilters(
  opts: EphemeralFilterOpts
): SampleFilterSpec[] {
  const specs: SampleFilterSpec[] = [];

  for (const v of opts.excludesFunction ?? []) {
    specs.push({ type: 'excludes-function', funcIndexes: parseFuncList(v) });
  }
  for (const v of opts.merge ?? []) {
    specs.push({ type: 'merge', funcIndexes: parseFuncList(v) });
  }
  for (const v of opts.rootAt ?? []) {
    const indexes = parseFuncList(v);
    if (indexes.length !== 1) {
      throw new Error('--root-at takes exactly one function handle');
    }
    specs.push({ type: 'root-at', funcIndex: indexes[0] });
  }
  for (const v of opts.focusSelf ?? []) {
    specs.push(parseFocusSelf(v));
  }
  for (const v of opts.includesFunction ?? []) {
    specs.push({ type: 'includes-function', funcIndexes: parseFuncList(v) });
  }
  for (const v of opts.includesPrefix ?? []) {
    specs.push({ type: 'includes-prefix', funcIndexes: parseFuncList(v) });
  }
  for (const v of opts.includesSuffix ?? []) {
    const indexes = parseFuncList(v);
    if (indexes.length !== 1) {
      throw new Error('--includes-suffix takes exactly one function handle');
    }
    specs.push({ type: 'includes-suffix', funcIndex: indexes[0] });
  }
  if (opts.duringMarker === true) {
    if (!opts.search) {
      throw new Error('--during-marker requires --search <text>');
    }
    specs.push({ type: 'during-marker', searchString: opts.search });
  }
  if (opts.outsideMarker === true) {
    if (!opts.search) {
      throw new Error('--outside-marker requires --search <text>');
    }
    specs.push({ type: 'outside-marker', searchString: opts.search });
  }

  return specs;
}

/**
 * Parse exactly one SampleFilterSpec from CLI options for `profiler-cli filter push`.
 * Exactly one filter flag must be provided.
 */
export function parseFilterSpec(opts: EphemeralFilterOpts): SampleFilterSpec {
  const valueFlags = [
    'excludesFunction',
    'merge',
    'rootAt',
    'focusSelf',
    'includesFunction',
    'includesPrefix',
    'includesSuffix',
  ] as const;
  const markerFlags = ['duringMarker', 'outsideMarker'] as const;

  const activeValueFlags = valueFlags.filter(
    (f) => opts[f] !== undefined && (opts[f] as string[]).length > 0
  );
  const activeMarkerFlags = markerFlags.filter((f) => opts[f] === true);
  const totalActive = activeValueFlags.length + activeMarkerFlags.length;

  if (totalActive === 0) {
    const allFlags = [
      '--excludes-function',
      '--merge',
      '--root-at',
      '--focus-self',
      '--includes-function',
      '--includes-prefix',
      '--includes-suffix',
      '--during-marker',
      '--outside-marker',
    ];
    throw new Error('filter push requires one of: ' + allFlags.join(', '));
  }
  if (totalActive > 1) {
    throw new Error('filter push accepts only one filter flag per push');
  }

  if (activeValueFlags.length > 0) {
    const flag = activeValueFlags[0];
    const values = opts[flag] as string[];
    // Each repeated flag produces one entry; for filter push there should be exactly one value
    const value = values[0];

    switch (flag) {
      case 'excludesFunction':
        return { type: 'excludes-function', funcIndexes: parseFuncList(value) };
      case 'merge':
        return { type: 'merge', funcIndexes: parseFuncList(value) };
      case 'rootAt': {
        const indexes = parseFuncList(value);
        if (indexes.length !== 1) {
          throw new Error('--root-at takes exactly one function handle');
        }
        return { type: 'root-at', funcIndex: indexes[0] };
      }
      case 'focusSelf':
        return parseFocusSelf(value);
      case 'includesFunction':
        return { type: 'includes-function', funcIndexes: parseFuncList(value) };
      case 'includesPrefix':
        return { type: 'includes-prefix', funcIndexes: parseFuncList(value) };
      case 'includesSuffix': {
        const indexes = parseFuncList(value);
        if (indexes.length !== 1) {
          throw new Error(
            '--includes-suffix takes exactly one function handle'
          );
        }
        return { type: 'includes-suffix', funcIndex: indexes[0] };
      }
      default:
        throw assertExhaustiveCheck(flag);
    }
  }

  // Marker flags
  if (opts.duringMarker === true) {
    if (!opts.search) {
      throw new Error('--during-marker requires --search <text>');
    }
    return { type: 'during-marker', searchString: opts.search };
  }
  if (opts.outsideMarker === true) {
    if (!opts.search) {
      throw new Error('--outside-marker requires --search <text>');
    }
    return { type: 'outside-marker', searchString: opts.search };
  }

  // Should not be reachable.
  throw new Error('no valid filter flag found');
}
