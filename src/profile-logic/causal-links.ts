/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Causal links between markers.
 *
 * Causal flows are flows that also say why work happened. Marker schema fields
 * with the formats `causal-flow-id` (the trigger), `causal-flow-terminating-id`
 * (the effect, which ends the flow) and `causal-flow-nonterminating-id` (an
 * effect that leaves the flow open, called a shared effect here) express
 * explicit cause/effect links between markers, on any thread of any process.
 * The value of such a field is a 64-bit id, stored as a hex string in the
 * string table (like `flow-id`).
 *
 * This module is pure: it works on plain data (per-thread derived marker
 * arrays, the marker schema list, and a string table) and has no dependency on
 * the Redux store.
 *
 * Pairing rule. For each id X, take every trigger and effect occurrence in the
 * whole profile, ordered by marker start time. On a time tie, triggers sort
 * before shared effects, which sort before (consuming) effects. Keep a list
 * open(X) of triggers:
 *  - trigger: append to open(X).
 *  - effect: its causes are all of open(X), in time order. Then clear open(X).
 *  - shared effect: its causes are all of open(X). Do not clear.
 *  - an effect with an empty open(X) has an unknown cause. It is never paired
 *    with an older, already consumed trigger.
 *  - a plain `terminating-flow-id` field with id X is not an effect, but it
 *    ends the flow: it removes the triggers before it from open(X).
 * The primary cause is the earliest trigger of the list, the others are the
 * alternate causes.
 *
 * Nesting rule (same-thread hop). A trigger at time t on thread T was emitted
 * by the innermost interval marker on T that contains t and carries an effect
 * field. See `findCausalEntry`.
 */

import type { Marker } from 'firefox-profiler/types';
import type {
  MarkerSchema,
  MarkerFormatType,
} from 'firefox-profiler/types/markers';

export type CausalRole = 'trigger' | 'effect' | 'shared-effect';

/**
 * Something that can resolve a string table index to its string: a StringTable
 * or a plain array of strings (the profile's `shared.stringArray`).
 */
export type CausalStringSource =
  | { getString(index: number): string }
  | ReadonlyArray<string>;

/**
 * One causal field of one marker. A marker with several causal fields yields
 * several occurrences.
 */
export type CausalOccurrence = {
  // Position in `CausalGraph.occurrences`.
  occurrenceIndex: number;
  threadIndex: number;
  // Index into the marker array passed for this thread.
  markerIndex: number;
  // The schema field key this occurrence was read from.
  fieldKey: string;
  // The marker's start time. This is the time used for pairing.
  time: number;
  // The marker's end time. null for instant markers. Infinity for incomplete
  // interval markers (that have a start but no end yet).
  end: number | null;
  role: CausalRole;
  // The id, resolved through the string table, so that ids compare as strings.
  id: string;
};

export type CausalCauses =
  | {
      kind: 'known';
      // The earliest open trigger.
      primary: CausalOccurrence;
      // The other open triggers (fan-in), in time order. Empty in the 1:1 case.
      alternates: CausalOccurrence[];
      // The latest shared effect of the id since the primary trigger, if any:
      // the previous step of the flow. The work of this occurrence could not
      // start before that step was done (a timer is not ready to fire until
      // the timer thread has posted it).
      previousStep?: CausalOccurrence;
    }
  | { kind: 'unknown' };

export type CausalEffectLink = {
  effect: CausalOccurrence;
  // Whether the trigger is the primary cause of this effect (as opposed to one
  // of its alternates).
  isPrimary: boolean;
};

export type CausalGraph = {
  // Every causal occurrence, in no particular order. Indexed by
  // `occurrenceIndex`.
  occurrences: CausalOccurrence[];
  // Per thread, the occurrences of that thread sorted by time (ties: by marker
  // index, then by occurrenceIndex).
  occurrencesByThread: CausalOccurrence[][];
  // Indexed by `occurrenceIndex`. For effect and shared-effect occurrences,
  // their resolved causes. undefined for triggers.
  causesByOccurrence: Array<CausalCauses | undefined>;
  // Reverse map. For every trigger occurrence that is the cause of at least one
  // effect, the effects it caused (primary or alternate), in effect time order.
  effectsByTrigger: Map<CausalOccurrence, CausalEffectLink[]>;
  // Per thread, markerIndex -> that marker's occurrences.
  occurrencesByMarker: Array<Map<number, CausalOccurrence[]>>;
  // Per thread, the data structures that findCausalEntry uses.
  entryIndexByThread: ThreadEntryIndex[];
  // Whether any schema has a causal field. When false, the profile is not
  // instrumented for causal links at all.
  hasCausalSchema: boolean;
};

type ThreadEntryIndex = {
  // Effect and shared-effect occurrences of interval markers, sorted by start
  // ascending, and by end descending on ties (outer first).
  intervals: CausalOccurrence[];
  // For each entry of `intervals`, the index of the enclosing interval at the
  // time it started (the nearest previous interval still open), or -1.
  parents: Int32Array;
  // Effect and shared-effect occurrences of instant markers, sorted by time.
  instants: CausalOccurrence[];
};

function roleFromFormat(
  format: MarkerFormatType | undefined
): CausalRole | null {
  switch (format) {
    case 'causal-flow-id':
      return 'trigger';
    case 'causal-flow-terminating-id':
      return 'effect';
    case 'causal-flow-nonterminating-id':
      return 'shared-effect';
    default:
      return null;
  }
}

export function isCausalFormat(format: MarkerFormatType | undefined): boolean {
  return roleFromFormat(format) !== null;
}

// Tie-breaking order at equal times: triggers first, then shared effects (they
// must see the triggers but must not be affected by a consuming effect at the
// same time), then consuming effects.
function roleRank(role: CausalRole): number {
  switch (role) {
    case 'trigger':
      return 0;
    case 'shared-effect':
      return 1;
    default:
      return 2;
  }
}

function compareForPairing(a: CausalOccurrence, b: CausalOccurrence): number {
  return (
    a.time - b.time ||
    roleRank(a.role) - roleRank(b.role) ||
    a.threadIndex - b.threadIndex ||
    a.markerIndex - b.markerIndex ||
    a.occurrenceIndex - b.occurrenceIndex
  );
}

function resolveString(source: CausalStringSource, index: number): string {
  if (Array.isArray(source)) {
    return (source as ReadonlyArray<string>)[index];
  }
  return (source as { getString(index: number): string }).getString(index);
}

/**
 * Compute the causal graph of a profile.
 *
 * @param markersPerThread For each thread, its full derived marker list. The
 *   position of a marker in its array is its `markerIndex`.
 * @param markerSchema The profile's marker schemas (`profile.meta.markerSchema`).
 * @param stringTable The string table used to resolve ids.
 */
export function computeCausalGraph(
  markersPerThread: ReadonlyArray<ReadonlyArray<Marker>>,
  markerSchema: ReadonlyArray<MarkerSchema>,
  stringTable: CausalStringSource
): CausalGraph {
  // Schema name -> its causal fields.
  const causalFieldsBySchema = new Map<
    string,
    Array<{ key: string; role: CausalRole }>
  >();
  // Schema name -> the keys of its plain terminating flow fields.
  const terminatorKeysBySchema = new Map<string, string[]>();
  for (const schema of markerSchema) {
    let fields: Array<{ key: string; role: CausalRole }> | undefined;
    for (const field of schema.fields) {
      if (field.format === 'terminating-flow-id') {
        const keys = terminatorKeysBySchema.get(schema.name);
        if (keys === undefined) {
          terminatorKeysBySchema.set(schema.name, [field.key]);
        } else {
          keys.push(field.key);
        }
        continue;
      }
      const role = roleFromFormat(field.format);
      if (role !== null) {
        if (fields === undefined) {
          fields = [];
        }
        fields.push({ key: field.key, role });
      }
    }
    if (fields !== undefined) {
      causalFieldsBySchema.set(schema.name, fields);
    }
  }

  const occurrences: CausalOccurrence[] = [];
  const occurrencesByThread: CausalOccurrence[][] = [];
  const occurrencesByMarker: Array<Map<number, CausalOccurrence[]>> = [];
  const byId = new Map<string, CausalOccurrence[]>();
  // Id -> the times of the plain terminating flow markers with that id.
  const terminatorTimesById = new Map<string, number[]>();

  for (
    let threadIndex = 0;
    threadIndex < markersPerThread.length;
    threadIndex++
  ) {
    const markers = markersPerThread[threadIndex];
    const threadOccurrences: CausalOccurrence[] = [];
    const threadByMarker = new Map<number, CausalOccurrence[]>();
    if (causalFieldsBySchema.size !== 0) {
      for (let markerIndex = 0; markerIndex < markers.length; markerIndex++) {
        const marker = markers[markerIndex];
        const data = marker.data;
        if (!data) {
          continue;
        }
        const terminatorKeys = terminatorKeysBySchema.get(data.type);
        if (terminatorKeys !== undefined) {
          for (const key of terminatorKeys) {
            const value = (data as Record<string, unknown>)[key];
            if (typeof value !== 'number') {
              continue;
            }
            const id = resolveString(stringTable, value);
            const times = terminatorTimesById.get(id);
            if (times === undefined) {
              terminatorTimesById.set(id, [marker.start]);
            } else {
              times.push(marker.start);
            }
          }
        }
        const fields = causalFieldsBySchema.get(data.type);
        if (fields === undefined) {
          continue;
        }
        for (const { key, role } of fields) {
          const value = (data as Record<string, unknown>)[key];
          if (typeof value !== 'number') {
            continue;
          }
          const id = resolveString(stringTable, value);
          if (typeof id !== 'string' || id === '') {
            continue;
          }
          let end: number | null = marker.end;
          if (end === null && marker.incomplete) {
            end = Infinity;
          }
          const occurrence: CausalOccurrence = {
            occurrenceIndex: occurrences.length,
            threadIndex,
            markerIndex,
            fieldKey: key,
            time: marker.start,
            end,
            role,
            id,
          };
          occurrences.push(occurrence);
          threadOccurrences.push(occurrence);
          const forMarker = threadByMarker.get(markerIndex);
          if (forMarker === undefined) {
            threadByMarker.set(markerIndex, [occurrence]);
          } else {
            forMarker.push(occurrence);
          }
          const forId = byId.get(id);
          if (forId === undefined) {
            byId.set(id, [occurrence]);
          } else {
            forId.push(occurrence);
          }
        }
      }
    }
    threadOccurrences.sort(
      (a, b) =>
        a.time - b.time ||
        a.markerIndex - b.markerIndex ||
        a.occurrenceIndex - b.occurrenceIndex
    );
    occurrencesByThread.push(threadOccurrences);
    occurrencesByMarker.push(threadByMarker);
  }

  // Pairing: one sort and one sweep per id.
  const causesByOccurrence: Array<CausalCauses | undefined> = new Array(
    occurrences.length
  );
  const effectsByTrigger = new Map<CausalOccurrence, CausalEffectLink[]>();
  const addLink = (
    trigger: CausalOccurrence,
    effect: CausalOccurrence,
    isPrimary: boolean
  ) => {
    const links = effectsByTrigger.get(trigger);
    if (links === undefined) {
      effectsByTrigger.set(trigger, [{ effect, isPrimary }]);
    } else {
      links.push({ effect, isPrimary });
    }
  };

  for (const [id, list] of byId) {
    if (list.length > 1) {
      list.sort(compareForPairing);
    }
    const terminatorTimes = terminatorTimesById.get(id);
    if (terminatorTimes !== undefined) {
      terminatorTimes.sort((a, b) => a - b);
    }
    let nextTerminator = 0;
    let open: CausalOccurrence[] = [];
    let previousStep: CausalOccurrence | undefined;
    for (const occurrence of list) {
      if (terminatorTimes !== undefined) {
        // A terminator only takes effect on what comes after it, so that an
        // effect at the same time still sees the triggers.
        let terminatedBefore = -Infinity;
        while (
          nextTerminator < terminatorTimes.length &&
          terminatorTimes[nextTerminator] < occurrence.time
        ) {
          terminatedBefore = terminatorTimes[nextTerminator++];
        }
        if (open.length !== 0 && open[0].time < terminatedBefore) {
          open = open.filter((trigger) => trigger.time >= terminatedBefore);
        }
        if (
          previousStep !== undefined &&
          previousStep.time < terminatedBefore
        ) {
          previousStep = undefined;
        }
      }
      if (occurrence.role === 'trigger') {
        open.push(occurrence);
        continue;
      }
      if (open.length === 0) {
        causesByOccurrence[occurrence.occurrenceIndex] = { kind: 'unknown' };
        continue;
      }
      // The array is not mutated after this point (consuming effects start a
      // fresh array instead of clearing), so it can be shared with the result.
      const [primary, ...alternates] = open;
      causesByOccurrence[occurrence.occurrenceIndex] = {
        kind: 'known',
        primary,
        alternates,
        ...(previousStep === undefined ? {} : { previousStep }),
      };
      addLink(primary, occurrence, true);
      for (const alternate of alternates) {
        addLink(alternate, occurrence, false);
      }
      if (occurrence.role === 'effect') {
        open = [];
        previousStep = undefined;
      } else {
        previousStep = occurrence;
      }
    }
  }

  // Per-thread index for nesting lookups.
  const entryIndexByThread = occurrencesByThread.map(
    (threadOccurrences): ThreadEntryIndex => {
      const intervals: CausalOccurrence[] = [];
      const instants: CausalOccurrence[] = [];
      for (const occurrence of threadOccurrences) {
        if (occurrence.role === 'trigger') {
          continue;
        }
        if (occurrence.end === null) {
          instants.push(occurrence);
        } else {
          intervals.push(occurrence);
        }
      }
      // `threadOccurrences` is sorted by time already, instants are in order.
      intervals.sort(
        (a, b) =>
          a.time - b.time ||
          (b.end as number) - (a.end as number) ||
          a.occurrenceIndex - b.occurrenceIndex
      );
      const parents = new Int32Array(intervals.length);
      const stack: number[] = [];
      for (let i = 0; i < intervals.length; i++) {
        const start = intervals[i].time;
        const end = intervals[i].end as number;
        // An interval that starts at the instant another one ends, and runs
        // past it, comes after it: it is not nested in it.
        while (
          stack.length > 0 &&
          ((intervals[stack[stack.length - 1]].end as number) < start ||
            (intervals[stack[stack.length - 1]].end as number) < end)
        ) {
          stack.pop();
        }
        parents[i] = stack.length > 0 ? stack[stack.length - 1] : -1;
        stack.push(i);
      }
      return { intervals, parents, instants };
    }
  );

  return {
    occurrences,
    occurrencesByThread,
    causesByOccurrence,
    effectsByTrigger,
    occurrencesByMarker,
    entryIndexByThread,
    hasCausalSchema: causalFieldsBySchema.size !== 0,
  };
}

/**
 * The resolved causes of an occurrence, or undefined if it is a trigger.
 */
export function getCauses(
  graph: CausalGraph,
  occurrence: CausalOccurrence
): CausalCauses | undefined {
  return graph.causesByOccurrence[occurrence.occurrenceIndex];
}

/**
 * The causal occurrences of one marker (empty if it has none).
 */
export function getMarkerOccurrences(
  graph: CausalGraph,
  threadIndex: number,
  markerIndex: number
): CausalOccurrence[] {
  return graph.occurrencesByMarker[threadIndex]?.get(markerIndex) ?? [];
}

/**
 * Find the latest causal entry point on a thread at or before `time`: the later
 * of
 *  (a) the start of the innermost interval marker containing `time` (both
 *      bounds inclusive) that carries an effect (or shared effect) field, and
 *  (b) the latest instant effect marker nested inside that interval, at or
 *      before `time`.
 * Returns the effect occurrence, or null if there is no interval carrying an
 * effect field that contains `time`. Instant effects that are not inside such
 * an interval are not entry points.
 *
 * Intervals are assumed to be well nested (the `isStackBased` contract). The
 * cost is a binary search plus a walk up the chain of enclosing intervals.
 */
export function findCausalEntry(
  graph: CausalGraph,
  threadIndex: number,
  time: number
): CausalOccurrence | null {
  const index = graph.entryIndexByThread[threadIndex];
  if (index === undefined) {
    return null;
  }
  const { intervals, parents, instants } = index;

  // Last interval with start <= time.
  let lo = 0;
  let hi = intervals.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (intervals[mid].time <= time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  let candidate = lo - 1;
  while (candidate >= 0 && (intervals[candidate].end as number) < time) {
    candidate = parents[candidate];
  }
  if (candidate < 0) {
    return null;
  }
  const interval = intervals[candidate];

  // Last instant with time <= `time`.
  lo = 0;
  hi = instants.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (instants[mid].time <= time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo > 0 && instants[lo - 1].time >= interval.time) {
    return instants[lo - 1];
  }
  return interval;
}

/**
 * The innermost effect-carrying interval on the same thread that encloses
 * `occurrence` (other than itself), or null. An effect with no known trigger
 * that has such an encloser ran synchronously inside it.
 */
export function findEnclosingCausalInterval(
  graph: CausalGraph,
  occurrence: CausalOccurrence
): CausalOccurrence | null {
  const index = graph.entryIndexByThread[occurrence.threadIndex];
  if (index === undefined) {
    return null;
  }
  const { intervals, parents } = index;

  // Last interval with start <= occurrence.time.
  let lo = 0;
  let hi = intervals.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (intervals[mid].time <= occurrence.time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  let candidate = lo - 1;
  if (occurrence.end !== null) {
    // An interval: its encloser is the parent of its own marker. A marker with
    // several causal fields has several entries at the same position.
    let self = candidate;
    while (
      self >= 0 &&
      intervals[self].time === occurrence.time &&
      intervals[self].markerIndex !== occurrence.markerIndex
    ) {
      self--;
    }
    if (self < 0 || intervals[self].markerIndex !== occurrence.markerIndex) {
      return null;
    }
    candidate = parents[self];
    while (
      candidate >= 0 &&
      intervals[candidate].markerIndex === occurrence.markerIndex
    ) {
      candidate = parents[candidate];
    }
  } else {
    while (
      candidate >= 0 &&
      (intervals[candidate].end as number) < occurrence.time
    ) {
      candidate = parents[candidate];
    }
  }
  return candidate >= 0 ? intervals[candidate] : null;
}

// Per graph, per thread: the effect-carrying intervals that are not nested in
// another one, sorted by start. They never overlap each other.
const topLevelIntervalsCache = new WeakMap<CausalGraph, CausalOccurrence[][]>();

function getTopLevelIntervals(
  graph: CausalGraph,
  threadIndex: number
): CausalOccurrence[] {
  let perThread = topLevelIntervalsCache.get(graph);
  if (perThread === undefined) {
    perThread = graph.entryIndexByThread.map(({ intervals, parents }) =>
      intervals.filter((_, i) => parents[i] === -1)
    );
    topLevelIntervalsCache.set(graph, perThread);
  }
  return perThread[threadIndex] ?? [];
}

/**
 * The top-level effect-carrying intervals of a thread that overlap [start,
 * end], in time order: the work the thread did in that range. They never
 * overlap each other.
 */
export function getTopLevelIntervalsInRange(
  graph: CausalGraph,
  threadIndex: number,
  start: number,
  end: number
): CausalOccurrence[] {
  if (!(end > start)) {
    return [];
  }
  const intervals = getTopLevelIntervals(graph, threadIndex);
  // First interval whose end is after `start`. Top-level intervals are
  // disjoint, so their ends are sorted too.
  let lo = 0;
  let hi = intervals.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((intervals[mid].end as number) > start) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  const inRange = [];
  for (let i = lo; i < intervals.length && intervals[i].time < end; i++) {
    inRange.push(intervals[i]);
  }
  return inRange;
}

/**
 * How much of [start, end] a thread spent inside top-level effect-carrying
 * intervals, i.e. running work that was itself caused by something. Used to
 * tell a wait that was queued behind other work from one where the thread was
 * idle. Intervals that contain `excludeContainingTime` (other than ones that
 * end exactly there, which came before it) are not counted, so that the work
 * the wait ends in is not counted as work the wait was queued behind.
 * Incomplete intervals extend to the end of the range.
 */
export function getBusyTime(
  graph: CausalGraph,
  threadIndex: number,
  start: number,
  end: number,
  excludeContainingTime?: number
): number {
  if (!(end > start)) {
    return 0;
  }
  const intervals = getTopLevelIntervals(graph, threadIndex);
  // First interval whose end is after `start`. Top-level intervals are
  // disjoint, so their ends are sorted too.
  let lo = 0;
  let hi = intervals.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((intervals[mid].end as number) > start) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  let busy = 0;
  for (let i = lo; i < intervals.length && intervals[i].time < end; i++) {
    const interval = intervals[i];
    if (
      excludeContainingTime !== undefined &&
      interval.time <= excludeContainingTime &&
      ((interval.end as number) > excludeContainingTime ||
        interval.time === excludeContainingTime)
    ) {
      continue;
    }
    busy +=
      Math.min(end, interval.end as number) - Math.max(start, interval.time);
  }
  return busy;
}

export type CausalDescendants = {
  // Indexed by `occurrenceIndex`: 1 for the occurrences that are downstream
  // of the starting point.
  isDescendant: Uint8Array;
  // The top-level effect-carrying interval that contains the starting point:
  // the task it is in. null if there is none.
  task: CausalOccurrence | null;
};

/**
 * Everything that is causally downstream of a point on a thread: what ran
 * after it in the same task, the effects of the triggers sent from there, what
 * ran inside those effects, and so on.
 */
export function computeCausalDescendants(
  graph: CausalGraph,
  threadIndex: number,
  time: number
): CausalDescendants {
  const isDescendant = new Uint8Array(graph.occurrences.length);
  const pending: CausalOccurrence[] = [];
  const add = (occurrence: CausalOccurrence) => {
    if (isDescendant[occurrence.occurrenceIndex] === 0) {
      isDescendant[occurrence.occurrenceIndex] = 1;
      pending.push(occurrence);
    }
  };
  // What ran on a thread from `start` until the interval that ends at `end`
  // was over. An interval that starts at `end` comes after it.
  const addRange = (rangeThreadIndex: number, start: number, end: number) => {
    const occurrences = graph.occurrencesByThread[rangeThreadIndex];
    let lo = 0;
    let hi = occurrences.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (occurrences[mid].time < start) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    for (let i = lo; i < occurrences.length; i++) {
      const occurrence = occurrences[i];
      if (occurrence.time > end) {
        break;
      }
      if (
        occurrence.time < end ||
        occurrence.end === null ||
        occurrence.role === 'trigger'
      ) {
        add(occurrence);
      }
    }
  };

  const topLevel = getTopLevelIntervals(graph, threadIndex);
  let lo = 0;
  let hi = topLevel.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (topLevel[mid].time <= time) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const task =
    lo > 0 && (topLevel[lo - 1].end as number) >= time
      ? topLevel[lo - 1]
      : null;
  if (task !== null) {
    addRange(threadIndex, time, task.end as number);
  }

  while (pending.length > 0) {
    const occurrence = pending.pop() as CausalOccurrence;
    if (occurrence.role === 'trigger') {
      for (const { effect } of graph.effectsByTrigger.get(occurrence) ?? []) {
        add(effect);
      }
    } else if (occurrence.end !== null) {
      addRange(occurrence.threadIndex, occurrence.time, occurrence.end);
    } else {
      const enclosing = findEnclosingCausalInterval(graph, occurrence);
      if (enclosing !== null) {
        addRange(
          occurrence.threadIndex,
          occurrence.time,
          enclosing.end as number
        );
      }
    }
  }
  return { isDescendant, task };
}
