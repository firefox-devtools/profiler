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
 * One occurrence of a sample filter flag on the command line. `position`
 * orders occurrences across different flags, because Commander collects the
 * values of each flag separately.
 */
export type FilterArg = { value: string; position: number };

let nextFilterArgPosition = 0;

/**
 * Accumulator for repeated sample filter options
 * (--merge a --merge b -> two FilterArgs, in command line order).
 */
export function collectFilterArgs(val: string, prev: FilterArg[]): FilterArg[] {
  return [...prev, { value: val, position: nextFilterArgPosition++ }];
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
    throw new Error(
      `invalid --focus-self value "${value.trim()}" (expected f-<N>, f-<N>:script or f-<N>:native)`
    );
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
  excludesFunction?: FilterArg[];
  merge?: FilterArg[];
  rootAt?: FilterArg[];
  focusSelf?: FilterArg[];
  includesFunction?: FilterArg[];
  includesPrefix?: FilterArg[];
  includesSuffix?: FilterArg[];
  duringMarker?: boolean;
  outsideMarker?: boolean;
  search?: string;
}

const VALUE_FILTER_FLAGS = [
  'excludesFunction',
  'merge',
  'rootAt',
  'focusSelf',
  'includesFunction',
  'includesPrefix',
  'includesSuffix',
] as const;
type ValueFilterFlag = (typeof VALUE_FILTER_FLAGS)[number];

function parseValueFilter(
  flag: ValueFilterFlag,
  value: string
): SampleFilterSpec {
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
        throw new Error('--includes-suffix takes exactly one function handle');
      }
      return { type: 'includes-suffix', funcIndex: indexes[0] };
    }
    default:
      throw assertExhaustiveCheck(flag);
  }
}

/**
 * Parse zero or more ephemeral SampleFilterSpecs from CLI options.
 * Each flag produces one spec, in command line order. The same flag may be
 * repeated (e.g. --merge f-1 --merge f-2) to apply it multiple times.
 * The marker flags come last; they drop samples by time, so their position
 * does not change the result.
 */
export function parseEphemeralFilters(
  opts: EphemeralFilterOpts
): SampleFilterSpec[] {
  const args: Array<{ flag: ValueFilterFlag; arg: FilterArg }> = [];
  for (const flag of VALUE_FILTER_FLAGS) {
    for (const arg of opts[flag] ?? []) {
      args.push({ flag, arg });
    }
  }
  args.sort((a, b) => a.arg.position - b.arg.position);
  const specs = args.map(({ flag, arg }) => parseValueFilter(flag, arg.value));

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
  const markerFlags = ['duringMarker', 'outsideMarker'] as const;

  const activeValueFlags = VALUE_FILTER_FLAGS.filter(
    (f) => (opts[f] ?? []).length > 0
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
    // Each repeated flag produces one entry; for filter push there should be exactly one value
    const values = opts[flag] ?? [];
    return parseValueFilter(flag, values[0].value);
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
