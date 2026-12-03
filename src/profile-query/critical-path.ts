/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The backward critical-path walk over a causal graph. Pure: it only needs the
 * graph from `computeCausalGraph`, so it can be tested without a store. All
 * times are in the same unit and origin as the marker times that went into the
 * graph (absolute milliseconds).
 *
 * An effect on a thread starts once two things are true: it is ready (its
 * trigger has arrived), and the thread is free. Whichever happened last is
 * what a marginal improvement would have to speed up, so that is where the
 * path goes.
 *
 * Starting at (thread, time), the walk repeats:
 *   entry = findCausalEntry(thread, time)
 *   none            -> "root" (zero length, at `time`), stop. We do not know
 *                     that the path waited since the profile start, so nothing
 *                     is added to the totals.
 *   running segment   entry.time .. time on the thread, labelled with entry
 *   cause unknown   -> if the entry is nested in another effect-carrying
 *                     interval on the thread, it ran synchronously inside it:
 *                     continue from that interval, with no wait. Otherwise
 *                     "unknown-cause" (zero length, at entry.time), stop
 *   thread was busy -> the top-level effect-carrying intervals that ran on the
 *                     entry's thread right up to its start, with no idle gap,
 *                     delayed it. They are added as running segments flagged
 *                     `blocking`, and the walk continues from the oldest of
 *                     them: the entry's own trigger had slack and is not on
 *                     the path. The entry's running segment records that
 *                     trigger and the slack (`skippedTrigger`): the thread
 *                     would have had to be free that much sooner for the
 *                     trigger to be on the path instead. Work before an idle
 *                     gap did not delay the
 *                     entry, which would have run in the gap had it been
 *                     ready. When the entry was held back for no longer
 *                     than MIN_DELAY_TO_FOLLOW_MS (0 for now), the work is
 *                     added in the same way, but the walk follows the trigger,
 *                     as below.
 *                     The exception is an entry nested in an interval, which
 *                     is delayed by the part of that interval since the
 *                     trigger. That part is a `blocking` segment and the walk
 *                     follows the trigger, as below.
 *   thread was idle -> wait segment cause.time .. entry.time, from the cause's
 *                     thread to the entry's thread. Then continue from (cause
 *                     thread, cause time) with the primary cause only.
 *
 * When a nonterminating effect of the same id ran since the trigger, it is the
 * previous step of the flow and takes the place of the trigger above: the
 * entry was not ready before that step was done, and the walk continues with
 * that step as the next entry. A timer is an example, with the timer thread
 * posting it as the step.
 *
 * With `follow: 'causal'` the span is not broken down: the time the thread
 * spent in other work is the busy part of the wait.
 *
 * With a starting point (`from`), the walk is the path from there to the end.
 * It only leaves the chain of causes for work that kept a thread busy when
 * that work is itself downstream of the starting point. Other work that kept
 * the thread busy is still added as `blocking` segments, flagged `unrelated`,
 * but the walk then follows the trigger, since the chain of the unrelated work
 * does not lead back to the starting point. The walk stops at the starting
 * point ('start-marker'), or once it is at an earlier time without having
 * come through the task of the starting point ('start-not-reached'). Nothing
 * before the starting point is part of the path.
 */

import {
  computeCausalDescendants,
  findCausalEntry,
  findEnclosingCausalInterval,
  getTopLevelIntervalsInRange,
  getBusyTime,
  getCauses,
  type CausalGraph,
  type CausalOccurrence,
} from 'firefox-profiler/profile-logic/causal-links';

export type CriticalPathMarkerRef = {
  threadIndex: number;
  markerIndex: number;
};

export type CriticalPathSegmentKind =
  | 'running'
  | 'wait'
  | 'root'
  | 'unknown-cause';

export type CriticalPathRawSegment = {
  kind: CriticalPathSegmentKind;
  // The thread the segment is on. For a wait this is the destination thread:
  // the thread that was waiting to be woken up.
  threadIndex: number;
  start: number;
  end: number;
  // running and unknown-cause: the entry effect marker. wait: the effect marker
  // the wait ends in (same as `effectMarker`). root: absent.
  entryMarker?: CriticalPathMarkerRef;
  // running only: the thread was busy with this work until a later effect on
  // the path could start, and so delayed it.
  blocking?: boolean;
  // blocking only: the work is not downstream of the starting point of the
  // walk, so the walk did not follow what caused it.
  unrelated?: boolean;
  // running only: the entry has no known trigger but is nested in another
  // effect-carrying interval, which the next older running segment is in.
  nestedUnknownCause?: boolean;
  // unknown-cause only, when known: how long after the start of the data
  // recorded for its process the effect started.
  msAfterRecordingStart?: number;
  // running only: the entry was ready before its thread was free, so the walk
  // followed the work that kept the thread busy and not the entry's trigger.
  skippedTrigger?: CriticalPathSkippedTrigger;
  // Waits only.
  triggerMarker?: CriticalPathMarkerRef;
  effectMarker?: CriticalPathMarkerRef;
  sourceThreadIndex?: number;
  // How many other triggers were coalesced into the same effect. Not walked.
  alternateCauseCount?: number;
  // How much of the wait the destination thread spent inside other top-level
  // effect-carrying intervals (queued behind other work), and the rest.
  busyMs?: number;
  idleMs?: number;
};

export type CriticalPathSkippedTrigger = {
  triggerMarker: CriticalPathMarkerRef;
  // How long the entry was ready before it started. Had the thread been free
  // this much sooner, the trigger would have been on the path.
  slackMs: number;
  // The task that emitted the trigger is not on the path: the path has left
  // out the work that led to the trigger.
  diverges: boolean;
  // diverges only: how far back the chain of causes of the trigger goes before
  // it is back on the path (or ends, or the walk gives up). This much of the
  // path would be replaced if the trigger were followed.
  detourMs?: number;
  // diverges only: whether that chain gets back to the path.
  rejoins?: boolean;
};

export type CriticalPathStopReason =
  // No effect-carrying interval contains the position: the root of the chain.
  | 'root'
  // The entry effect has no open trigger.
  | 'unknown-cause'
  // Same, but the effect is so close to the start of the data recorded for its
  // process that its trigger was most likely recorded before that and lost.
  | 'recording-start'
  | 'max-depth'
  // The walk reached (or went before) the profile start.
  | 'profile-start'
  // The next position's time did not strictly decrease.
  | 'non-decreasing-time'
  // The entry marker was already visited (a cycle).
  | 'revisited-marker'
  // The walk reached the starting point it was given.
  | 'start-marker'
  // The walk got to the time of the starting point somewhere else: no chain
  // of causes connects the starting point to this path.
  | 'start-not-reached';

export type CriticalPathKindTotals = {
  running: number;
  waitBusy: number;
  waitIdle: number;
};

export type CriticalPathThreadTotals = CriticalPathKindTotals & {
  threadIndex: number;
  total: number;
};

export type CriticalPathWalk = {
  // In chronological order.
  segments: CriticalPathRawSegment[];
  stopReason: CriticalPathStopReason;
  totalsByKind: CriticalPathKindTotals;
  // Sorted by total, descending.
  totalsByThread: CriticalPathThreadTotals[];
};

export type CriticalPathOptions = {
  // The maximum number of causal hops (waits) to follow.
  maxDepth: number;
  // The lower bound of the walk, normally the start of the profile.
  profileStart: number;
  // Per thread, when the data recorded for the thread's process starts (a
  // profiler buffer that filled up drops its oldest data), or null if unknown.
  recordingStartByThread?: ReadonlyArray<number | null>;
  // 'blocking' (the default) follows the work that kept an effect's thread
  // busy until the effect started. 'causal' always follows the trigger, and
  // only reports how long the thread was busy.
  follow?: CriticalPathFollow;
  // Where the path starts. Without it the walk goes back as far as it can.
  from?: CriticalPathStart;
};

export type CriticalPathStart = {
  threadIndex: number;
  time: number;
};

export type CriticalPathFollow = 'blocking' | 'causal';

// An effect with no trigger that starts within this many milliseconds of the
// start of its process's recorded data stops the walk with 'recording-start'.
export const RECORDING_START_WINDOW_MS = 100;

function ref(occurrence: CausalOccurrence): CriticalPathMarkerRef {
  return {
    threadIndex: occurrence.threadIndex,
    markerIndex: occurrence.markerIndex,
  };
}

// Consecutive tasks of a busy thread are this close together. A longer gap
// means that the thread was idle.
const MAX_GAP_IN_BUSY_RUN_MS = 0.05;

// An entry that was held back for no longer than this is treated as having
// started as soon as it was ready, and the path stays on the chain of causes.
// At 0 every delay is followed, however short: when unrelated work happened to
// be running on a thread as a message arrived, the path goes through that
// work. Raise this if that turns out to be too noisy.
const MIN_DELAY_TO_FOLLOW_MS = 0;

/**
 * The work on the entry's thread that ran right up to the start of the entry
 * with no idle gap, newest first, going back no further than `waitStart`. This
 * is what delayed the entry. Had the entry been ready before an idle gap, it
 * would have run then, so nothing before the gap delayed it.
 */
function getDelayingRun(
  graph: CausalGraph,
  entry: CausalOccurrence,
  waitStart: number
): CausalOccurrence[] {
  const candidates = getTopLevelIntervalsInRange(
    graph,
    entry.threadIndex,
    waitStart,
    entry.time
  );
  const run = [];
  let runStart = entry.time;
  for (let i = candidates.length - 1; i >= 0; i--) {
    const candidate = candidates[i];
    const end = Math.min(candidate.end as number, entry.time);
    if (runStart - end > MAX_GAP_IN_BUSY_RUN_MS) {
      break;
    }
    run.push(candidate);
    runStart = candidate.time;
  }
  return run;
}

// How many steps of a skipped trigger's chain are followed to see where it
// gets back to the path.
const MAX_DETOUR_STEPS = 20000;

/**
 * Follows the chain of causes of a trigger that the walk skipped until it
 * reaches a task that the walk went through (`walked`). Work that is only on
 * the path because it kept a thread busy does not count: the walk did not
 * follow what caused it. Returns null if the walk went through the task that
 * emitted the trigger. Otherwise returns the earliest time the chain got to,
 * and whether it got back to the path there.
 */
function followChainToPath(
  graph: CausalGraph,
  trigger: CausalOccurrence,
  walked: Set<string>,
  lowerBound: number
): { reached: number; rejoins: boolean } | null {
  let entry = findCausalEntry(graph, trigger.threadIndex, trigger.time);
  if (entry === null) {
    return null;
  }
  let reached = trigger.time;
  for (let step = 0; entry !== null && step < MAX_DETOUR_STEPS; step++) {
    if (walked.has(`${entry.threadIndex}:${entry.markerIndex}`)) {
      return step === 0 ? null : { reached, rejoins: true };
    }
    reached = Math.max(lowerBound, Math.min(reached, entry.time));
    if (entry.time <= lowerBound) {
      break;
    }
    const causes = getCauses(graph, entry);
    if (causes === undefined || causes.kind === 'unknown') {
      entry = findEnclosingCausalInterval(graph, entry);
      continue;
    }
    if (causes.previousStep !== undefined) {
      entry = causes.previousStep;
      continue;
    }
    const cause = causes.primary;
    if (!(cause.time < entry.time)) {
      break;
    }
    reached = Math.max(lowerBound, Math.min(reached, cause.time));
    entry = findCausalEntry(graph, cause.threadIndex, cause.time);
  }
  return { reached, rejoins: false };
}

export function walkCriticalPath(
  graph: CausalGraph,
  startThreadIndex: number,
  startTime: number,
  {
    maxDepth,
    profileStart,
    recordingStartByThread,
    follow = 'blocking',
    from,
  }: CriticalPathOptions
): CriticalPathWalk {
  const descendants =
    from === undefined
      ? null
      : computeCausalDescendants(graph, from.threadIndex, from.time);
  // Whether a position at or before the starting point's time is in the task
  // of the starting point.
  const isAtStart = (positionThreadIndex: number, positionTime: number) =>
    from !== undefined &&
    positionThreadIndex === from.threadIndex &&
    descendants !== null &&
    descendants.task !== null &&
    positionTime >= descendants.task.time;
  const reversed: CriticalPathRawSegment[] = [];
  const visited = new Set<string>();
  const skipped: Array<{
    segment: CriticalPathRawSegment;
    source: CausalOccurrence;
  }> = [];
  let threadIndex = startThreadIndex;
  let time = startTime;
  let stopReason: CriticalPathStopReason = 'max-depth';
  let nextEntry: CausalOccurrence | null = null;
  let nextEntryIsBlocking = false;
  for (let depth = 0; ; depth++) {
    if (depth >= maxDepth) {
      stopReason = 'max-depth';
      break;
    }

    const entry = nextEntry ?? findCausalEntry(graph, threadIndex, time);
    const entryIsBlocking = nextEntryIsBlocking;
    nextEntry = null;
    nextEntryIsBlocking = false;
    if (entry === null) {
      reversed.push({
        kind: 'root',
        threadIndex,
        start: time,
        end: time,
      });
      stopReason = 'root';
      break;
    }

    const visitKey = `${entry.threadIndex}:${entry.markerIndex}`;
    if (visited.has(visitKey)) {
      stopReason = 'revisited-marker';
      break;
    }
    visited.add(visitKey);

    if (from !== undefined && entry.time <= from.time) {
      reversed.push({
        kind: 'running',
        threadIndex,
        start: from.time,
        end: time,
        entryMarker: ref(entry),
        ...(entryIsBlocking ? { blocking: true } : {}),
      });
      stopReason = isAtStart(threadIndex, entry.time)
        ? 'start-marker'
        : 'start-not-reached';
      break;
    }

    const entrySegment: CriticalPathRawSegment = {
      kind: 'running',
      threadIndex,
      start: entry.time,
      end: time,
      entryMarker: ref(entry),
      ...(entryIsBlocking ? { blocking: true } : {}),
    };
    reversed.push(entrySegment);

    const causes = getCauses(graph, entry);
    if (causes === undefined || causes.kind === 'unknown') {
      const outer = findEnclosingCausalInterval(graph, entry);
      if (outer !== null) {
        reversed[reversed.length - 1].nestedUnknownCause = true;
        nextEntry = outer;
        time = entry.time;
        continue;
      }
      const recordingStart = recordingStartByThread?.[entry.threadIndex];
      const msAfterRecordingStart =
        recordingStart === null || recordingStart === undefined
          ? undefined
          : entry.time - recordingStart;
      reversed.push({
        kind: 'unknown-cause',
        threadIndex,
        start: entry.time,
        end: entry.time,
        entryMarker: ref(entry),
        ...(msAfterRecordingStart === undefined
          ? {}
          : { msAfterRecordingStart }),
      });
      stopReason =
        msAfterRecordingStart !== undefined &&
        msAfterRecordingStart <= RECORDING_START_WINDOW_MS
          ? 'recording-start'
          : 'unknown-cause';
      break;
    }

    // Where the walk continues: the previous step of the flow if there is
    // one, which is followed to its own causes next, else the trigger. The
    // entry was not ready to run before `sourceTime`, so only what ran on its
    // thread after that delayed it.
    const previousStep = causes.previousStep;
    const source = previousStep ?? causes.primary;
    const sourceTime =
      previousStep === undefined || previousStep.end === null
        ? source.time
        : Math.min(previousStep.end, entry.time);
    const waitStart = Math.min(sourceTime, entry.time);
    let busyMs;
    let accountedMs;
    if (follow === 'blocking') {
      const run = getDelayingRun(graph, entry, waitStart);
      // The oldest task of the run that the walk can continue from. With a
      // starting point that is the oldest one downstream of it. What ran
      // before that task is looked at again as what delayed that task.
      let oldest;
      for (let i = run.length - 1; i >= 0 && oldest === undefined; i--) {
        if (
          descendants === null ||
          descendants.isDescendant[run[i].occurrenceIndex] === 1
        ) {
          oldest = run[i];
        }
      }
      // An entry nested in an interval is not held back by other tasks: the
      // interval it is in ran until it got to the entry.
      const switchChain =
        oldest !== undefined &&
        (run[0].end as number) <= entry.time &&
        entry.time - Math.max(oldest.time, waitStart) > MIN_DELAY_TO_FOLLOW_MS;
      accountedMs = 0;
      for (const blocker of run) {
        if (switchChain && blocker === oldest) {
          break;
        }
        const unrelated =
          descendants !== null &&
          descendants.isDescendant[blocker.occurrenceIndex] === 0;
        const start = Math.max(blocker.time, waitStart);
        const end = Math.min(blocker.end as number, entry.time);
        if (end > start) {
          reversed.push({
            kind: 'running',
            threadIndex: entry.threadIndex,
            start,
            end,
            entryMarker: ref(blocker),
            blocking: true,
            ...(unrelated ? { unrelated: true } : {}),
          });
          accountedMs += end - start;
        }
      }
      if (switchChain) {
        // The thread was the binding constraint, not the trigger: the entry
        // started when this run of work ended. Follow what made the run start
        // when it did. The trigger had slack and is off the path.
        const target = oldest as CausalOccurrence;
        entrySegment.skippedTrigger = {
          triggerMarker: ref(source),
          slackMs: entry.time - waitStart,
          diverges: false,
        };
        skipped.push({ segment: entrySegment, source });
        nextEntry = target;
        nextEntryIsBlocking = true;
        time = Math.min(target.end as number, entry.time);
        continue;
      }
      busyMs = 0;
    } else {
      busyMs = getBusyTime(
        graph,
        entry.threadIndex,
        waitStart,
        entry.time,
        entry.time
      );
      accountedMs = busyMs;
    }
    reversed.push({
      kind: 'wait',
      threadIndex: entry.threadIndex,
      start: waitStart,
      end: entry.time,
      entryMarker: ref(entry),
      triggerMarker: ref(source),
      effectMarker: ref(entry),
      sourceThreadIndex: source.threadIndex,
      alternateCauseCount: causes.alternates.length,
      busyMs,
      idleMs: Math.max(0, entry.time - waitStart - accountedMs),
    });

    if (!(source.time < time)) {
      stopReason = 'non-decreasing-time';
      break;
    }
    threadIndex = source.threadIndex;
    time = sourceTime;
    if (previousStep !== undefined) {
      nextEntry = previousStep;
    }
    if (from !== undefined && time <= from.time) {
      stopReason = isAtStart(threadIndex, time)
        ? 'start-marker'
        : 'start-not-reached';
      break;
    }
    if (time <= profileStart) {
      stopReason = 'profile-start';
      break;
    }
  }

  if (from !== undefined) {
    // Nothing before the starting point is part of the path.
    for (let i = reversed.length - 1; i >= 0; i--) {
      const segment = reversed[i];
      if (segment.end <= from.time && segment.end > segment.start) {
        reversed.splice(i, 1);
      } else if (segment.start < from.time) {
        if (segment.kind === 'wait') {
          const cut = from.time - segment.start;
          const idleCut = Math.min(cut, segment.idleMs ?? 0);
          segment.idleMs = (segment.idleMs ?? 0) - idleCut;
          segment.busyMs = Math.max(0, (segment.busyMs ?? 0) - (cut - idleCut));
        }
        segment.start = from.time;
      }
    }
  }

  if (skipped.length > 0) {
    const lowerBound = from === undefined ? profileStart : from.time;
    for (const { segment, source } of skipped) {
      const detour = followChainToPath(graph, source, visited, lowerBound);
      if (detour !== null) {
        Object.assign(segment.skippedTrigger as CriticalPathSkippedTrigger, {
          diverges: true,
          detourMs: segment.start - detour.reached,
          rejoins: detour.rejoins,
        });
      }
    }
  }

  const segments = reversed.reverse();
  return {
    segments,
    stopReason,
    ...computeTotals(segments),
  };
}

function computeTotals(segments: CriticalPathRawSegment[]): {
  totalsByKind: CriticalPathKindTotals;
  totalsByThread: CriticalPathThreadTotals[];
} {
  const totalsByKind: CriticalPathKindTotals = {
    running: 0,
    waitBusy: 0,
    waitIdle: 0,
  };
  const byThread = new Map<number, CriticalPathThreadTotals>();
  for (const segment of segments) {
    let totals = byThread.get(segment.threadIndex);
    if (totals === undefined) {
      totals = {
        threadIndex: segment.threadIndex,
        running: 0,
        waitBusy: 0,
        waitIdle: 0,
        total: 0,
      };
      byThread.set(segment.threadIndex, totals);
    }
    const duration = segment.end - segment.start;
    const add = (key: keyof CriticalPathKindTotals, amount: number) => {
      totalsByKind[key] += amount;
      (totals as CriticalPathThreadTotals)[key] += amount;
      (totals as CriticalPathThreadTotals).total += amount;
    };
    switch (segment.kind) {
      case 'running':
        add('running', duration);
        break;
      case 'wait':
        add('waitBusy', segment.busyMs ?? 0);
        add('waitIdle', segment.idleMs ?? 0);
        break;
      case 'root':
      case 'unknown-cause':
        break;
      default:
        throw new Error(`Unexpected segment kind ${segment.kind as string}`);
    }
  }
  return {
    totalsByKind,
    totalsByThread: [...byThread.values()].sort(
      (a, b) => b.total - a.total || a.threadIndex - b.threadIndex
    ),
  };
}
