/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { MarkerIndex, ThreadIndex } from 'firefox-profiler/types';

/**
 * Represents a marker identified by its thread(s) and marker index.
 */
export type MarkerId = {
  threadIndexes: Set<ThreadIndex>;
  markerIndex: MarkerIndex;
};

/**
 * A handle like "m-3-42" always refers to marker index 42 in the full marker
 * list of thread 3. Each thread has its own marker list, so the thread index is
 * part of the handle. Markers listed from a merged thread selection index into
 * the merged list, and get a handle like "m-0+2-42". The thread indexes are
 * joined with "+" because "," already separates handles in a list.
 */
export function getMarkerHandle(
  threadIndexes: Set<ThreadIndex>,
  markerIndex: MarkerIndex
): string {
  const threads = [...threadIndexes].sort((a, b) => a - b).join('+');
  return `m-${threads}-${markerIndex}`;
}

/**
 * Hands out marker handles to the code that lists markers. Handles no longer
 * depend on what was listed before, so this holds no state.
 */
export class MarkerMap {
  handleForMarker(
    threadIndexes: Set<ThreadIndex>,
    markerIndex: MarkerIndex
  ): string {
    return getMarkerHandle(threadIndexes, markerIndex);
  }
}

/** Matches a single marker handle, e.g. "m-3-42" or "m-0+2-42". */
const MARKER_HANDLE_RE = /^m-(\d+(?:\+\d+)*)-(\d+)$/;

/**
 * Matches an inclusive marker handle range within one thread selection, e.g.
 * "m-3-42..m-3-45" or "m-3-42..45".
 */
const MARKER_RANGE_RE =
  /^m-(\d+(?:\+\d+)*)-(\d+)\.\.(?:m-(\d+(?:\+\d+)*)-)?(\d+)$/;

/**
 * Parse a marker handle and validate its thread indexes against the profile's
 * thread count. Use resolveMarkerHandle to also check that the marker exists.
 */
export function parseMarkerHandle(
  markerHandle: string,
  threadCount: number
): MarkerId {
  const match = MARKER_HANDLE_RE.exec(markerHandle);
  if (match === null) {
    throw new Error(`Unknown marker ${markerHandle}`);
  }

  const threadIndexes = new Set(match[1].split('+').map(Number));
  const markerIndex = Number(match[2]);
  // Reject other spellings, so that each marker has exactly one handle.
  if (getMarkerHandle(threadIndexes, markerIndex) !== markerHandle) {
    throw new Error(`Unknown marker ${markerHandle}`);
  }
  for (const threadIndex of threadIndexes) {
    if (threadIndex >= threadCount) {
      throw new Error(`Unknown marker ${markerHandle}`);
    }
  }

  return { threadIndexes, markerIndex };
}

/** A range wider than this is rejected as a probable typo. */
export const MAX_MARKER_RANGE_SIZE = 256;

/**
 * Expand marker handle specs ("m-3-42", "m-3-42..m-3-45", "m-3-1,m-3-3..5")
 * into a flat list of handles, dropping duplicates. A range stays within one
 * thread selection and expands numerically over its marker indexes.
 */
export function expandMarkerHandleSpecs(specs: string[]): string[] {
  const handles: string[] = [];
  const seen = new Set<string>();
  const push = (handle: string) => {
    if (!seen.has(handle)) {
      seen.add(handle);
      handles.push(handle);
    }
  };

  for (const rawSpec of specs) {
    for (const spec of rawSpec.split(',')) {
      const trimmed = spec.trim();
      if (trimmed === '') {
        continue;
      }

      const range = MARKER_RANGE_RE.exec(trimmed);
      if (range) {
        const [, threads, startString, endThreads, endString] = range;
        if (endThreads !== undefined && endThreads !== threads) {
          throw new Error(
            `Invalid marker range ${trimmed}: start and end must be on the same thread`
          );
        }
        const start = parseInt(startString, 10);
        const end = parseInt(endString, 10);
        // Past 2^53 `id++` stops making progress, so the expansion loop below
        // would never reach `end`.
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
          throw new Error(
            `Invalid marker range ${trimmed}: handle numbers are too large`
          );
        }
        if (end < start) {
          throw new Error(
            `Invalid marker range ${trimmed}: end m-${threads}-${end} is before start m-${threads}-${start}`
          );
        }
        const size = end - start + 1;
        if (size > MAX_MARKER_RANGE_SIZE) {
          throw new Error(
            `Marker range ${trimmed} covers ${size} handles, more than the ` +
              `maximum of ${MAX_MARKER_RANGE_SIZE}. Narrow the range, or pass ` +
              `the handles you want individually.`
          );
        }
        for (let id = start; id <= end; id++) {
          push(`m-${threads}-${id}`);
        }
        continue;
      }

      if (MARKER_HANDLE_RE.test(trimmed)) {
        push(trimmed);
        continue;
      }

      throw new Error(
        `Invalid marker handle ${trimmed}: expected a handle like m-3-42 or a range like m-3-42..m-3-45`
      );
    }
  }

  return handles;
}
