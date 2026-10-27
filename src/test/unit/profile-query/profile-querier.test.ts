/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Unit tests for ProfileQuerier class.
 *
 * NOTE: Currently minimal tests.
 *
 * The ProfileQuerier class is tested through integration tests in bash scripts
 * (bin/profiler-cli-test) that load real profiles and verify the output.
 *
 * Unit tests can be added here for specific utility methods or edge cases that
 * are easier to test in isolation. The summarize() method uses the
 * buildProcessThreadList function which is thoroughly tested in
 * process-thread-list.test.ts.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ProfileQuerier } from 'firefox-profiler/profile-query';
import { ProfileQuerierNode } from 'firefox-profiler/profile-query/node';
import { MAX_PROFILE_MARKERS_ROWS } from 'firefox-profiler/profile-query/formatters/marker-info';
import {
  addRawMarkersToThread,
  getProfileFromTextSamples,
  getCounterForThread,
  getCounterForThreadWithSamples,
  getProfileWithMarkers,
  getNetworkMarkers,
} from '../../fixtures/profiles/processed-profile';
import {
  INSTANT,
  INTERVAL_END,
  INTERVAL_START,
} from 'firefox-profiler/app-logic/constants';
import {
  getPreviewSelection,
  getProfile,
  getProfileRootRange,
} from 'firefox-profiler/selectors/profile';
import {
  getImplementationFilter,
  getIncludeIdleSamples,
  getInvertCallstack,
  getMarkersSearchString,
} from 'firefox-profiler/selectors/url-state';
import { storeWithProfile } from '../../fixtures/stores';
import { profilePublished } from 'firefox-profiler/actions/publish';
import { triggerLoadingFromUrl } from 'firefox-profiler/actions/receive-profile';
import {
  changeImplementationFilter,
  changeIncludeIdleSamples,
  changeInvertCallstack,
  changeMarkersSearchString,
  updatePreviewSelection,
} from 'firefox-profiler/actions/profile-view';
import { changeSelectedTab } from 'firefox-profiler/actions/app';
import { mergeProfilesForDiffing } from 'firefox-profiler/profile-logic/merge-compare';
import { stateFromLocation } from 'firefox-profiler/app-logic/url-handling';
import { getFunctionHandle } from 'firefox-profiler/profile-query/function-map';
import { ensureExists } from 'firefox-profiler/utils/types';
import type { CallTreeNode } from 'firefox-profiler/profile-query/types';
import type { Profile } from 'firefox-profiler/types';

describe('ProfileQuerier', function () {
  describe('pushViewRange', function () {
    it('changes thread samples output to show functions in the selected range', async function () {
      // Create a profile with samples at different times that have different call stacks
      // Time 0-10ms: call stack has functions A, B, C
      // Time 10-20ms: call stack has functions A, B, D
      // Time 20-30ms: call stack has functions A, B, E
      const { profile } = getProfileFromTextSamples(`
        0   10  20
        A   A   A
        B   B   B
        C   D   E
      `);

      // Set up the store with the profile
      const store = storeWithProfile(profile);
      const state = store.getState();
      const rootRange = getProfileRootRange(state);

      // Create ProfileQuerier
      const querier = new ProfileQuerier(store, rootRange);

      // Get baseline thread samples (should show all functions A, B, C, D, E)
      // Don't pass thread handle - use default selected thread
      const baselineSamples = await querier.threadSamples();
      const allFunctions = [
        ...baselineSamples.topFunctionsByTotal.map((f) => f.name),
        ...baselineSamples.topFunctionsBySelf.map((f) => f.name),
      ].join(' ');
      expect(allFunctions).toContain('A');
      expect(allFunctions).toContain('B');
      // At least some of C, D, E should appear
      const hasC = allFunctions.includes('C');
      const hasD = allFunctions.includes('D');
      const hasE = allFunctions.includes('E');
      expect(hasC || hasD || hasE).toBe(true);

      // Create timestamp names for a narrower range
      // The profile has samples at 0ms, 10ms, 20ms
      // Select from just after start to just before end to focus on middle sample
      const startName = querier._timestampManager.nameForTimestamp(
        rootRange.start + 8
      );
      const endName = querier._timestampManager.nameForTimestamp(
        rootRange.start + 12
      );

      // Push a range that includes only the middle sample (at 10ms)
      // This should focus on the call stack with D
      await querier.pushViewRange(`${startName},${endName}`);

      // Get thread samples again - should now focus on the selected range
      const rangedSamples = await querier.threadSamples();

      // The output should still contain A and B (common to all stacks)
      const rangedAllFunctions = [
        ...rangedSamples.topFunctionsByTotal.map((f) => f.name),
        ...rangedSamples.topFunctionsBySelf.map((f) => f.name),
      ].join(' ');
      expect(rangedAllFunctions).toContain('A');
      expect(rangedAllFunctions).toContain('B');

      // After pushing a range, the samples should be different from baseline
      expect(rangedSamples).not.toBe(baselineSamples);
    });

    it('popViewRange restores the previous view', async function () {
      const { profile } = getProfileFromTextSamples(`
        0   10  20
        A   A   A
        B   B   B
        C   D   E
      `);

      const store = storeWithProfile(profile);
      const state = store.getState();
      const rootRange = getProfileRootRange(state);

      const querier = new ProfileQuerier(store, rootRange);

      // Get baseline samples
      const baselineSamples = await querier.threadSamples();

      // Create timestamp names and push a range
      const startName = querier._timestampManager.nameForTimestamp(
        rootRange.start + 5
      );
      const endName = querier._timestampManager.nameForTimestamp(
        rootRange.start + 15
      );
      await querier.pushViewRange(`${startName},${endName}`);
      const rangedSamples = await querier.threadSamples();

      // Samples should be different after push
      expect(rangedSamples).not.toBe(baselineSamples);

      // Pop the range
      const popResult = await querier.popViewRange();
      expect(popResult.message).toContain('Popped view range');

      const afterPopSamples = await querier.threadSamples();
      expect(afterPopSamples).toEqual(baselineSamples);
    });

    it('shows non-empty output after pushing a range with samples', async function () {
      // Create a profile with many samples across a longer time range
      const { profile } = getProfileFromTextSamples(`
        0   1   2   3   4   5   6   7   8   9   10  11  12
        A   A   A   A   A   A   A   A   A   A   A   A   A
        B   B   B   B   B   B   B   B   B   B   B   B   B
        C   C   C   D   D   D   E   E   E   F   F   F   G
      `);

      const store = storeWithProfile(profile);
      const state = store.getState();
      const rootRange = getProfileRootRange(state);

      const querier = new ProfileQuerier(store, rootRange);

      // Push a range that includes samples in the middle (5-8ms should include samples at 5, 6, 7, 8)
      const startName = querier._timestampManager.nameForTimestamp(
        rootRange.start + 5
      );
      const endName = querier._timestampManager.nameForTimestamp(
        rootRange.start + 8
      );
      await querier.pushViewRange(`${startName},${endName}`);

      const rangedSamples = await querier.threadSamples();

      // The output should NOT be empty - it should contain functions from the selected range
      const rangedFunctions = [
        ...rangedSamples.topFunctionsByTotal.map((f) => f.name),
        ...rangedSamples.topFunctionsBySelf.map((f) => f.name),
      ].join(' ');
      expect(rangedFunctions).toContain('A');
      expect(rangedFunctions).toContain('B');

      // Should show D and/or E (which are in the range)
      const hasD = rangedFunctions.includes('D');
      const hasE = rangedFunctions.includes('E');
      expect(hasD || hasE).toBe(true);

      // Should show actual function data, not empty sections
      expect(rangedSamples.topFunctionsByTotal.length).toBeGreaterThan(0);
      expect(rangedSamples.topFunctionsBySelf.length).toBeGreaterThan(0);
    });

    it('works correctly with absolute timestamps and non-zero profile start', async function () {
      // Create a profile that starts at 1000ms (not zero)
      const { profile } = getProfileFromTextSamples(`
        1000  1005  1010  1015  1020
        A     A     A     A     A
        B     B     B     B     B
        C     D     E     F     G
      `);

      const store = storeWithProfile(profile);
      const state = store.getState();
      const rootRange = getProfileRootRange(state);

      const querier = new ProfileQuerier(store, rootRange);

      // Push a range using absolute timestamps
      // pushViewRange should convert these to relative timestamps for commitRange
      const startName = querier._timestampManager.nameForTimestamp(1005);
      const endName = querier._timestampManager.nameForTimestamp(1015);
      await querier.pushViewRange(`${startName},${endName}`);

      const rangedSamples = await querier.threadSamples();

      // Should contain functions from the selected range (1005-1015ms)
      const rangedFunctions2 = [
        ...rangedSamples.topFunctionsByTotal.map((f) => f.name),
        ...rangedSamples.topFunctionsBySelf.map((f) => f.name),
      ].join(' ');
      expect(rangedFunctions2).toContain('A');
      expect(rangedFunctions2).toContain('B');

      // Should contain D and E which are in the middle of the range
      const hasD = rangedFunctions2.includes('D');
      const hasE = rangedFunctions2.includes('E');
      expect(hasD || hasE).toBe(true);
    });

    it('rejects a range that ends before it starts, and keeps the zoom', async function () {
      const { profile } = getProfileFromTextSamples(`
        0   10  20
        A   A   A
      `);
      const store = storeWithProfile(profile);
      const querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );

      await expect(querier.pushViewRange('20ms,10ms')).rejects.toThrow(
        'ends before it starts'
      );
      expect((await querier.getStatus()).viewRanges).toEqual([]);
    });

    it('rejects a range that starts and ends at the same time', async function () {
      const { profile } = getProfileFromTextSamples(`
        0   10  20
        A   A   A
      `);
      const store = storeWithProfile(profile);
      const querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );

      await expect(querier.pushViewRange('10ms,10ms')).rejects.toThrow(
        'starts and ends at the same time'
      );
      expect((await querier.getStatus()).viewRanges).toEqual([]);
    });
  });

  // Reported times are ms since the profile start, never raw timestamps.
  describe('time base', function () {
    function setup() {
      const { profile } = getProfileFromTextSamples(`
        1000  1005  1010  1015  1020
        A     A     A     A     A
      `);
      const [thread] = profile.threads;
      thread.registerTime = 1002;
      thread.unregisterTime = 1018;
      thread.processStartupTime = 1001;
      thread.processShutdownTime = 1019;
      profile.counters = [
        getCounterForThreadWithSamples(
          thread,
          0,
          {
            time: [1000, 1005, 1010, 1015, 1020],
            count: [0, 1000, 1000, 1000, 1000],
            length: 5,
          },
          'malloc',
          'Memory'
        ),
      ];
      const store = storeWithProfile(profile);
      const rootRange = getProfileRootRange(store.getState());
      return { querier: new ProfileQuerier(store, rootRange), rootRange };
    }

    it('reports view ranges relative to the profile start', async function () {
      const { querier, rootRange } = setup();

      const pushed = await querier.pushViewRange('5ms,15ms');
      expect(pushed.range).toMatchObject({ start: 5, end: 15 });
      expect((await querier.getStatus()).viewRanges).toEqual([
        expect.objectContaining({ start: 5, end: 15 }),
      ]);
      expect(
        (await querier.threadSamples()).context.currentViewRange
      ).toMatchObject({ start: 5, end: 15 });

      const popped = await querier.popViewRange();
      expect(popped.range).toMatchObject({ start: 5, end: 15 });

      const cleared = await querier.clearViewRange();
      expect(cleared.range).toMatchObject({
        start: 0,
        end: rootRange.end - rootRange.start,
      });
    });

    it('reports thread and process lifetimes relative to the profile start', async function () {
      const { querier } = setup();

      const threadInfo = await querier.threadInfo();
      expect(threadInfo.createdAt).toBe(2);
      expect(threadInfo.endedAt).toBe(18);

      const [process] = (await querier.profileInfo()).processes;
      expect(process.startTime).toBe(1);
      expect(process.endTime).toBe(19);
    });

    it('reports counter buckets relative to the profile start', async function () {
      const { querier, rootRange } = setup();

      const { overTime } = await querier.counterInfo('c-0');

      expect(overTime[0].startTime).toBe(0);
      expect(overTime[overTime.length - 1].endTime).toBe(
        rootRange.end - rootRange.start
      );
    });
  });

  describe('view range query results', function () {
    let querier: ProfileQuerier;

    beforeEach(function () {
      const { profile } = getProfileFromTextSamples(`
        1000  1010  1020
        A     A     A
        B     B     B
        C     D     E
      `);
      const store = storeWithProfile(profile);
      querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );
    });

    async function collectQueries(search?: string) {
      return {
        samples: await querier.threadSamples('t-0', true, search),
        functions: await querier.threadFunctions(
          't-0',
          { searchString: search },
          true
        ),
        topDown: await querier.threadSamplesTopDown(
          't-0',
          undefined,
          true,
          search
        ),
        bottomUp: await querier.threadSamplesBottomUp(
          't-0',
          undefined,
          true,
          search
        ),
      };
    }

    it.each(['pop', 'clear'] as const)(
      '%s restores full-profile query results and searches',
      async function (action) {
        const baseline = await collectQueries();
        const baselineSearch = await collectQueries('C');
        expect(baselineSearch.functions.functions.map((f) => f.name)).toEqual([
          'C',
        ]);
        expect(baselineSearch.samples.topFunctionsBySelf).toContainEqual(
          expect.objectContaining({ name: 'C', selfSamples: 1 })
        );
        expect(baselineSearch.topDown.regularCallTree.totalSamples).toBe(1);
        expect(baselineSearch.bottomUp.invertedCallTree?.totalSamples).toBe(1);

        await querier.pushViewRange('5ms,21ms');
        const narrowed = await collectQueries();
        expect(narrowed.samples.topFunctionsBySelf).not.toContainEqual(
          expect.objectContaining({ name: 'C' })
        );
        const narrowedSearch = await collectQueries('C');
        expect(narrowedSearch.samples.topFunctionsByTotal).toEqual([]);
        expect(narrowedSearch.functions.functions).toEqual([]);
        expect(narrowedSearch.topDown.regularCallTree.children).toEqual([]);
        expect(narrowedSearch.bottomUp.invertedCallTree?.children).toEqual([]);

        if (action === 'pop') {
          await querier.popViewRange();
        } else {
          await querier.clearViewRange();
        }
        expect((await querier.getStatus()).viewRanges).toEqual([]);
        expect(await collectQueries()).toEqual(baseline);
        expect(await collectQueries('C')).toEqual(baselineSearch);

        await querier.pushViewRange('0ms,15ms');
        await querier.popViewRange();
        expect(await collectQueries()).toEqual(baseline);
        expect(await collectQueries('C')).toEqual(baselineSearch);
      }
    );

    it('reports range bounds as fractional seconds with a precision that follows the range', async function () {
      const pushed = await querier.pushViewRange('5ms,15ms');
      expect(pushed.message).toMatch(
        /^Pushed view range: \S+ \(0\.00500s\) to \S+ \(0\.01500s\)$/
      );

      const popped = await querier.popViewRange();
      expect(popped.message).toMatch(
        /^Popped view range: \S+ \(0\.00500s\) to \S+ \(0\.01500s\)$/
      );

      await querier.pushViewRange('5ms,15ms');
      const cleared = await querier.clearViewRange();
      expect(cleared.message).toMatch(/\(0\.00000s\) to \S+ \(0\.\d{5}s\)$/);
    });

    it('pop restores the preceding zoom and clear restores the full profile', async function () {
      const baseline = await collectQueries();
      await querier.pushViewRange('0ms,15ms');
      const outer = await collectQueries();
      const outerSearch = await collectQueries('C');

      await querier.pushViewRange('5ms,15ms');
      await collectQueries();
      await collectQueries('C');
      await querier.popViewRange();
      expect((await querier.getStatus()).viewRanges).toHaveLength(1);
      expect(await collectQueries()).toEqual(outer);
      expect(await collectQueries('C')).toEqual(outerSearch);

      await querier.pushViewRange('5ms,15ms');
      await collectQueries();
      await querier.clearViewRange();
      expect((await querier.getStatus()).viewRanges).toEqual([]);
      expect(await collectQueries()).toEqual(baseline);
    });
  });

  describe('search', function () {
    // Helper to collect all function names in a call tree
    function collectTreeNames(node: {
      name: string;
      children?: { name: string; children?: unknown[] }[];
    }): string[] {
      const names: string[] = [node.name];
      if (node.children) {
        for (const child of node.children) {
          names.push(
            ...collectTreeNames(child as Parameters<typeof collectTreeNames>[0])
          );
        }
      }
      return names;
    }

    it('threadSamplesTopDown with search only shows branches containing the search term', async function () {
      // Two separate call trees:
      //   A → B → C (3 samples)
      //   X → Y → Z (2 samples)
      const { profile } = getProfileFromTextSamples(`
        0   1   2   3   4
        A   A   A   X   X
        B   B   B   Y   Y
        C   C   C   Z   Z
      `);

      const store = storeWithProfile(profile);
      const querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );

      const result = await querier.threadSamplesTopDown(
        undefined,
        undefined,
        false,
        'X'
      );

      expect(result.search).toBe('X');
      const names = collectTreeNames(result.regularCallTree);
      expect(names).toContain('X');
      expect(names).toContain('Y');
      expect(names).toContain('Z');
      expect(names).not.toContain('A');
      expect(names).not.toContain('B');
      expect(names).not.toContain('C');
    });

    it('threadSamplesBottomUp with search only shows branches containing the search term', async function () {
      const { profile } = getProfileFromTextSamples(`
        0   1   2   3   4
        A   A   A   X   X
        B   B   B   Y   Y
        C   C   C   Z   Z
      `);

      const store = storeWithProfile(profile);
      const querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );

      const result = await querier.threadSamplesBottomUp(
        undefined,
        undefined,
        false,
        'X'
      );

      expect(result.search).toBe('X');
      const names = result.invertedCallTree
        ? collectTreeNames(result.invertedCallTree)
        : [];
      // Bottom-up tree roots by leaf function — X branch leaves should appear
      expect(names.some((n) => ['X', 'Y', 'Z'].includes(n))).toBe(true);
      expect(names).not.toContain('A');
      expect(names).not.toContain('B');
      expect(names).not.toContain('C');
    });

    it('threadSamples with search filters the top functions list', async function () {
      const { profile } = getProfileFromTextSamples(`
        0   1   2   3   4
        A   A   A   X   X
        B   B   B   Y   Y
        C   C   C   Z   Z
      `);

      const store = storeWithProfile(profile);
      const querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );

      const result = await querier.threadSamples(undefined, false, 'X');

      expect(result.search).toBe('X');
      const allNames = [
        ...result.topFunctionsByTotal.map((f) => f.name),
        ...result.topFunctionsBySelf.map((f) => f.name),
      ];
      expect(allNames.some((n) => ['X', 'Y', 'Z'].includes(n))).toBe(true);
      expect(allNames).not.toContain('A');
      expect(allNames).not.toContain('B');
      expect(allNames).not.toContain('C');
    });

    it('search does not persist to subsequent calls', async function () {
      const { profile } = getProfileFromTextSamples(`
        0   1   2   3   4
        A   A   A   X   X
        B   B   B   Y   Y
        C   C   C   Z   Z
      `);

      const store = storeWithProfile(profile);
      const querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );

      // Call with search
      await querier.threadSamplesTopDown(undefined, undefined, false, 'X');

      // Call without search — should restore and show all branches
      const result = await querier.threadSamplesTopDown();
      const names = collectTreeNames(result.regularCallTree);
      expect(names).toContain('A');
      expect(names).toContain('X');
      expect(result.search).toBeUndefined();
    });
  });

  describe('view settings from the UI', function () {
    function setup(textSamples: string) {
      const { profile } = getProfileFromTextSamples(textSamples);
      const store = storeWithProfile(profile);
      const querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );
      return { store, querier };
    }

    function rootNames(node: CallTreeNode): string[] {
      return node.children.map((child) => child.name);
    }

    it('excludes idle samples unless asked, whatever the UI shows', async function () {
      const { store, querier } = setup(`
        0   1   2   3
        A   A   A   A
        B   B   B   Idle[cat:Idle]
      `);
      expect(getIncludeIdleSamples(store.getState())).toBe(true);

      const activeOnly = await querier.threadSamplesTopDown();
      expect(activeOnly.activeOnly).toBe(true);
      expect(activeOnly.regularCallTree.children[0].totalSamples).toBe(3);

      const withIdle = await querier.threadSamplesTopDown(
        undefined,
        undefined,
        true
      );
      expect(withIdle.regularCallTree.children[0].totalSamples).toBe(4);

      store.dispatch(changeIncludeIdleSamples(false));
      const withIdleHiddenInUI = await querier.threadSamplesTopDown(
        undefined,
        undefined,
        true
      );
      expect(withIdleHiddenInUI.regularCallTree.children[0].totalSamples).toBe(
        4
      );
      expect(getIncludeIdleSamples(store.getState())).toBe(false);
    });

    it('shows a top-down tree when the call tree is inverted in the UI', async function () {
      const { store, querier } = setup(`
        0   1
        A   A
        B   C
      `);
      store.dispatch(changeInvertCallstack(true));

      const topDown = await querier.threadSamplesTopDown();
      expect(rootNames(topDown.regularCallTree)).toEqual(['A']);

      const bottomUp = await querier.threadSamplesBottomUp();
      expect(rootNames(ensureExists(bottomUp.invertedCallTree)).sort()).toEqual(
        ['B', 'C']
      );
      expect(getInvertCallstack(store.getState())).toBe(true);
    });

    it('ignores the implementation filter of the UI', async function () {
      const { store, querier } = setup(`
        0   1
        A   A
        Bjs Cjs
        D   E
      `);
      store.dispatch(changeImplementationFilter('js'));

      const topDown = await querier.threadSamplesTopDown();
      expect(rootNames(topDown.regularCallTree)).toEqual(['A']);
      expect(getImplementationFilter(store.getState())).toBe('js');
    });

    it('ignores the preview selection of the UI', async function () {
      const { store, querier } = setup(`
        0   1   2   3
        A   A   A   A
        B   B   C   C
      `);
      store.dispatch(
        updatePreviewSelection({
          isModifying: false,
          selectionStart: 0,
          selectionEnd: 1.5,
        })
      );

      const topDown = await querier.threadSamplesTopDown();
      expect(topDown.regularCallTree.children[0].totalSamples).toBe(4);
      expect(getPreviewSelection(store.getState())).not.toBeNull();
    });
  });

  describe('counters', function () {
    function profileWithMemoryCounter() {
      const { profile } = getProfileFromTextSamples(`
        0  1  2
        A  A  A
        B  B  B
      `);
      const counter = getCounterForThread(profile.threads[0], 0, {
        name: 'malloc',
        category: 'Memory',
        hasCountNumber: true,
      });
      profile.counters = [counter];
      return { profile, counter };
    }

    function querierFor(profile: Parameters<typeof storeWithProfile>[0]) {
      const store = storeWithProfile(profile);
      return new ProfileQuerier(store, getProfileRootRange(store.getState()));
    }

    it('counterList returns a schema-driven summary per counter', async function () {
      const { profile, counter } = profileWithMemoryCounter();
      const result = await querierFor(profile).counterList();

      expect(result.counters).toHaveLength(1);
      expect(result.counters[0].counterHandle).toBe('c-0');
      expect(result.counters[0].label).toBe('Memory');
      expect(result.counters[0].pid).toBe(counter.pid);
      expect(result.counters[0].processIndex).toBeGreaterThanOrEqual(0);
      expect(result.counters[0].processName).toBeTruthy();
      expect(
        result.counters[0].stats.some((s) => s.source === 'count-range')
      ).toBe(true);
    });

    it('orders counters by display.sortWeight, not profile order', async function () {
      const { profile } = getProfileFromTextSamples(`
        0  1  2
        A  A  A
      `);
      // Listed Memory-first, but Bandwidth (sortWeight 10) should sort before
      // Memory (sortWeight 20), matching the timeline track order.
      const memory = getCounterForThread(profile.threads[0], 0, {
        name: 'malloc',
        category: 'Memory',
      });
      const bandwidth = getCounterForThread(profile.threads[0], 0, {
        name: 'eth0',
        category: 'Bandwidth',
      });
      profile.counters = [memory, bandwidth];

      const result = await querierFor(profile).counterList();

      expect(result.counters.map((c) => c.label)).toEqual([
        'Bandwidth',
        'Memory',
      ]);
      expect(result.counters.map((c) => c.counterHandle)).toEqual([
        'c-1',
        'c-0',
      ]);
    });

    it('profileInfo nests each counter under its owning process', async function () {
      const { profile, counter } = profileWithMemoryCounter();
      const info = await querierFor(profile).profileInfo();

      const owningProcess = info.processes.find((p) => p.pid === counter.pid);
      expect(owningProcess).toBeDefined();
      expect(owningProcess!.counters?.map((c) => c.counterHandle)).toEqual([
        'c-0',
      ]);
    });

    it('counterInfo resolves a counter by handle', async function () {
      const { profile } = profileWithMemoryCounter();
      const info = await querierFor(profile).counterInfo('c-0');

      expect(info.counterHandle).toBe('c-0');
      expect(info.description).toBe('My Description');
      expect(info.sampleCount).toBeGreaterThan(0);
    });

    it('counterInfo throws for an unknown handle', async function () {
      const { profile } = profileWithMemoryCounter();
      await expect(querierFor(profile).counterInfo('c-9')).rejects.toThrow(
        'Unknown counter c-9'
      );
    });

    it('returns no counters for a profile without any', async function () {
      const { profile } = getProfileFromTextSamples(`
        0  1  2
        A  A  A
      `);

      const querier = querierFor(profile);
      const list = await querier.counterList();

      expect(list.counters).toEqual([]);
      await expect(querier.counterInfo('c-0')).rejects.toThrow(
        'Unknown counter c-0'
      );
    });

    it('reports counter values over time', async function () {
      const { profile } = getProfileFromTextSamples(`
        0  1  2  3  4  5  6  7  8  9
        A  A  A  A  A  A  A  A  A  A
      `);
      const counter = getCounterForThreadWithSamples(
        profile.threads[0],
        0,
        {
          count: [0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000],
          length: 10,
        },
        'malloc',
        'Memory'
      );
      profile.counters = [counter];

      const info = await querierFor(profile).counterInfo('c-0');

      expect(info.overTime.length).toBeGreaterThan(0);
      // Accumulated counters report a per-bucket level, delta, and share of peak.
      expect(info.overTime.every((b) => b.delta !== undefined)).toBe(true);
      expect(info.overTime.every((b) => b.percentage !== undefined)).toBe(true);
      expect(info.overTime[0].startTimeName).toMatch(/^ts-/);
      // Memory only grows here, so the last level is at least the first.
      const first = info.overTime[0].value;
      const last = info.overTime[info.overTime.length - 1].value;
      expect(last).toBeGreaterThanOrEqual(first);
      // The sparkline is of fixed width.
      expect(info.graph.length).toBe(50);
    });

    it('renders a zero delta as a bare "0", without sign or unit', async function () {
      const { profile } = getProfileFromTextSamples(`
        0  1  2  3  4
        A  A  A  A  A
      `);
      const counter = getCounterForThreadWithSamples(
        profile.threads[0],
        0,
        { count: [0, 0, 0, 0, 0], length: 5 },
        'malloc',
        'Memory'
      );
      profile.counters = [counter];

      const info = await querierFor(profile).counterInfo('c-0');

      // Memory never changes here, so every bucket's delta is zero.
      expect(info.overTime.length).toBeGreaterThan(0);
      for (const bucket of info.overTime) {
        expect(bucket.delta).toBe(0);
        expect(bucket.formattedDelta).toBe('0');
      }
    });

    it('gives the graph a fixed width, wider than the over-time buckets', async function () {
      const columns = Array.from({ length: 60 }, (_, i) => i);
      const { profile } = getProfileFromTextSamples(
        `${columns.join('  ')}\n${columns.map(() => 'A').join('  ')}`
      );
      const counter = getCounterForThreadWithSamples(
        profile.threads[0],
        0,
        { count: columns.map(() => 1000), length: 60 },
        'malloc',
        'Memory'
      );
      profile.counters = [counter];

      const info = await querierFor(profile).counterInfo('c-0');

      expect(info.overTime.length).toBe(10);
      expect(info.graph.length).toBe(50);
    });

    it('reports a per-bucket amount (no delta) for rate counters', async function () {
      const { profile } = getProfileFromTextSamples(`
        0  1  2  3  4  5  6  7  8  9
        A  A  A  A  A  A  A  A  A  A
      `);
      const counter = getCounterForThreadWithSamples(
        profile.threads[0],
        0,
        { count: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90], length: 10 },
        'eth0',
        'Bandwidth'
      );
      profile.counters = [counter];

      const info = await querierFor(profile).counterInfo('c-0');

      expect(info.graphType).toBe('line-rate');
      expect(info.overTime.length).toBeGreaterThan(0);
      // Rate counters report an amount per bucket (no level/delta) and a share
      // of the range total.
      expect(info.overTime.every((b) => b.delta === undefined)).toBe(true);
      expect(info.overTime.every((b) => b.percentage !== undefined)).toBe(true);
      expect(info.graph.length).toBeGreaterThan(0);
    });

    it('reports range times relative to the profile start, not double-offset', async function () {
      // Profile that does not start at zero.
      const { profile } = getProfileFromTextSamples(`
        1000  1010  1020
        A     A     A
      `);
      const counter = getCounterForThread(profile.threads[0], 0, {
        name: 'malloc',
        category: 'Memory',
      });
      profile.counters = [counter];

      const info = await querierFor(profile).counterInfo('c-0');

      expect(info.rangeStart).not.toBeNull();
      // The first sample sits at the profile start, so this is 0, not 1000.
      expect(info.rangeStart).toBe(0);
      expect(info.context.rootRange.start).toBe(1000);
    });

    it('excludes the padded boundary samples when zoomed', async function () {
      const { profile } = getProfileFromTextSamples(`
        0  10  20  30  40
        A  A   A   A   A
      `);
      const counter = getCounterForThreadWithSamples(
        profile.threads[0],
        0,
        {
          time: [0, 10, 20, 30, 40],
          count: [0, 100, 100, 100, 100],
          length: 5,
        },
        'malloc',
        'Memory'
      );
      profile.counters = [counter];

      const querier = querierFor(profile);
      const startName = querier._timestampManager.nameForTimestamp(15);
      const endName = querier._timestampManager.nameForTimestamp(35);
      await querier.pushViewRange(`${startName},${endName}`);

      const info = await querier.counterInfo('c-0');

      // Only the samples at 20 and 30 are inside [15, 35]; the boundary samples
      // at 10 and 40 (which the counter selectors pad the range with) are not.
      expect(info.rangeSampleCount).toBe(2);
    });
  });

  describe('threadSamples', function () {
    it('searches all roots when choosing the heaviest stack', async function () {
      const { profile } = getProfileFromTextSamples(`
        0   1   2   3   4
        A   A   A   X   X
        B   C   D   Y   Y
      `);

      const store = storeWithProfile(profile);
      const state = store.getState();
      const rootRange = getProfileRootRange(state);
      const querier = new ProfileQuerier(store, rootRange);

      const samples = await querier.threadSamples();

      expect(samples.heaviestStack.selfSamples).toBe(2);
      expect(samples.heaviestStack.frames.map((frame) => frame.name)).toEqual([
        'X',
        'Y',
      ]);
    });
  });

  describe('networkActivity', function () {
    function querierWithNetwork() {
      const markers = [
        ...getNetworkMarkers({
          id: 1,
          uri: 'https://a.com/x',
          startTime: 0,
          fetchStart: 0,
          endTime: 40,
        }),
        ...getNetworkMarkers({
          id: 2,
          uri: 'https://b.com/y',
          startTime: 20,
          fetchStart: 20,
          endTime: 100,
        }),
      ];
      const profile = getProfileWithMarkers(markers);
      const store = storeWithProfile(profile);
      return new ProfileQuerier(store, getProfileRootRange(store.getState()));
    }

    it('profileInfo includes networkActivity when network markers exist', async function () {
      const info = await querierWithNetwork().profileInfo();
      expect(info.networkActivity).not.toBeNull();
      expect(info.networkActivity!.requestCount).toBe(2);
      expect(info.networkActivity!.slowest.length).toBeGreaterThan(0);
      expect(info.networkActivity!.slowest[0].markerHandle).toMatch(
        /^m-0-\d+$/
      );
    });

    it('threadInfo includes networkActivity for a thread with network markers', async function () {
      const info = await querierWithNetwork().threadInfo('t-0');
      expect(info.networkActivity).not.toBeNull();
      expect(info.networkActivity!.requestCount).toBe(2);
    });

    it('networkActivity is null when the profile has no network markers', async function () {
      const { profile } = getProfileFromTextSamples(`
        A  A  A
      `);
      const store = storeWithProfile(profile);
      const querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );
      const info = await querier.profileInfo();
      expect(info.networkActivity).toBeNull();
      const threadInfo = await querier.threadInfo('t-0');
      expect(threadInfo.networkActivity).toBeNull();
    });

    it('zoom narrows the in-flight numbers', async function () {
      const querier = querierWithNetwork();
      const full = await querier.profileInfo();
      const fullInFlight = full.networkActivity!.inFlightMs;

      // Zoom into a sub-range that only partly overlaps the requests.
      await querier.pushViewRange('50ms,80ms');
      const zoomed = await querier.profileInfo();

      expect(zoomed.networkActivity!.inFlightMs).toBeLessThan(fullInFlight);
    });
  });

  describe('threadMarkers', function () {
    function querierWithMarkers() {
      const profile = getProfileWithMarkers([
        ['Alpha', 10, null, { type: 'tracing', category: 'Test' }],
        ['Beta', 20, null, { type: 'tracing', category: 'Test' }],
        ['Gamma', 30, null, { type: 'tracing', category: 'Test' }],
        ['Delta', 40, null, { type: 'tracing', category: 'Test' }],
      ]);
      const store = storeWithProfile(profile);
      const rootRange = getProfileRootRange(store.getState());
      return {
        querier: new ProfileQuerier(store, rootRange),
        rootRange,
        store,
      };
    }

    it('restricts the default marker list to the committed (zoom) range', async function () {
      const { querier, rootRange } = querierWithMarkers();

      const full = await querier.threadMarkers('t-0');
      expect(full.totalMarkerCount).toBe(4);
      expect(full.filteredMarkerCount).toBe(4);
      // Not zoomed: no full-range baseline is reported.
      expect(full.fullRangeMarkerCount).toBeUndefined();

      // Zoom to a window that only contains the marker at 20ms.
      const startName = querier._timestampManager.nameForTimestamp(
        rootRange.start + 2
      );
      const endName = querier._timestampManager.nameForTimestamp(
        rootRange.start + 18
      );
      await querier.pushViewRange(`${startName},${endName}`);

      const zoomed = await querier.threadMarkers('t-0');
      expect(zoomed.totalMarkerCount).toBe(1);
      expect(zoomed.filteredMarkerCount).toBe(1);
      // Zoomed: the whole-profile baseline is surfaced alongside the in-view count.
      expect(zoomed.fullRangeMarkerCount).toBe(4);
      const zoomedNames = zoomed.byType.map((t) => t.markerName);
      expect(zoomedNames).toContain('Beta');
      expect(zoomedNames).not.toContain('Alpha');
      expect(zoomedNames).not.toContain('Delta');
    });

    it("neither uses nor changes the UI's marker search", async function () {
      const { querier, store } = querierWithMarkers();
      store.dispatch(changeMarkersSearchString('Alpha'));

      const all = await querier.threadMarkers('t-0');
      expect(all.filteredMarkerCount).toBe(4);
      const searched = await querier.threadMarkers('t-0', {
        searchString: 'Beta',
      });
      expect(searched.filteredMarkerCount).toBe(1);
      const crossThread = await querier.profileMarkers({
        searchString: 'Gamma',
      });
      expect(crossThread.markers.map(({ name }) => name)).toEqual(['Gamma']);

      expect(getMarkersSearchString(store.getState())).toBe('Alpha');
    });

    it('restricts the --list output to the committed (zoom) range', async function () {
      const { querier, rootRange } = querierWithMarkers();

      const startName = querier._timestampManager.nameForTimestamp(
        rootRange.start + 2
      );
      const endName = querier._timestampManager.nameForTimestamp(
        rootRange.start + 18
      );
      await querier.pushViewRange(`${startName},${endName}`);

      const zoomed = await querier.threadMarkers('t-0', { list: true });
      const listedNames = zoomed.flatMarkers!.map((m) => m.name);
      expect(listedNames).toEqual(['Beta']);
    });
  });

  describe('saveProfile', function () {
    it('strips embedded source contents like the web download', async function () {
      const { profile } = getProfileFromTextSamples(`
        A
        B
      `);
      const { stringArray } = profile.shared;
      profile.shared.sources = {
        length: 1,
        id: [null],
        filename: [stringArray.push('app.js') - 1],
        startLine: [1],
        startColumn: [1],
        sourceMapURL: [null],
        content: ['console.log("secret");'],
        generatedSource: [null],
      };
      const store = storeWithProfile(profile);
      const querier = new ProfileQuerierNode(
        store,
        getProfileRootRange(store.getState())
      );

      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'profiler-save-'));
      try {
        const outPath = path.join(dir, 'out.json');
        const result = await querier.saveProfile(outPath, false);
        expect(result.format).toBe('json');

        const saved = JSON.parse(fs.readFileSync(outPath, 'utf-8'));
        expect(saved.shared.sources.content).toEqual([null]);
        expect(saved.shared.sources.length).toBe(1);
        // The in-memory profile is untouched.
        expect(getProfile(store.getState()).shared.sources.content).toEqual([
          'console.log("secret");',
        ]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('permalink', function () {
    function querierWithSamples() {
      const { profile } = getProfileFromTextSamples(`
        0   10  20
        A   A   A
        B   B   B
        C   D   E
      `);
      const store = storeWithProfile(profile);
      const rootRange = getProfileRootRange(store.getState());
      return { store, querier: new ProfileQuerier(store, rootRange) };
    }

    it('rejects profiles that are not reachable by URL', async function () {
      const { store, querier } = querierWithSamples();
      await expect(querier.permalink()).rejects.toThrow(
        'Upload it with the "Share" button'
      );
      const nodeQuerier = new ProfileQuerierNode(
        store,
        getProfileRootRange(store.getState())
      );
      await expect(nodeQuerier.permalink()).rejects.toThrow(
        'Publishing from profiler-cli is not supported yet'
      );
    });

    it('builds a public URL that carries the session state', async function () {
      const { store, querier } = querierWithSamples();
      store.dispatch(profilePublished('abc123', 'my profile', null));
      await querier.threadSelect('t-0');
      await querier.pushViewRange('5,25');
      querier.filterPush({ type: 'merge', funcIndexes: [0] });

      const result = await querier.permalink();
      expect(result.shortUrl).toBeNull();
      const url = new URL(result.url);
      expect(url.origin).toBe('https://profiler.firefox.com');
      expect(url.pathname).toBe('/public/abc123/calltree/');
      expect(url.searchParams.get('thread')).toBe('0');
      // Zoom ranges are given in seconds and serialized as start + duration in ms.
      expect(url.searchParams.get('range')).toBe('5000m20000');
      expect(url.searchParams.get('transforms')).toBe('mf-0');
      expect(url.searchParams.get('profileName')).toBe('my profile');
    });

    it('layers ephemeral view settings on top of the session state', async function () {
      const { store, querier } = querierWithSamples();
      store.dispatch(profilePublished('abc123', 'my profile', null));
      // The CLI loader excludes idle samples by default, unlike the web.
      store.dispatch(changeIncludeIdleSamples(false));

      const result = await querier.permalink({
        tab: 'calltree',
        callTreeSearch: 'A',
        includeIdle: true,
        invertCallstack: true,
        sampleFilters: [{ type: 'merge', funcIndexes: [1] }],
      });
      const url = new URL(result.url);
      expect(url.searchParams.get('search')).toBe('A');
      expect(url.searchParams.has('hideIdleSamples')).toBe(false);
      expect(url.searchParams.has('invertCallstack')).toBe(true);
      expect(url.searchParams.get('transforms')).toBe('mf-1');

      // None of it leaks into the session.
      const status = await querier.getStatus();
      expect(status.filterStacks).toEqual([]);
      const plain = new URL((await querier.permalink()).url);
      expect(plain.searchParams.get('search')).toBeNull();
      expect(plain.searchParams.has('hideIdleSamples')).toBe(true);
      expect(plain.searchParams.has('invertCallstack')).toBe(false);
    });

    it('links to a marker view with the marker selected in its thread', async function () {
      const profile = getProfileWithMarkers(
        [['Parent marker', 10, null, { type: 'tracing', category: 'Test' }]],
        [['GPU marker', 20, null, { type: 'tracing', category: 'Test' }]]
      );
      const store = storeWithProfile(profile);
      store.dispatch(profilePublished('abc123', 'p', null));
      const querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );
      await querier.threadSelect('t-0');
      const markers = await querier.threadMarkers('t-1', { list: true });
      const handle = markers.flatMarkers![0].handle;

      const result = await querier.permalink({
        tab: 'marker-table',
        markerHandle: handle,
        markerSearch: 'GPU',
      });
      const url = new URL(result.url);
      expect(url.pathname).toBe('/public/abc123/marker-table/');
      expect(url.searchParams.get('thread')).toBe('1');
      expect(url.searchParams.get('marker')).toBe('0');
      expect(url.searchParams.get('markerSearch')).toBe('GPU');
    });

    it('supports from-url profiles', async function () {
      const { store, querier } = querierWithSamples();
      store.dispatch(
        triggerLoadingFromUrl('https://example.com/profiles/p.json.gz')
      );

      const result = await querier.permalink();
      expect(result.url).toStartWith(
        'https://profiler.firefox.com/from-url/https%3A%2F%2Fexample.com%2Fprofiles%2Fp.json.gz/calltree/'
      );
    });
  });

  describe('session context', function () {
    /**
     * Two GeckoMain threads in two processes: t-0 in the parent process and t-1
     * in the GPU process. Both threads are named "GeckoMain", so the process is
     * the only thing that tells them apart.
     */
    function querierWithTwoProcesses() {
      const profile = getProfileWithMarkers(
        [['Parent marker', 10, null, { type: 'tracing', category: 'Test' }]],
        [['GPU marker', 20, null, { type: 'tracing', category: 'Test' }]]
      );
      profile.threads[0].name = 'GeckoMain';
      profile.threads[0].pid = '111';
      profile.threads[0].processType = 'default';
      profile.threads[1].name = 'GeckoMain';
      profile.threads[1].pid = '222';
      profile.threads[1].processType = 'gpu';
      const store = storeWithProfile(profile);
      const rootRange = getProfileRootRange(store.getState());
      return new ProfileQuerier(store, rootRange);
    }

    it('names the process of each thread in the context', async function () {
      const querier = querierWithTwoProcesses();
      await querier.threadSelect('t-0');

      const { context } = await querier.profileInfo();
      expect(context.selectedThreadHandle).toBe('t-0');
      // The thread name alone ("GeckoMain") does not say which process this is.
      expect(context.selectedThreads).toEqual([
        { threadIndex: 0, name: 'GeckoMain', processName: 'Parent Process' },
      ]);
    });

    it('reports --thread alongside the untouched selection', async function () {
      const querier = querierWithTwoProcesses();
      await querier.threadSelect('t-0');

      const result = await querier.threadMarkers('t-1');
      // The body reports t-1, so the result-scoped fields must too, while the
      // selection stays on t-0 because `--thread` does not select anything.
      expect(result.threadHandle).toBe('t-1');
      expect(result.context.resultThreadHandle).toBe('t-1');
      expect(result.context.resultThreads).toEqual([
        { threadIndex: 1, name: 'GeckoMain', processName: 'GPU Process' },
      ]);
      expect(result.context.selectedThreadHandle).toBe('t-0');
      expect(result.context.selectedThreads).toEqual([
        { threadIndex: 0, name: 'GeckoMain', processName: 'Parent Process' },
      ]);
    });

    it('reports the queried marker thread alongside the selection', async function () {
      const querier = querierWithTwoProcesses();
      await querier.threadSelect('t-0');

      // Find the handle of the marker living in the GPU process thread.
      const markers = await querier.threadMarkers('t-1', { list: true });
      const gpuMarker = markers.flatMarkers!.find(
        (m) => m.name === 'GPU marker'
      );
      expect(gpuMarker).toBeDefined();

      const info = await querier.markerInfo(gpuMarker!.handle);
      expect(info.threadHandle).toBe('t-1');
      expect(info.context.resultThreadHandle).toBe('t-1');
      expect(info.context.resultThreads).toEqual([
        { threadIndex: 1, name: 'GeckoMain', processName: 'GPU Process' },
      ]);
      expect(info.context.selectedThreadHandle).toBe('t-0');
    });

    it('leaves the result-scoped fields empty without --thread', async function () {
      const querier = querierWithTwoProcesses();
      await querier.threadSelect('t-1');

      const { context } = await querier.threadMarkers();
      expect(context.selectedThreadHandle).toBe('t-1');
      expect(context.resultThreadHandle).toBeNull();
      expect(context.resultThreads).toEqual([]);
    });

    it('leaves the result-scoped fields empty when --thread names the selected thread', async function () {
      const querier = querierWithTwoProcesses();
      await querier.threadSelect('t-1');

      // Passing the thread that is already selected is not a divergence, so the
      // header must not grow a redundant "Selected:" segment.
      const { context } = await querier.threadMarkers('t-1');
      expect(context.selectedThreadHandle).toBe('t-1');
      expect(context.resultThreadHandle).toBeNull();
      expect(context.resultThreads).toEqual([]);
    });

    it('reports "profile logs --thread" alongside the selection', async function () {
      const querier = querierWithTwoProcesses();
      await querier.threadSelect('t-0');

      const { context } = await querier.profileLogs({ thread: 't-1' });
      expect(context.resultThreadHandle).toBe('t-1');
      expect(context.resultThreads).toEqual([
        { threadIndex: 1, name: 'GeckoMain', processName: 'GPU Process' },
      ]);
      expect(context.selectedThreadHandle).toBe('t-0');
    });

    it('reports the selected thread for "profile logs" across all threads', async function () {
      const querier = querierWithTwoProcesses();
      await querier.threadSelect('t-0');

      // Without --thread, "profile logs" spans every thread, so the selected
      // thread stays the right thing to report.
      const { context } = await querier.profileLogs();
      expect(context.selectedThreadHandle).toBe('t-0');
      expect(context.resultThreadHandle).toBeNull();
    });
  });

  describe('threadList', function () {
    // Three threads in two processes, with deliberately non-monotonic CPU so
    // sorting is observable: t-0 idles, t-1 is the busiest, t-2 is in between.
    function querierWithThreads() {
      const { profile } = getProfileFromTextSamples(
        'A  A  A',
        'B  B  B',
        'C  C  C'
      );
      profile.meta.sampleUnits = {
        time: 'ms',
        eventDelay: 'ms',
        threadCPUDelta: 'µs',
      };

      const setup = [
        {
          name: 'GeckoMain',
          processName: 'Parent Process',
          pid: '111',
          tid: 1,
          // First delta is ignored (no preceding interval), so this is 1ms.
          cpuDelta: [5000, 500, 500],
          instantMarkers: 1,
          // Threads with only instant markers can't tell a derived marker count
          // apart from the raw marker table length, so the busiest thread gets a
          // start/end pair: 2 raw rows that derive into 1 marker.
          intervalPairs: 0,
        },
        {
          name: 'Renderer',
          processName: 'GPU Process',
          pid: '222',
          tid: 2,
          cpuDelta: [0, 4000, 4000],
          instantMarkers: 2,
          intervalPairs: 1,
        },
        {
          name: 'Compositor',
          processName: 'Parent Process',
          pid: '111',
          tid: 3,
          cpuDelta: [0, 1000, 1000],
          instantMarkers: 2,
          intervalPairs: 0,
        },
      ];

      profile.threads.forEach((thread, index) => {
        const { name, processName, pid, tid, cpuDelta } = setup[index];
        const { instantMarkers, intervalPairs } = setup[index];
        thread.name = name;
        thread.processName = processName;
        thread.pid = pid;
        thread.tid = tid;
        thread.samples.threadCPUDelta = cpuDelta;
        addRawMarkersToThread(thread, profile.shared, [
          ...Array.from({ length: instantMarkers }, (_, i) => ({
            name: `Marker${index}-${i}`,
            startTime: i + 1,
            endTime: null,
            phase: INSTANT,
          })),
          ...Array.from({ length: intervalPairs }, (_, i) => [
            {
              name: `Interval${index}-${i}`,
              startTime: i + 1,
              endTime: null,
              phase: INTERVAL_START,
            },
            {
              name: `Interval${index}-${i}`,
              startTime: null,
              endTime: i + 2,
              phase: INTERVAL_END,
            },
          ]).flat(),
        ]);
      });

      const store = storeWithProfile(profile);
      return new ProfileQuerier(store, getProfileRootRange(store.getState()));
    }

    it('lists every thread as a flat table, busiest first by default', async function () {
      const result = await querierWithThreads().threadList();

      expect(result.type).toBe('thread-list');
      expect(result.totalThreadCount).toBe(3);
      expect(result.processCount).toBe(2);
      expect(result.sort).toBe('cpu');
      expect(result.hiddenByLimit).toBe(0);
      // Sorted by CPU: t-1 (8ms) > t-2 (2ms) > t-0 (1ms).
      expect(result.threads.map((t) => t.threadHandle)).toEqual([
        't-1',
        't-2',
        't-0',
      ]);

      const [renderer] = result.threads;
      expect(renderer.name).toBe('Renderer');
      expect(renderer.processName).toBe('GPU Process');
      expect(renderer.pid).toBe('222');
      expect(renderer.tid).toBe(2);
      expect(renderer.cpuMs).toBeCloseTo(8);
      expect(renderer.markerCount).toBe(3);
      // The default selection is the first thread, not the busiest one.
      expect(result.threads.map((t) => t.selected)).toEqual([
        false,
        false,
        true,
      ]);
    });

    it('supports the index, markers and name orderings', async function () {
      const querier = querierWithThreads();

      expect(
        (await querier.threadList({ sort: 'index' })).threads.map(
          (t) => t.threadHandle
        )
      ).toEqual(['t-0', 't-1', 't-2']);
      expect(
        (await querier.threadList({ sort: 'markers' })).threads.map(
          (t) => t.markerCount
        )
      ).toEqual([3, 2, 1]);
      // By process name first, then thread name.
      expect(
        (await querier.threadList({ sort: 'name' })).threads.map(
          (t) => `${t.processName}/${t.name}`
        )
      ).toEqual([
        'GPU Process/Renderer',
        'Parent Process/Compositor',
        'Parent Process/GeckoMain',
      ]);
    });

    it('filters with a search string over name, process name, pid and tid', async function () {
      const querier = querierWithThreads();

      const byThreadName = await querier.threadList({
        searchString: 'compositor',
      });
      expect(byThreadName.threads.map((t) => t.threadHandle)).toEqual(['t-2']);
      expect(byThreadName.searchQuery).toBe('compositor');
      // The unfiltered totals stay visible so the table says what it hid.
      expect(byThreadName.totalThreadCount).toBe(3);

      const byProcess = await querier.threadList({ searchString: 'Parent' });
      expect(byProcess.threads.map((t) => t.threadHandle)).toEqual([
        't-2',
        't-0',
      ]);

      const byPid = await querier.threadList({ searchString: '222' });
      expect(byPid.threads.map((t) => t.threadHandle)).toEqual(['t-1']);

      const noMatch = await querier.threadList({ searchString: 'nonesuch' });
      expect(noMatch.threads).toEqual([]);
    });

    it('applies --limit and reports how many rows it hid', async function () {
      const querier = querierWithThreads();

      const limited = await querier.threadList({ limit: 2 });
      expect(limited.threads.map((t) => t.threadHandle)).toEqual([
        't-1',
        't-2',
      ]);
      expect(limited.hiddenByLimit).toBe(1);

      // 0 means "no limit", like `thread network --limit 0`.
      const unlimited = await querier.threadList({ limit: 0 });
      expect(unlimited.threads).toHaveLength(3);
      expect(unlimited.hiddenByLimit).toBe(0);
    });

    it('reports the same marker count as threadMarkers for the same thread', async function () {
      const querier = querierWithThreads();

      const list = await querier.threadList();
      for (const item of list.threads) {
        const markers = await querier.threadMarkers(item.threadHandle);
        expect(item.markerCount).toBe(markers.totalMarkerCount);
      }
    });

    it('counts derived markers, not raw marker table rows', async function () {
      const querier = querierWithThreads();
      const rawMarkerCounts = getProfile(querier._store.getState()).threads.map(
        (thread) => thread.markers.length
      );

      const list = await querier.threadList();
      const renderer = list.threads.find((t) => t.threadHandle === 't-1');

      // t-1 carries 2 instant markers plus one start/end pair: 4 raw rows that
      // derive into 3 markers. Counting `thread.markers.length` instead would
      // report 4 and disagree with `thread markers`, which reports 3.
      expect(rawMarkerCounts[1]).toBe(4);
      expect(renderer!.markerCount).toBe(3);
      expect(renderer!.markerCount).not.toBe(rawMarkerCounts[1]);
    });
  });

  describe('profileMarkers', function () {
    // Three threads. The searched marker ("Gamma") exists only on t-2, which is
    // never the default selection — that is the "which process handled this?"
    // case `thread markers` cannot answer without a per-thread shell loop.
    function querierWithThreads() {
      const profile = getProfileWithMarkers(
        [['Alpha', 10, null]],
        [['Beta', 20, null]],
        [
          ['Gamma', 30, 40],
          ['Gamma', 50, null],
        ]
      );
      const store = storeWithProfile(profile);
      const rootRange = getProfileRootRange(store.getState());
      return { querier: new ProfileQuerier(store, rootRange), rootRange };
    }

    it('finds markers on a thread that is not the selected one', async function () {
      const { querier } = querierWithThreads();

      // Sanity check: the default (selected) thread has no Gamma at all, which
      // is why a cross-thread search is needed.
      const selectedOnly = await querier.threadMarkers(undefined, {
        searchString: 'Gamma',
        list: true,
      });
      expect(selectedOnly.filteredMarkerCount).toBe(0);

      const result = await querier.profileMarkers({ searchString: 'Gamma' });
      expect(result.type).toBe('profile-markers');
      expect(result.totalCount).toBe(2);
      expect(result.searchedThreadCount).toBe(3);
      expect(result.matchingThreadCount).toBe(1);
      expect(result.markers.map((m) => m.name)).toEqual(['Gamma', 'Gamma']);
      // Every row carries the thread it was found on — the added column.
      expect(result.markers.map((m) => m.threadHandle)).toEqual(['t-2', 't-2']);
      expect(result.byThread).toEqual([
        expect.objectContaining({ threadHandle: 't-2', count: 2 }),
      ]);
    });

    it('returns the same row fields as `thread markers --list`', async function () {
      const { querier } = querierWithThreads();

      const list = await querier.threadMarkers('t-2', {
        searchString: 'Gamma',
        list: true,
      });
      const cross = await querier.profileMarkers({ searchString: 'Gamma' });

      expect(list.flatMarkers).toHaveLength(2);
      // The shared FlatMarkerItem fields must agree row for row; the
      // cross-thread result adds thread/process identity on top.
      expect(
        cross.markers.map(
          ({ threadHandle, threadName, processName, pid, ...flat }) => flat
        )
      ).toEqual(list.flatMarkers);
    });

    it('aggregates matches across every thread and sorts chronologically', async function () {
      const profile = getProfileWithMarkers(
        [['Shared', 30, null]],
        [['Shared', 10, null]],
        [['Shared', 20, null]]
      );
      const store = storeWithProfile(profile);
      const querier = new ProfileQuerier(
        store,
        getProfileRootRange(store.getState())
      );

      const result = await querier.profileMarkers({ searchString: 'Shared' });
      expect(result.totalCount).toBe(3);
      expect(result.matchingThreadCount).toBe(3);
      // Merged into one timeline regardless of which thread each came from.
      expect(result.markers.map((m) => m.threadHandle)).toEqual([
        't-1',
        't-2',
        't-0',
      ]);
      // Reported relative to zeroAt (the earliest marker, at 10ms).
      expect(result.markers.map((m) => m.start)).toEqual([0, 10, 20]);
    });

    it('restricts the sweep with a thread handle', async function () {
      const { querier } = querierWithThreads();

      const result = await querier.profileMarkers({
        searchString: 'Gamma',
        thread: 't-0',
      });
      expect(result.searchedThreadCount).toBe(1);
      expect(result.totalCount).toBe(0);
      expect(result.markers).toEqual([]);
    });

    it('limits the rows returned but keeps the counts exact', async function () {
      const { querier } = querierWithThreads();

      const result = await querier.profileMarkers({
        searchString: 'Gamma',
        limit: 1,
      });
      expect(result.markers).toHaveLength(1);
      // The per-thread breakdown still reports both matches, so the
      // "which thread?" answer is never truncated by --limit.
      expect(result.totalCount).toBe(2);
      expect(result.byThread[0].count).toBe(2);
    });

    it('returns every match when no limit is given', async function () {
      const { querier } = querierWithThreads();

      // No default cap, matching `thread markers --list`: a filtered query
      // answers in full rather than silently dropping matches.
      const result = await querier.profileMarkers({ searchString: 'Gamma' });
      expect(result.markers).toHaveLength(2);
      expect(result.totalCount).toBe(2);
      expect(result.maxRowsClamped).toBeUndefined();
    });

    it('does not report a clamp when no rows were dropped', async function () {
      const { querier } = querierWithThreads();

      // A limit beyond MAX_PROFILE_MARKERS_ROWS cannot be delivered (the reply
      // would exceed V8's max string length), but this fixture has only 4
      // markers, so nothing is actually lost and nothing is reported.
      const result = await querier.profileMarkers({
        limit: MAX_PROFILE_MARKERS_ROWS + 1,
      });
      expect(result.maxRowsClamped).toBeUndefined();
      expect(result.totalCount).toBe(4);
      expect(result.markers).toHaveLength(4);
    });

    it('leaves a limit within the maximum untouched', async function () {
      const { querier } = querierWithThreads();

      const result = await querier.profileMarkers({ limit: 2 });
      expect(result.maxRowsClamped).toBeUndefined();
      expect(result.markers).toHaveLength(2);
    });

    it('respects the committed (zoom) range', async function () {
      const { querier } = querierWithThreads();

      // Marker starts are absolute: 10 (t-0), 20 (t-1), 30 and 50 (t-2).
      // Zoom past everything but the instant Gamma at 50ms.
      const startName = querier._timestampManager.nameForTimestamp(45);
      const endName = querier._timestampManager.nameForTimestamp(55);
      await querier.pushViewRange(`${startName},${endName}`);

      const result = await querier.profileMarkers({ searchString: 'Gamma' });
      // Only the instant Gamma at 50ms is in view. Its reported start is
      // relative to zeroAt (the earliest marker, at 10ms), so 40 rather than 50.
      expect(result.totalCount).toBe(1);
      expect(result.markers[0].start).toBe(40);
    });

    it('does not leak its search string into later queries', async function () {
      const { querier } = querierWithThreads();

      await querier.profileMarkers({ searchString: 'Gamma' });

      // A follow-up unfiltered query must see every marker again.
      const after = await querier.profileMarkers({});
      expect(after.totalCount).toBe(4);
      expect(after.matchingThreadCount).toBe(3);
    });
  });

  describe('markerInfoMulti', function () {
    async function querierWithMarkerHandles() {
      const profile = getProfileWithMarkers([
        ['Alpha', 10, null, { type: 'tracing', category: 'Test' }],
        ['Beta', 20, null, { type: 'tracing', category: 'Test' }],
        ['Gamma', 30, null, { type: 'tracing', category: 'Test' }],
        ['Delta', 40, null, { type: 'tracing', category: 'Test' }],
      ]);
      const store = storeWithProfile(profile);
      const rootRange = getProfileRootRange(store.getState());
      const querier = new ProfileQuerier(store, rootRange);
      const list = await querier.threadMarkers('t-0', { list: true });
      return {
        querier,
        handles: list.flatMarkers!.map((m) => m.handle),
      };
    }

    it('returns one record per handle, in the requested order', async function () {
      const { querier, handles } = await querierWithMarkerHandles();

      const result = await querier.markerInfoMulti([handles[2], handles[0]]);

      expect(result.type).toBe('marker-info-multi');
      expect(result.requested).toEqual([handles[2], handles[0]]);
      expect(result.markers.map((m) => m.name)).toEqual(['Gamma', 'Alpha']);
      expect(result.errors).toEqual([]);
    });

    it('expands an inclusive range of handles', async function () {
      const { querier, handles } = await querierWithMarkerHandles();

      const result = await querier.markerInfoMulti([
        `${handles[0]}..${handles[2]}`,
      ]);

      expect(result.requested).toEqual(handles.slice(0, 3));
      expect(result.markers.map((m) => m.name)).toEqual([
        'Alpha',
        'Beta',
        'Gamma',
      ]);
    });

    it('reports an unknown handle per handle and still returns the others', async function () {
      const { querier, handles } = await querierWithMarkerHandles();

      const result = await querier.markerInfoMulti([
        handles[0],
        'm-0-9999',
        'm-99-0',
        handles[1],
      ]);

      expect(result.markers.map((m) => m.name)).toEqual(['Alpha', 'Beta']);
      expect(result.errors).toEqual([
        { markerHandle: 'm-0-9999', error: 'Marker m-0-9999 not found' },
        { markerHandle: 'm-99-0', error: 'Unknown marker m-99-0' },
      ]);
    });

    it('rejects a malformed handle spec outright', async function () {
      const { querier } = await querierWithMarkerHandles();

      await expect(querier.markerInfoMulti(['not-a-handle'])).rejects.toThrow(
        'Invalid marker handle not-a-handle'
      );
    });

    describe('handles across threads', function () {
      async function querierWithTwoThreads() {
        const profile = getProfileWithMarkers(
          [
            ['Alpha', 10, null, { type: 'tracing', category: 'Test' }],
            ['Beta', 20, null, { type: 'tracing', category: 'Test' }],
          ],
          [
            ['Gamma', 30, null, { type: 'tracing', category: 'Test' }],
            ['Delta', 40, null, { type: 'tracing', category: 'Test' }],
          ]
        );
        const store = storeWithProfile(profile);
        const rootRange = getProfileRootRange(store.getState());
        return new ProfileQuerier(store, rootRange);
      }

      it('encodes the thread index in each handle', async function () {
        const querier = await querierWithTwoThreads();
        const first = await querier.threadMarkers('t-0', { list: true });
        const second = await querier.threadMarkers('t-1', { list: true });

        expect(first.flatMarkers!.map((m) => m.handle)).toEqual([
          'm-0-0',
          'm-0-1',
        ]);
        expect(second.flatMarkers!.map((m) => m.handle)).toEqual([
          'm-1-0',
          'm-1-1',
        ]);
      });

      it('resolves a handle without listing the markers first', async function () {
        const querier = await querierWithTwoThreads();

        const result = await querier.markerInfo('m-1-1');

        expect(result.name).toBe('Delta');
        expect(result.threadHandle).toBe('t-1');
      });

      it('resolves handles from a merged thread selection', async function () {
        const querier = await querierWithTwoThreads();
        const merged = await querier.threadMarkers('t-0,t-1', { list: true });
        const handles = merged.flatMarkers!.map((m) => m.handle);

        expect(handles).toHaveLength(4);
        for (const handle of handles) {
          expect(handle).toMatch(/^m-0\+1-\d+$/);
        }
        const result = await querier.markerInfoMulti(handles);
        expect(result.errors).toEqual([]);
        expect(result.markers.map((m) => m.name).sort()).toEqual([
          'Alpha',
          'Beta',
          'Delta',
          'Gamma',
        ]);
      });

      it('rejects a range that spans two threads', async function () {
        const querier = await querierWithTwoThreads();

        await expect(querier.markerInfoMulti(['m-0-1..m-1-0'])).rejects.toThrow(
          'start and end must be on the same thread'
        );
      });

      it('selects a marker and its thread', async function () {
        const querier = await querierWithTwoThreads();
        await querier.threadSelect('t-0');

        const result = await querier.markerSelect('m-1-1');

        expect(result.threadHandle).toBe('t-1');
        expect(result.marker).toMatchObject({
          markerHandle: 'm-1-1',
          name: 'Delta',
        });
        const status = await querier.getStatus();
        expect(status.selectedThreadHandle).toBe('t-1');
        expect(status.selectedMarker?.markerHandle).toBe('m-1-1');
      });

      function publishedQuerierOnTab(tab: 'calltree' | 'marker-table') {
        const profile = getProfileWithMarkers(
          [['Alpha', 10, null, { type: 'tracing', category: 'Test' }]],
          [['Gamma', 30, null, { type: 'tracing', category: 'Test' }]]
        );
        const store = storeWithProfile(profile);
        store.dispatch(profilePublished('abc123', 'my profile', null));
        store.dispatch(changeSelectedTab(tab));
        return new ProfileQuerier(store, getProfileRootRange(store.getState()));
      }

      it('makes later permalinks open the marker chart with the marker selected', async function () {
        const querier = publishedQuerierOnTab('calltree');

        await querier.markerSelect('m-1-0');

        const url = new URL((await querier.permalink()).url);
        expect(url.pathname).toBe('/public/abc123/marker-chart/');
        expect(url.searchParams.get('thread')).toBe('1');
        expect(url.searchParams.get('marker')).toBe('0');
      });

      it('keeps the marker table when it is the selected tab', async function () {
        const querier = publishedQuerierOnTab('marker-table');

        await querier.markerSelect('m-1-0');

        const url = new URL((await querier.permalink()).url);
        expect(url.pathname).toBe('/public/abc123/marker-table/');
        expect(url.searchParams.get('marker')).toBe('0');
      });

      it('refuses to select a marker outside the current view', async function () {
        const querier = await querierWithTwoThreads();
        await querier.pushViewRange('25ms,45ms');

        await expect(querier.markerSelect('m-0-0')).rejects.toThrow(
          'Marker m-0-0 is outside the current view'
        );
        const result = await querier.markerSelect('m-1-1');
        expect(result.marker.name).toBe('Delta');
      });

      it('refuses to select a marker past the end of its thread', async function () {
        const querier = await querierWithTwoThreads();

        await expect(querier.markerSelect('m-1-2')).rejects.toThrow(
          'Marker m-1-2 not found'
        );
      });
    });
  });

  describe('functionInfo', function () {
    function setupQuerier(profile: Profile) {
      const store = storeWithProfile(profile);
      return new ProfileQuerier(store, getProfileRootRange(store.getState()));
    }

    function getFuncHandleByName(profile: Profile, funcName: string) {
      const { funcTable, stringArray } = profile.shared;
      const funcIndexes = [];
      for (let funcIndex = 0; funcIndex < funcTable.length; funcIndex++) {
        if (stringArray[funcTable.name[funcIndex]] === funcName) {
          funcIndexes.push(funcIndex);
        }
      }
      expect(funcIndexes).toHaveLength(1);
      return getFunctionHandle(funcIndexes[0]);
    }

    it('returns no libraries for a function without native frames', async function () {
      const { profile } = getProfileFromTextSamples('A  B');
      const querier = setupQuerier(profile);

      const result = await querier.functionInfo(
        getFuncHandleByName(profile, 'A')
      );

      expect(result.libraries).toEqual([]);
      expect(result.fullName).toBe('A');
    });

    it('does not prefix fullName for a library function without native frames', async function () {
      // [lib:] without [address:] gives the func a library resource, but no
      // frame has an address, so there is no lib to report.
      const { profile } = getProfileFromTextSamples('A[lib:libxul.so]');
      const querier = setupQuerier(profile);

      const result = await querier.functionInfo(
        getFuncHandleByName(profile, 'A')
      );

      expect(result.resource?.name).toBe('libxul.so');
      expect(result.libraries).toEqual([]);
      expect(result.fullName).toBe('A');
    });

    it('returns a single library once, even with several frames in it', async function () {
      // Two different addresses give two frames for the same func and lib.
      const { profile } = getProfileFromTextSamples(
        'A[lib:libxul.so][address:10]  A[lib:libxul.so][address:20]'
      );
      expect(profile.shared.frameTable.length).toBe(2);
      const querier = setupQuerier(profile);

      const result = await querier.functionInfo(
        getFuncHandleByName(profile, 'A')
      );

      expect(result.libraries).toEqual([
        {
          name: 'libxul.so',
          path: '/path/to/libxul.so',
          debugName: 'libxul.so',
          debugPath: '/path/to/libxul.so',
          breakpadId: 'SOMETHING_FAKE',
        },
      ]);
      expect(result.fullName).toBe('libxul.so!A');
    });

    // https://github.com/firefox-devtools/profiler/issues/6270
    // Comparing two builds of libxul gives one func with frames from both
    // builds. Before, functionInfo returned whichever build came first, which
    // depended on the order of the input profiles.
    it.each([
      ['A then B', false, ['SOMETHING_FAKE', 'A_DIFFERENT_BUILD']],
      ['B then A', true, ['A_DIFFERENT_BUILD', 'SOMETHING_FAKE']],
    ])(
      'returns both builds of a library in a comparison profile (%s)',
      async function (_order, reverse, expectedBreakpadIds) {
        const profileA = getProfileFromTextSamples(
          'A[lib:libxul.so][address:10]'
        ).profile;
        const profileB = getProfileFromTextSamples(
          'A[lib:libxul.so][address:10]'
        ).profile;
        profileB.libs[0] = {
          ...profileB.libs[0],
          breakpadId: 'A_DIFFERENT_BUILD',
        };
        const profileState = stateFromLocation({
          pathname: '/public/fakehash1/',
          search: '?thread=0&v=3',
          hash: '',
        });
        const profiles = reverse ? [profileB, profileA] : [profileA, profileB];
        const { profile } = mergeProfilesForDiffing(profiles, [
          profileState,
          profileState,
        ]);
        const querier = setupQuerier(profile);

        const result = await querier.functionInfo(
          getFuncHandleByName(profile, 'A')
        );

        // Both builds are returned, in frame table order.
        expect(result.libraries.map((lib) => lib.breakpadId)).toEqual(
          expectedBreakpadIds
        );
        // Both builds have the same name, so the prefix doesn't depend on
        // the order.
        expect(result.fullName).toBe('libxul.so!A');
      }
    );
  });
});
