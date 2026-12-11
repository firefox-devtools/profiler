/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  computeBucketFlameGraphData,
  makeBucketProfileBundle,
  makeSuiteFilteredThread,
} from 'firefox-profiler/profile-logic/benchmark/bucket-flame-graph-data';
import {
  addMarkersToThreadWithCorrespondingSamples,
  getProfileFromTextSamples,
} from '../fixtures/profiles/processed-profile';
import { StringTable } from 'firefox-profiler/utils/string-table';

describe('bucket flame graphs', function () {
  // Ten samples at times 0 to 9, all in the JS function "Ajs". Only the
  // samples at times 2, 3 and 4 are inside a measured "-sync" marker. The
  // other seven are inside the suite but outside the measured time.
  function setup() {
    const { profile, funcNamesDictPerThread } = getProfileFromTextSamples(
      'Ajs  Ajs  Ajs  Ajs  Ajs  Ajs  Ajs  Ajs  Ajs  Ajs'
    );
    // The benchmark code reads UserTiming names as string indexes, but the
    // test marker schema keeps them as strings, so they are interned here.
    const stringTable = StringTable.withBackingArray(
      profile.shared.stringArray
    );
    const userTiming = (name: string, start: number, end: number) =>
      [
        'UserTiming',
        start,
        end,
        {
          type: 'UserTiming',
          name: stringTable.indexForString(name),
          entryType: 'measure',
        },
      ] as any;
    addMarkersToThreadWithCorrespondingSamples(
      profile.threads[0],
      profile.shared,
      [userTiming('suite-Alpha', 0, 9), userTiming('Alpha-sync', 2, 5)]
    );
    const bundle = makeBucketProfileBundle(profile, 'speedometer');
    const funcIndex = funcNamesDictPerThread[0].Ajs;
    const flameGraphTotal = (thread: typeof bundle.thread) =>
      computeBucketFlameGraphData(
        bundle.profile,
        thread,
        funcIndex,
        bundle.categories,
        bundle.defaultCategory
      ).rootTotalSummary;
    return { bundle, flameGraphTotal };
  }

  it('only counts measured samples in the overall flame graph', function () {
    const { bundle, flameGraphTotal } = setup();
    expect(flameGraphTotal(bundle.thread)).toBe(3);
  });

  it('only counts measured samples in a suite flame graph', function () {
    const { bundle, flameGraphTotal } = setup();
    expect(flameGraphTotal(makeSuiteFilteredThread(bundle, 'Alpha'))).toBe(3);
  });
});
