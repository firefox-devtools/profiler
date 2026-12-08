/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Structured results for `marker cause` and `marker critical-path`.
 */

import {
  getProfile,
  getProfileRootRange,
  getMarkerSchema,
  getStringTable,
  getZeroAt,
} from 'firefox-profiler/selectors/profile';
import { getThreadSelectors } from 'firefox-profiler/selectors/per-thread';
import {
  computeCausalGraph,
  findCausalEntry,
  getCauses,
  getMarkerOccurrences,
  type CausalGraph,
  type CausalOccurrence,
} from 'firefox-profiler/profile-logic/causal-links';
import type { Marker, State } from 'firefox-profiler/types';
import type { Store } from '../../types/store';
import type { ThreadMap } from '../thread-map';
import type { MarkerMap } from '../marker-map';
import type { TimestampManager } from '../timestamps';
import {
  walkCriticalPath,
  type CriticalPathFollow,
  type CriticalPathMarkerRef,
} from '../critical-path';
import type {
  CausalMarkerRef,
  CausalLinkEnd,
  MarkerCauseOccurrence,
  MarkerCauseResult,
  MarkerCriticalPathResult,
  CriticalPathDetour,
  CriticalPathSegment,
} from '../types';

/** The causal graph of a profile, and the marker lists its indexes refer to. */
export type CausalData = {
  graph: CausalGraph;
  // Per thread, the full derived marker list (the same one a MarkerIndex of
  // that thread indexes into).
  markerLists: ReadonlyArray<ReadonlyArray<Marker>>;
  // Per thread, the time of the first sample of any thread of its process: an
  // estimate of where the data recorded for that process starts. null if the
  // process has no samples.
  recordingStartByThread: ReadonlyArray<number | null>;
};

// Cap on the effects listed for one trigger, so that a trigger with a very
// large fan-out cannot flood the output.
export const MAX_EFFECTS_PER_TRIGGER = 50;

// The walk is cheap, and following the work that occupied a thread takes one
// step per task, so the default only guards against a pathological profile.
export const DEFAULT_CRITICAL_PATH_MAX_DEPTH = 100000;

// How many segments (the most recent ones) a result lists by default.
export const DEFAULT_CRITICAL_PATH_MAX_SEGMENTS = 200;

// How many entries the list of top running contributors has.
export const MAX_TOP_RUNNING = 20;
export const MAX_DETOURS = 10;

function markerLabel(marker: Marker | undefined): string {
  if (marker === undefined) {
    return '';
  }
  const data = marker.data as { name?: unknown } | null | undefined;
  const detail = data && typeof data.name === 'string' ? data.name : '';
  return detail ? `${marker.name} - ${detail}` : marker.name;
}

// How many markers are listed as the context of the root of a path.
export const MAX_ROOT_ENCLOSING_MARKERS = 3;

/**
 * The innermost interval markers of any type on a thread that contain `time`
 * (inclusive at both ends, like findCausalEntry), innermost first: latest
 * start, then shortest. A linear scan, as this runs once per walk.
 */
function findEnclosingMarkers(
  markers: ReadonlyArray<Marker>,
  time: number
): number[] {
  const found: number[] = [];
  for (let i = 0; i < markers.length; i++) {
    const { start, end } = markers[i];
    if (end !== null && start <= time && time <= end) {
      found.push(i);
    }
  }
  found.sort((a, b) => {
    const ma = markers[a];
    const mb = markers[b];
    return (
      mb.start - ma.start ||
      (ma.end as number) - ma.start - ((mb.end as number) - mb.start) ||
      a - b
    );
  });
  return found.slice(0, MAX_ROOT_ENCLOSING_MARKERS);
}

/**
 * Compute the graph over every thread of the profile. This spans all threads,
 * so a caller computes it once per loaded profile and keeps it.
 */
export function computeCausalData(store: Store): CausalData {
  return computeCausalDataFromState(store.getState());
}

export function computeCausalDataFromState(state: State): CausalData {
  const profile = getProfile(state);
  const markerLists = profile.threads.map((_, threadIndex) =>
    getThreadSelectors(new Set([threadIndex])).getFullMarkerList(state)
  );
  const graph = computeCausalGraph(
    markerLists,
    getMarkerSchema(state),
    getStringTable(state)
  );
  const firstSampleByPid = new Map<unknown, number>();
  for (const thread of profile.threads) {
    const { time, timeDeltas } = thread.samples;
    const first = time ? time[0] : timeDeltas?.[0];
    if (first === undefined) {
      continue;
    }
    const known = firstSampleByPid.get(thread.pid);
    if (known === undefined || first < known) {
      firstSampleByPid.set(thread.pid, first);
    }
  }
  const recordingStartByThread = profile.threads.map(
    (thread) => firstSampleByPid.get(thread.pid) ?? null
  );
  return { graph, markerLists, recordingStartByThread };
}

type Resolver = {
  store: Store;
  data: CausalData;
  markerMap: MarkerMap;
  threadMap: ThreadMap;
  timestampManager: TimestampManager;
  zeroAt: number;
  threadName(threadIndex: number): string;
  markerRef(ref: CriticalPathMarkerRef): CausalMarkerRef;
  linkEnd(occurrence: CausalOccurrence): CausalLinkEnd;
};

function makeResolver(
  store: Store,
  data: CausalData,
  markerMap: MarkerMap,
  threadMap: ThreadMap,
  timestampManager: TimestampManager
): Resolver {
  const state = store.getState();
  const zeroAt = getZeroAt(state);
  const threadNames = new Map<number, string>();
  const threadName = (threadIndex: number) => {
    let name = threadNames.get(threadIndex);
    if (name === undefined) {
      name = getThreadSelectors(new Set([threadIndex])).getFriendlyThreadName(
        state
      );
      threadNames.set(threadIndex, name);
    }
    return name;
  };
  const markerRef = ({
    threadIndex,
    markerIndex,
  }: CriticalPathMarkerRef): CausalMarkerRef => {
    const marker = data.markerLists[threadIndex][markerIndex];
    return {
      markerHandle: markerMap.handleForMarker(
        new Set([threadIndex]),
        markerIndex
      ),
      threadHandle: threadMap.handleForThreadIndex(threadIndex),
      friendlyThreadName: threadName(threadIndex),
      name: marker.name,
      start: marker.start - zeroAt,
      end: marker.end !== null ? marker.end - zeroAt : null,
    };
  };
  return {
    store,
    data,
    markerMap,
    threadMap,
    timestampManager,
    zeroAt,
    threadName,
    markerRef,
    linkEnd: (occurrence) => ({
      marker: markerRef(occurrence),
      fieldKey: occurrence.fieldKey,
      role: occurrence.role,
    }),
  };
}

/**
 * Resolve a handle to a (thread, marker) of the graph's marker lists. Handles
 * of a merged multi-thread selection index a different list, so they are
 * rejected rather than silently misread.
 */
function resolveMarker(
  data: CausalData,
  markerMap: MarkerMap,
  markerHandle: string
): { threadIndex: number; markerIndex: number; marker: Marker } {
  const { threadIndexes, markerIndex } =
    markerMap.markerForHandle(markerHandle);
  if (threadIndexes.size !== 1) {
    throw new Error(
      `Marker ${markerHandle} comes from a merged multi-thread view; causal ` +
        `links are per thread. List the markers of a single thread to get a ` +
        `handle that can be used here.`
    );
  }
  const [threadIndex] = threadIndexes;
  const marker = data.markerLists[threadIndex]?.[markerIndex];
  if (!marker) {
    throw new Error(`Marker ${markerHandle} not found`);
  }
  return { threadIndex, markerIndex, marker };
}

export function collectMarkerCause(
  store: Store,
  data: CausalData,
  markerMap: MarkerMap,
  threadMap: ThreadMap,
  timestampManager: TimestampManager,
  markerHandle: string
): MarkerCauseResult {
  const { threadIndex, markerIndex, marker } = resolveMarker(
    data,
    markerMap,
    markerHandle
  );
  const r = makeResolver(store, data, markerMap, threadMap, timestampManager);
  const { graph } = data;

  const occurrences: MarkerCauseOccurrence[] = [];
  for (const occurrence of getMarkerOccurrences(
    graph,
    threadIndex,
    markerIndex
  )) {
    const item: MarkerCauseOccurrence = {
      fieldKey: occurrence.fieldKey,
      role: occurrence.role,
      id: occurrence.id,
    };
    if (occurrence.role === 'trigger') {
      const links = graph.effectsByTrigger.get(occurrence) ?? [];
      item.effects = links
        .slice(0, MAX_EFFECTS_PER_TRIGGER)
        .map(({ effect, isPrimary }) => ({
          ...r.linkEnd(effect),
          isPrimary,
        }));
      if (links.length > MAX_EFFECTS_PER_TRIGGER) {
        item.effectCount = links.length;
      }
    } else {
      const causes = getCauses(graph, occurrence);
      if (causes === undefined || causes.kind === 'unknown') {
        item.causes = { kind: 'unknown' };
      } else {
        item.causes = {
          kind: 'known',
          primary: r.linkEnd(causes.primary),
          alternates: causes.alternates.map((a) => r.linkEnd(a)),
        };
      }
    }
    occurrences.push(item);
  }

  const entry = findCausalEntry(graph, threadIndex, marker.start);
  const enclosing =
    entry !== null && entry.markerIndex !== markerIndex
      ? r.linkEnd(entry)
      : null;

  return {
    type: 'marker-cause',
    threadHandle: threadMap.handleForThreadIndex(threadIndex),
    friendlyThreadName: r.threadName(threadIndex),
    markerHandle,
    markerIndex,
    markerName: marker.name,
    start: marker.start - r.zeroAt,
    end: marker.end !== null ? marker.end - r.zeroAt : null,
    hasCausalSchema: graph.hasCausalSchema,
    occurrences,
    enclosing,
  };
}

/**
 * Where the walk to a marker begins: the end of the marker. An instant marker
 * ends where it starts, and an incomplete interval has not ended, so it is
 * taken to run to the end of the profile.
 */
export function getCriticalPathWalkStart(
  marker: Marker,
  profileEnd: number
): number {
  if (marker.end === null && marker.incomplete) {
    return Math.max(marker.start, profileEnd);
  }
  return marker.end ?? marker.start;
}

export const NO_CAUSAL_SCHEMA_WARNING =
  'This profile has no marker schema with a causal field (causal-flow-id, ' +
  'causal-flow-terminating-id or causal-flow-nonterminating-id): it was recorded without ' +
  'causal markers, so there are no links to follow.';

export function collectMarkerCriticalPath(
  store: Store,
  data: CausalData,
  markerMap: MarkerMap,
  threadMap: ThreadMap,
  timestampManager: TimestampManager,
  markerHandle: string,
  maxDepth: number,
  follow: CriticalPathFollow = 'blocking',
  maxSegments: number = DEFAULT_CRITICAL_PATH_MAX_SEGMENTS,
  fromMarkerHandle?: string,
  minSlackMs: number = 0
): MarkerCriticalPathResult {
  if (!(minSlackMs >= 0)) {
    throw new Error(`min slack must not be negative, got ${minSlackMs}`);
  }
  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new Error(`max depth must be a positive integer, got ${maxDepth}`);
  }
  if (!Number.isInteger(maxSegments) || maxSegments < 0) {
    throw new Error(
      `max segments must be a non-negative integer, got ${maxSegments}`
    );
  }
  const { threadIndex, markerIndex, marker } = resolveMarker(
    data,
    markerMap,
    markerHandle
  );
  const r = makeResolver(store, data, markerMap, threadMap, timestampManager);
  const { graph } = data;
  const rootRange = getProfileRootRange(store.getState());

  // Where the walk begins: the end of the marker. An instant marker ends where
  // it starts, and an incomplete interval has not ended, so it is taken to run
  // to the end of the profile.
  const walkTime = getCriticalPathWalkStart(marker, rootRange.end);

  // The path starts at the start of the `from` marker.
  const from =
    fromMarkerHandle === undefined
      ? null
      : resolveMarker(data, markerMap, fromMarkerHandle);
  if (from !== null && !(from.marker.start < walkTime)) {
    throw new Error(
      `The start marker ${fromMarkerHandle} does not start before the end of ${markerHandle}`
    );
  }

  const walk = walkCriticalPath(graph, threadIndex, walkTime, {
    maxDepth,
    profileStart: rootRange.start,
    recordingStartByThread: data.recordingStartByThread,
    follow,
    minSlackMs,
    ...(from === null
      ? {}
      : { from: { threadIndex: from.threadIndex, time: from.marker.start } }),
  });

  // Running time by what was running, over the whole path.
  const runningByLabel = new Map<string, { running: number; count: number }>();
  for (const raw of walk.segments) {
    if (raw.kind !== 'running' || raw.entryMarker === undefined) {
      continue;
    }
    const { threadIndex: t, markerIndex: m } = raw.entryMarker;
    const label = markerLabel(data.markerLists[t]?.[m]);
    const entry = runningByLabel.get(label) ?? { running: 0, count: 0 };
    entry.running += raw.end - raw.start;
    entry.count++;
    runningByLabel.set(label, entry);
  }
  const topRunning = [...runningByLabel]
    .map(([label, { running, count }]) => ({ label, running, count }))
    .sort((a, b) => b.running - a.running || a.label.localeCompare(b.label))
    .slice(0, MAX_TOP_RUNNING);

  // The steps where the path left out the work that led to a trigger. Marker
  // handles are only made for the ones that are listed.
  let skippedCount = 0;
  const divergingSegments: number[] = [];
  walk.segments.forEach((raw, i) => {
    if (raw.skippedTrigger !== undefined) {
      skippedCount++;
      if (raw.skippedTrigger.diverges) {
        divergingSegments.push(i);
      }
    }
  });
  const skippedAt = (i: number) => walk.segments[i].skippedTrigger!;
  const divergingCount = divergingSegments.length;
  const detours: CriticalPathDetour[] = divergingSegments
    .sort(
      (a, b) =>
        (skippedAt(b).detourMs ?? 0) - (skippedAt(a).detourMs ?? 0) ||
        skippedAt(a).slackMs - skippedAt(b).slackMs ||
        a - b
    )
    .slice(0, MAX_DETOURS)
    .map((i) => {
      const { triggerMarker, ...rest } = skippedAt(i);
      const entryMarker = walk.segments[i].entryMarker!;
      return {
        segmentNumber: i + 1,
        effect: r.markerRef(entryMarker),
        effectLabel: markerLabel(
          data.markerLists[entryMarker.threadIndex]?.[entryMarker.markerIndex]
        ),
        trigger: r.markerRef(triggerMarker),
        ...rest,
      };
    });

  // Only the most recent segments are listed: the ones closest to the marker.
  const listed =
    maxSegments === 0 ? walk.segments : walk.segments.slice(-maxSegments);
  const omittedSegments = walk.segments.length - listed.length;

  const rel = (time: number) => time - r.zeroAt;
  const segments: CriticalPathSegment[] = listed.map((raw) => {
    const segment: CriticalPathSegment = {
      kind: raw.kind,
      threadHandle: threadMap.handleForThreadIndex(raw.threadIndex),
      friendlyThreadName: r.threadName(raw.threadIndex),
      start: rel(raw.start),
      end: rel(raw.end),
      duration: raw.end - raw.start,
      startName: timestampManager.nameForTimestamp(raw.start),
      endName: timestampManager.nameForTimestamp(raw.end),
    };
    if (raw.entryMarker) {
      segment.entryMarker = r.markerRef(raw.entryMarker);
    }
    if (raw.msAfterRecordingStart !== undefined) {
      segment.msAfterRecordingStart = raw.msAfterRecordingStart;
    }
    if (raw.blocking) {
      segment.blocking = true;
    }
    if (raw.unrelated) {
      segment.unrelated = true;
    }
    if (raw.nestedUnknownCause) {
      segment.nestedUnknownCause = true;
    }
    if (raw.skippedTrigger) {
      const { triggerMarker, ...rest } = raw.skippedTrigger;
      segment.skippedTrigger = { trigger: r.markerRef(triggerMarker), ...rest };
    }
    if (raw.kind === 'wait') {
      segment.triggerMarker = r.markerRef(raw.triggerMarker!);
      segment.effectMarker = r.markerRef(raw.effectMarker!);
      segment.sourceThreadHandle = threadMap.handleForThreadIndex(
        raw.sourceThreadIndex!
      );
      segment.sourceThreadName = r.threadName(raw.sourceThreadIndex!);
      segment.alternateCauseCount = raw.alternateCauseCount;
      segment.busyMs = raw.busyMs;
      segment.idleMs = raw.idleMs;
    }
    if (raw.kind === 'root') {
      segment.enclosingMarkers = findEnclosingMarkers(
        data.markerLists[raw.threadIndex],
        raw.start
      ).map((markerIndex) =>
        r.markerRef({ threadIndex: raw.threadIndex, markerIndex })
      );
    }
    return segment;
  });

  const totalsByThread = walk.totalsByThread.map((t) => ({
    threadHandle: threadMap.handleForThreadIndex(t.threadIndex),
    friendlyThreadName: r.threadName(t.threadIndex),
    running: t.running,
    waitBusy: t.waitBusy,
    waitIdle: t.waitIdle,
    total: t.total,
  }));
  const { running, waitBusy, waitIdle } = walk.totalsByKind;

  const warnings: string[] = [];
  if (!graph.hasCausalSchema) {
    warnings.push(NO_CAUSAL_SCHEMA_WARNING);
  }

  return {
    type: 'marker-critical-path',
    threadHandle: threadMap.handleForThreadIndex(threadIndex),
    friendlyThreadName: r.threadName(threadIndex),
    markerHandle,
    markerIndex,
    markerName: marker.name,
    start: rel(marker.start),
    end: marker.end !== null ? rel(marker.end) : null,
    walkStart: rel(walkTime),
    ...(from === null
      ? {}
      : {
          from: r.markerRef({
            threadIndex: from.threadIndex,
            markerIndex: from.markerIndex,
          }),
        }),
    maxDepth,
    follow,
    minSlackMs,
    segments,
    segmentCount: walk.segments.length,
    omittedSegments,
    topRunning,
    skippedTriggers: { count: skippedCount, divergingCount, detours },
    totalMs: running + waitBusy + waitIdle,
    totalsByKind: { running, waitBusy, waitIdle },
    totalsByThread,
    stopReason: walk.stopReason,
    hasCausalSchema: graph.hasCausalSchema,
    warnings,
  };
}
