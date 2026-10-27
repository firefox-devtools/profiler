/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { formatThreadPageLoadResult } from 'firefox-profiler/profile-query/cli/formatters';
import type {
  SessionContext,
  ThreadPageLoadResult,
  WithContext,
} from 'firefox-profiler/profile-query/types';

function createContext(): SessionContext {
  return {
    selectedThreadHandle: 't-0',
    selectedThreads: [
      { threadIndex: 0, name: 'GeckoMain', processName: 'Parent Process' },
    ],
    resultThreadHandle: null,
    resultThreads: [],
    currentViewRange: null,
    rootRange: { start: 0, end: 3000 },
    callTreeSummaryStrategy: 'timing',
  };
}

function makeResult(
  context: SessionContext
): WithContext<ThreadPageLoadResult> {
  return {
    type: 'thread-page-load',
    context,
    threadHandle: 't-0',
    friendlyThreadName: 'GeckoMain',
    url: 'https://example.com/',
    navigationIndex: 1,
    navigationTotal: 1,
    navStartMs: 100,
    milestones: [
      { name: 'FCP', timeMs: 250.4567, markerHandle: 'm-0-1' },
      { name: 'Load', timeMs: 1234.5678, markerHandle: 'm-0-2' },
    ],
    resourceCount: 0,
    resourceAvgMs: null,
    resourceMaxMs: null,
    resourcesByType: [],
    topResources: [],
    totalSamples: 0,
    categories: [],
    jankTotal: 1,
    jankPeriods: [
      {
        startMs: 300.1234,
        durationMs: 80,
        markerHandle: 'm-0-3',
        startHandle: 'ts-1',
        endHandle: 'ts-2',
        topFunctions: [],
        categories: [],
      },
    ],
  };
}

describe('formatThreadPageLoadResult timestamps', function () {
  it('renders milestones and jank positions as fractional seconds', function () {
    const output = formatThreadPageLoadResult(makeResult(createContext()));
    expect(output).toMatch(/FCP m-0-1 .* 0\.250s$/m);
    expect(output).toMatch(/Load m-0-2 .* 1\.235s$/m);
    expect(output).toContain('Jank 1 (m-0-3)   at 0.300s   80ms duration');
  });

  it('adds digits as the view narrows', function () {
    const output = formatThreadPageLoadResult(
      makeResult({
        ...createContext(),
        currentViewRange: {
          start: 100,
          startName: 'ts-1',
          end: 110,
          endName: 'ts-2',
        },
      })
    );
    expect(output).toMatch(/FCP m-0-1 .* 0\.25046s$/m);
    expect(output).toContain('Jank 1 (m-0-3)   at 0.30012s   80ms duration');
  });
});
