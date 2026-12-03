/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  computeCausalGraph,
  getBusyTime,
} from 'firefox-profiler/profile-logic/causal-links';
import { walkCriticalPath } from 'firefox-profiler/profile-query/critical-path';
import { StringTable } from 'firefox-profiler/utils/string-table';
import type { Marker } from 'firefox-profiler/types';
import type { MarkerSchema } from 'firefox-profiler/types/markers';

const schemas: MarkerSchema[] = [
  {
    name: 'Trigger',
    display: [],
    fields: [{ key: 'trigger', format: 'causal-flow-id' }],
  },
  {
    name: 'Effect',
    display: [],
    isStackBased: true,
    fields: [{ key: 'effect', format: 'causal-flow-terminating-id' }],
  },
  {
    name: 'Step',
    display: [],
    isStackBased: true,
    fields: [{ key: 'step', format: 'causal-flow-nonterminating-id' }],
  },
  {
    // Effect of one id and trigger of another (the trigger is read at the
    // marker's start).
    name: 'Relay',
    display: [],
    isStackBased: true,
    fields: [
      { key: 'cause', format: 'causal-flow-terminating-id' },
      { key: 'next', format: 'causal-flow-id' },
    ],
  },
];

class Builder {
  stringArray: string[] = [];
  stringTable = StringTable.withBackingArray(this.stringArray);
  threads: Marker[][] = [[], [], []];

  private add(thread: number, start: number, end: number | null, data: any) {
    this.threads[thread].push({
      start,
      end,
      name: data.type,
      category: 0,
      threadId: thread,
      data,
    });
    return this.threads[thread].length - 1;
  }

  trigger(thread: number, id: string, time: number) {
    return this.add(thread, time, null, {
      type: 'Trigger',
      trigger: this.stringTable.indexForString(id),
    });
  }

  effect(thread: number, id: string, start: number, end: number) {
    return this.add(thread, start, end, {
      type: 'Effect',
      effect: this.stringTable.indexForString(id),
    });
  }

  step(thread: number, id: string, start: number, end: number) {
    return this.add(thread, start, end, {
      type: 'Step',
      step: this.stringTable.indexForString(id),
    });
  }

  relay(
    thread: number,
    causeId: string,
    nextId: string,
    start: number,
    end: number
  ) {
    return this.add(thread, start, end, {
      type: 'Relay',
      cause: this.stringTable.indexForString(causeId),
      next: this.stringTable.indexForString(nextId),
    });
  }

  graph() {
    return computeCausalGraph(this.threads, schemas, this.stringTable);
  }
}

const opts = { maxDepth: 50, profileStart: 0 };

describe('walkCriticalPath', () => {
  function threeHopChain() {
    const b = new Builder();
    // Thread 1 emits id A at 20, outside of any causal interval (the root).
    b.trigger(1, 'A', 20);
    // Thread 0 runs A in [40, 60] and, inside it, triggers B at 50.
    const effectA = b.effect(0, 'A', 40, 60);
    b.trigger(0, 'B', 50);
    // Thread 1 runs B in [70, 90] and, inside it, triggers C at 80.
    const effectB = b.effect(1, 'B', 70, 90);
    b.trigger(1, 'C', 80);
    // Thread 0 runs C in [100, 110]: this is the marker being analyzed.
    const effectC = b.effect(0, 'C', 100, 110);
    return { graph: b.graph(), effectA, effectB, effectC };
  }

  it('walks a three-hop chain across two threads', () => {
    const { graph, effectA, effectB, effectC } = threeHopChain();
    const walk = walkCriticalPath(graph, 0, 110, opts);

    expect(
      walk.segments.map((s) => [s.kind, s.threadIndex, s.start, s.end])
    ).toEqual([
      ['root', 1, 20, 20],
      ['wait', 0, 20, 40],
      ['running', 0, 40, 50],
      ['wait', 1, 50, 70],
      ['running', 1, 70, 80],
      ['wait', 0, 80, 100],
      ['running', 0, 100, 110],
    ]);
    expect(walk.stopReason).toBe('root');

    const [, waitA, runA, waitB, runB, waitC, runC] = walk.segments;
    expect(runC.entryMarker).toEqual({ threadIndex: 0, markerIndex: effectC });
    expect(runB.entryMarker).toEqual({ threadIndex: 1, markerIndex: effectB });
    expect(runA.entryMarker).toEqual({ threadIndex: 0, markerIndex: effectA });

    expect(waitC).toMatchObject({
      sourceThreadIndex: 1,
      threadIndex: 0,
      effectMarker: { threadIndex: 0, markerIndex: effectC },
      triggerMarker: { threadIndex: 1, markerIndex: expect.any(Number) },
      alternateCauseCount: 0,
    });
    expect(waitB.sourceThreadIndex).toBe(0);
    expect(waitA.sourceThreadIndex).toBe(1);

    // The root adds nothing: 10 + 10 + 10 running, 20 + 20 + 20 idle waiting.
    expect(walk.totalsByKind).toEqual({
      running: 30,
      waitBusy: 0,
      waitIdle: 60,
    });
    expect(walk.totalsByThread.map((t) => [t.threadIndex, t.total])).toEqual([
      [0, 60],
      [1, 30],
    ]);
  });

  it('reports the primary cause and counts the alternates on a fan-in', () => {
    const b = new Builder();
    b.trigger(1, 'F', 10);
    b.trigger(2, 'F', 15);
    b.effect(0, 'F', 30, 40);
    const walk = walkCriticalPath(b.graph(), 0, 40, opts);

    const wait = walk.segments.find((s) => s.kind === 'wait')!;
    expect(wait).toMatchObject({
      sourceThreadIndex: 1,
      start: 10,
      end: 30,
      alternateCauseCount: 1,
    });
    // The walk continues from the primary only.
    expect(walk.segments[0]).toMatchObject({
      kind: 'root',
      threadIndex: 1,
      start: 10,
      end: 10,
    });
    expect(walk.segments.some((s) => s.threadIndex === 2)).toBe(false);
  });

  it('stops at an effect whose cause is unknown', () => {
    const b = new Builder();
    const effect = b.effect(0, 'U', 30, 40);
    const walk = walkCriticalPath(b.graph(), 0, 40, opts);

    expect(walk.stopReason).toBe('unknown-cause');
    expect(walk.segments.map((s) => s.kind)).toEqual([
      'unknown-cause',
      'running',
    ]);
    expect(walk.segments[0]).toMatchObject({
      start: 30,
      end: 30,
      entryMarker: { threadIndex: 0, markerIndex: effect },
    });
    expect(walk.totalsByKind.running).toBe(10);
  });

  it('continues in the enclosing interval when a nested effect has no trigger', () => {
    const b = new Builder();
    b.trigger(1, 'A', 10);
    const outer = b.effect(0, 'A', 20, 60);
    // Run synchronously inside A, with no trigger.
    const nested = b.effect(0, 'U', 30, 40);
    const walk = walkCriticalPath(b.graph(), 0, 35, {
      ...opts,
      follow: 'causal',
    });

    expect(walk.stopReason).toBe('root');
    expect(walk.segments.map((s) => s.kind)).toEqual([
      'root',
      'wait',
      'running',
      'running',
    ]);
    expect(walk.segments[2]).toMatchObject({
      start: 20,
      end: 30,
      entryMarker: { threadIndex: 0, markerIndex: outer },
    });
    expect(walk.segments[2].nestedUnknownCause).toBeUndefined();
    expect(walk.segments[3]).toMatchObject({
      start: 30,
      end: 35,
      entryMarker: { threadIndex: 0, markerIndex: nested },
      nestedUnknownCause: true,
    });
    expect(walk.totalsByKind.running).toBe(15);
  });

  it('reports the start of the recorded data for an early unknown cause', () => {
    const b = new Builder();
    b.effect(0, 'U', 30, 40);
    const near = walkCriticalPath(b.graph(), 0, 40, {
      ...opts,
      recordingStartByThread: [25, null, null],
    });
    expect(near.stopReason).toBe('recording-start');
    expect(near.segments[0]).toMatchObject({
      kind: 'unknown-cause',
      msAfterRecordingStart: 5,
    });

    const far = walkCriticalPath(b.graph(), 0, 40, {
      ...opts,
      recordingStartByThread: [-500, null, null],
    });
    expect(far.stopReason).toBe('unknown-cause');
    expect(far.segments[0].msAfterRecordingStart).toBe(530);
  });

  it('ends in a zero-length root outside of any causal interval', () => {
    const b = new Builder();
    b.effect(0, 'X', 30, 40);
    const walk = walkCriticalPath(b.graph(), 0, 50, opts);
    expect(walk.stopReason).toBe('root');
    expect(walk.segments).toEqual([
      { kind: 'root', threadIndex: 0, start: 50, end: 50 },
    ]);
    // Nothing is known about the time before the root, so nothing is counted.
    expect(walk.totalsByKind).toEqual({ running: 0, waitBusy: 0, waitIdle: 0 });
    expect(walk.totalsByThread.map((t) => t.total)).toEqual([0]);
    // The same with a profile start long before the root.
    const far = walkCriticalPath(b.graph(), 0, 50, {
      maxDepth: 50,
      profileStart: -1000,
    });
    expect(far.segments).toEqual(walk.segments);
  });

  it('terminates on a marker that is the trigger and effect of one id', () => {
    const b = new Builder();
    // Its own trigger sorts before it at the same time: a self-link.
    const self = b.relay(0, 'S', 'S', 10, 20);
    const walk = walkCriticalPath(b.graph(), 0, 20, opts);

    expect(walk.stopReason).toBe('revisited-marker');
    expect(walk.segments.length).toBeLessThanOrEqual(3);
    expect(
      walk.segments.filter((s) => s.entryMarker?.markerIndex === self)
    ).toHaveLength(2); // one running, and the wait that ends in it
  });

  it('stops when the next time does not strictly decrease', () => {
    const b = new Builder();
    b.trigger(0, 'N', 10);
    b.effect(1, 'N', 10, 10);
    const walk = walkCriticalPath(b.graph(), 1, 10, opts);
    expect(walk.stopReason).toBe('non-decreasing-time');
    expect(walk.segments.map((s) => s.kind)).toEqual(['wait', 'running']);
  });

  it('stops when it reaches the start of the profile', () => {
    const b = new Builder();
    b.trigger(1, 'P', 0);
    b.effect(0, 'P', 10, 20);
    const walk = walkCriticalPath(b.graph(), 0, 20, opts);
    expect(walk.stopReason).toBe('profile-start');
    expect(walk.segments.map((s) => [s.kind, s.start, s.end])).toEqual([
      ['wait', 0, 10],
      ['running', 10, 20],
    ]);
  });

  it('stops at the maximum depth', () => {
    const { graph } = threeHopChain();
    const one = walkCriticalPath(graph, 0, 110, { ...opts, maxDepth: 1 });
    expect(one.stopReason).toBe('max-depth');
    expect(one.segments.map((s) => [s.kind, s.start, s.end])).toEqual([
      ['wait', 80, 100],
      ['running', 100, 110],
    ]);

    const three = walkCriticalPath(graph, 0, 110, { ...opts, maxDepth: 3 });
    expect(three.stopReason).toBe('max-depth');
    expect(three.segments.filter((s) => s.kind === 'wait')).toHaveLength(3);
    expect(three.segments[0].kind).toBe('wait');

    // Exactly enough depth reaches the root.
    const four = walkCriticalPath(graph, 0, 110, { ...opts, maxDepth: 4 });
    expect(four.stopReason).toBe('root');
  });

  it('splits a wait into time queued behind other work and idle time', () => {
    const b = new Builder();
    b.trigger(1, 'W', 100);
    // Thread 0 runs other top-level work during the wait: [110, 130], and
    // [150, 190] which is still running when W starts. A nested interval is not
    // counted twice.
    b.effect(0, 'Q1', 110, 130);
    b.effect(0, 'Q1', 115, 120);
    b.effect(0, 'Q2', 150, 190);
    // The effect the wait ends in is W, at [170, 180].
    b.effect(0, 'W', 170, 180);
    const walk = walkCriticalPath(b.graph(), 0, 180, {
      ...opts,
      follow: 'causal',
    });

    const wait = walk.segments.find((s) => s.kind === 'wait')!;
    expect(wait.start).toBe(100);
    expect(wait.end).toBe(170);
    // Only [110, 130] counts. Q2 contains the end of the wait (170), so the
    // thread was already running in it rather than queued behind it.
    expect(wait.busyMs).toBe(20);
    expect(wait.idleMs).toBe(50);
    expect(walk.totalsByKind.waitBusy).toBe(20);
    expect(walk.totalsByKind.waitIdle).toBe(50);
  });
});

describe('walkCriticalPath with the work that delayed each effect', () => {
  const summary = (walk: ReturnType<typeof walkCriticalPath>) =>
    walk.segments.map((s) => [
      s.kind,
      s.threadIndex,
      s.start,
      s.end,
      ...(s.blocking ? ['blocking'] : []),
    ]);

  it('follows the work that ran right up to the effect instead of its trigger', () => {
    const b = new Builder();
    // Thread 0 runs P, then Q, then E back to back. E is triggered early in P.
    // Q is unrelated work that was already queued.
    const p = b.effect(0, 'P', 0, 50);
    const triggerE = b.trigger(0, 'E', 10);
    b.trigger(1, 'Q', 20);
    const q = b.effect(0, 'Q', 50, 80);
    b.effect(0, 'E', 80, 90);
    const walk = walkCriticalPath(b.graph(), 0, 90, opts);

    // E started when Q ended and Q when P ended: the triggers of E and Q had
    // slack, so the path does not go through them.
    expect(summary(walk)).toEqual([
      ['unknown-cause', 0, 0, 0],
      ['running', 0, 0, 50, 'blocking'],
      ['running', 0, 50, 80, 'blocking'],
      ['running', 0, 80, 90],
    ]);
    expect(walk.segments[1].entryMarker).toEqual({
      threadIndex: 0,
      markerIndex: p,
    });
    expect(walk.segments[2].entryMarker).toEqual({
      threadIndex: 0,
      markerIndex: q,
    });
    expect(walk.totalsByKind).toEqual({
      running: 90,
      waitBusy: 0,
      waitIdle: 0,
    });

    // The skipped trigger of E is recorded with how long E was ready before
    // it started. It was emitted by P, which is on the path.
    expect(walk.segments[3].skippedTrigger).toEqual({
      triggerMarker: { threadIndex: 0, markerIndex: triggerE },
      slackMs: 70,
      diverges: false,
    });
    // Q is only on the path as work that delayed E.
    expect(walk.segments[2].skippedTrigger).toBeUndefined();

    // The chain of causes alone reports the same span as time queued behind
    // other work, without saying which.
    const causal = walkCriticalPath(b.graph(), 0, 90, {
      ...opts,
      follow: 'causal',
    });
    expect(summary(causal)).toEqual([
      ['unknown-cause', 0, 0, 0],
      ['running', 0, 0, 10],
      ['wait', 0, 10, 80],
      ['running', 0, 80, 90],
    ]);
    expect(causal.totalsByKind).toEqual({
      running: 20,
      waitBusy: 70,
      waitIdle: 0,
    });
  });

  it('leaves out work that ended before the thread went idle', () => {
    const b = new Builder();
    // E is triggered in P, but only runs after the thread has been idle: it
    // was not ready before, so the rest of P did not delay it.
    b.effect(0, 'P', 0, 50);
    b.trigger(0, 'E', 10);
    b.effect(0, 'E', 70, 80);
    const walk = walkCriticalPath(b.graph(), 0, 80, opts);

    expect(summary(walk)).toEqual([
      ['unknown-cause', 0, 0, 0],
      ['running', 0, 0, 10],
      ['wait', 0, 10, 70],
      ['running', 0, 70, 80],
    ]);
    expect(walk.segments[2]).toMatchObject({ busyMs: 0, idleMs: 60 });
    expect(walk.totalsByKind).toEqual({
      running: 20,
      waitBusy: 0,
      waitIdle: 60,
    });
  });

  it('adds nothing when the trigger arrives after the previous work ended', () => {
    const b = new Builder();
    b.effect(0, 'Q', 0, 50);
    b.trigger(1, 'E', 52);
    b.effect(0, 'E', 55, 60);
    const walk = walkCriticalPath(b.graph(), 0, 60, opts);

    expect(summary(walk)).toEqual([
      ['root', 1, 52, 52],
      ['wait', 0, 52, 55],
      ['running', 0, 55, 60],
    ]);
  });

  it('follows the work that kept the destination thread of a hop busy', () => {
    const b = new Builder();
    b.trigger(1, 'E', 10);
    const q = b.effect(0, 'Q', 5, 40);
    b.effect(0, 'E', 40, 50);
    const walk = walkCriticalPath(b.graph(), 0, 50, opts);

    expect(summary(walk)).toEqual([
      ['unknown-cause', 0, 5, 5],
      ['running', 0, 5, 40, 'blocking'],
      ['running', 0, 40, 50],
    ]);
    expect(walk.segments[1].entryMarker).toEqual({
      threadIndex: 0,
      markerIndex: q,
    });
  });

  it('adds the start of the task that an effect is nested in', () => {
    const b = new Builder();
    // T is requested in P and runs nested in O, a task with no trigger (a
    // clock), after unrelated work Q and a 10ms gap.
    b.effect(0, 'P', 0, 50);
    b.trigger(0, 'T', 10);
    b.effect(0, 'Q', 60, 90);
    const task = b.effect(0, 'O', 100, 120);
    b.effect(0, 'T', 101, 110);
    const walk = walkCriticalPath(b.graph(), 0, 110, opts);

    expect(summary(walk)).toEqual([
      ['unknown-cause', 0, 0, 0],
      ['running', 0, 0, 10],
      ['wait', 0, 10, 101],
      ['running', 0, 100, 101, 'blocking'],
      ['running', 0, 101, 110],
    ]);
    expect(walk.segments[3].entryMarker).toEqual({
      threadIndex: 0,
      markerIndex: task,
    });
    expect(walk.segments[2]).toMatchObject({ busyMs: 0, idleMs: 90 });
  });

  it('walks through the previous step of a flow when the thread was idle', () => {
    const b = new Builder();
    // Thread 0 arms a timer at 10. The timer thread (1) posts it in
    // [100, 101], and thread 0 runs the callback in [105, 115]. The work
    // thread 0 did in the meantime was over long before.
    b.trigger(0, 'timer', 10);
    const post = b.step(1, 'timer', 100, 101);
    b.effect(0, 'early', 20, 60);
    b.effect(0, 'timer', 105, 115);

    const walk = walkCriticalPath(b.graph(), 0, 115, opts);
    expect(summary(walk)).toEqual([
      ['root', 0, 10, 10],
      ['wait', 1, 10, 100],
      ['running', 1, 100, 101],
      ['wait', 0, 101, 105],
      ['running', 0, 105, 115],
    ]);
    expect(walk.segments[2].entryMarker).toEqual({
      threadIndex: 1,
      markerIndex: post,
    });
    expect(walk.segments[3]).toMatchObject({
      sourceThreadIndex: 1,
      triggerMarker: { threadIndex: 1, markerIndex: post },
      idleMs: 4,
    });
  });

  it('follows the work that was still running when a timer came due', () => {
    const b = new Builder();
    // As above, but thread 0 is busy from before the timer is posted until
    // the callback starts. That work decides when the callback runs.
    b.trigger(0, 'timer', 10);
    b.step(1, 'timer', 100, 101);
    b.trigger(1, 'late', 90);
    const late = b.effect(0, 'late', 95, 105);
    b.effect(0, 'timer', 105, 115);

    const walk = walkCriticalPath(b.graph(), 0, 115, opts);
    expect(summary(walk)).toEqual([
      ['root', 1, 90, 90],
      ['wait', 0, 90, 95],
      ['running', 0, 95, 105, 'blocking'],
      ['running', 0, 105, 115],
    ]);
    expect(walk.segments[2].entryMarker).toEqual({
      threadIndex: 0,
      markerIndex: late,
    });
  });

  describe('with a starting point', () => {
    const from = { threadIndex: 0, time: 12 };

    it('lists unrelated work that delayed an effect but follows the trigger', () => {
      const b = new Builder();
      // The starting point is at 12, inside a task on thread 0 that sends A.
      b.effect(0, 'boot', 10, 20);
      b.trigger(0, 'A', 15);
      b.effect(1, 'A', 30, 50);
      b.trigger(1, 'B', 45);
      // Thread 0 is busy with work from elsewhere when B arrives.
      b.trigger(2, 'noise', 40);
      const noise = b.effect(0, 'noise', 48, 60);
      b.effect(0, 'B', 60, 70);
      const graph = b.graph();

      // Without a starting point the walk follows the unrelated work.
      expect(summary(walkCriticalPath(graph, 0, 70, opts))).toEqual([
        ['root', 2, 40, 40],
        ['wait', 0, 40, 48],
        ['running', 0, 48, 60, 'blocking'],
        ['running', 0, 60, 70],
      ]);

      const walk = walkCriticalPath(graph, 0, 70, { ...opts, from });
      expect(walk.stopReason).toBe('start-marker');
      expect(summary(walk)).toEqual([
        ['running', 0, 12, 15],
        ['wait', 1, 15, 30],
        ['running', 1, 30, 45],
        ['wait', 0, 45, 60],
        ['running', 0, 48, 60, 'blocking'],
        ['running', 0, 60, 70],
      ]);
      expect(walk.segments[4]).toMatchObject({
        entryMarker: { threadIndex: 0, markerIndex: noise },
        unrelated: true,
      });
      expect(walk.segments[3].idleMs).toBe(3);
      const { running, waitBusy, waitIdle } = walk.totalsByKind;
      expect(running + waitBusy + waitIdle).toBe(70 - 12);
    });

    it('follows work that kept a thread busy when the starting point caused it', () => {
      const b = new Builder();
      b.effect(0, 'boot', 10, 20);
      b.trigger(0, 'A', 14);
      b.trigger(0, 'long', 16);
      b.effect(1, 'A', 20, 30);
      const triggerB = b.trigger(1, 'B', 28);
      const long = b.effect(0, 'long', 25, 60);
      b.effect(0, 'B', 60, 70);

      const walk = walkCriticalPath(b.graph(), 0, 70, { ...opts, from });
      expect(walk.stopReason).toBe('start-marker');
      expect(summary(walk)).toEqual([
        ['running', 0, 12, 16],
        ['wait', 0, 16, 25],
        ['running', 0, 25, 60, 'blocking'],
        ['running', 0, 60, 70],
      ]);
      expect(walk.segments[2].entryMarker).toEqual({
        threadIndex: 0,
        markerIndex: long,
      });
      expect(walk.segments[2].unrelated).toBeUndefined();
      // B's trigger came from A on thread 1, which the path leaves out. B was
      // ready 32ms before thread 0 was free. The chain of A is back on the
      // path at 14, in the task of the starting point: following it would
      // replace the 46ms of the path before B.
      expect(walk.segments[3].skippedTrigger).toEqual({
        triggerMarker: { threadIndex: 1, markerIndex: triggerB },
        slackMs: 32,
        diverges: true,
        detourMs: 46,
        rejoins: true,
      });

      // With a slack threshold at or above those 32ms, the walk follows B's
      // trigger through A. The long task is still listed as delaying B.
      expect(
        summary(
          walkCriticalPath(b.graph(), 0, 70, { ...opts, from, minSlackMs: 31 })
        )
      ).toEqual(summary(walk));
      const viaTrigger = walkCriticalPath(b.graph(), 0, 70, {
        ...opts,
        from,
        minSlackMs: 32,
      });
      expect(viaTrigger.stopReason).toBe('start-marker');
      expect(summary(viaTrigger)).toEqual([
        ['running', 0, 12, 14],
        ['wait', 1, 14, 20],
        ['running', 1, 20, 28],
        ['wait', 0, 28, 60],
        ['running', 0, 28, 60, 'blocking'],
        ['running', 0, 60, 70],
      ]);
      expect(viaTrigger.segments[5].skippedTrigger).toBeUndefined();
    });

    it('continues from the oldest related task of a busy run', () => {
      const b = new Builder();
      b.effect(0, 'boot', 10, 20);
      b.trigger(0, 'A', 14);
      b.trigger(0, 'mine', 16);
      b.effect(1, 'A', 20, 30);
      b.trigger(1, 'B', 28);
      // Thread 0 runs unrelated work, then work the starting point caused,
      // back to back until B can start.
      b.trigger(2, 'noise', 21);
      b.effect(0, 'noise', 25, 40);
      b.effect(0, 'mine', 40, 60);
      b.effect(0, 'B', 60, 70);

      const walk = walkCriticalPath(b.graph(), 0, 70, { ...opts, from });
      expect(walk.stopReason).toBe('start-marker');
      expect(summary(walk)).toEqual([
        ['running', 0, 12, 16],
        ['wait', 0, 16, 40],
        ['running', 0, 25, 40, 'blocking'],
        ['running', 0, 40, 60, 'blocking'],
        ['running', 0, 60, 70],
      ]);
      expect(walk.segments[2].unrelated).toBe(true);
    });

    it('cuts the path at the starting point when no chain leads to it', () => {
      const b = new Builder();
      b.trigger(1, 'A', 20);
      b.effect(0, 'A', 40, 60);

      const walk = walkCriticalPath(b.graph(), 0, 60, {
        ...opts,
        from: { threadIndex: 2, time: 30 },
      });
      expect(walk.stopReason).toBe('start-not-reached');
      expect(summary(walk)).toEqual([
        ['wait', 0, 30, 40],
        ['running', 0, 40, 60],
      ]);
      expect(walk.segments[0].idleMs).toBe(10);
    });
  });
});

describe('getBusyTime', () => {
  it('sums the overlap with top-level intervals only', () => {
    const b = new Builder();
    b.effect(0, 'a', 10, 20);
    b.effect(0, 'b', 12, 18); // nested
    b.effect(0, 'c', 30, Infinity); // incomplete
    const graph = b.graph();
    expect(getBusyTime(graph, 0, 0, 100)).toBe(10 + 70);
    expect(getBusyTime(graph, 0, 15, 35)).toBe(5 + 5);
    expect(getBusyTime(graph, 0, 20, 30)).toBe(0);
    expect(getBusyTime(graph, 0, 0, 100, 15)).toBe(70);
    expect(getBusyTime(graph, 5, 0, 100)).toBe(0);
    expect(getBusyTime(graph, 0, 50, 50)).toBe(0);
  });
});
