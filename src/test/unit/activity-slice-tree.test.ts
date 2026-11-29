/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { getSlices, printSliceTree } from '../../utils/slice-tree';
import { getSlicesReference } from './slice-tree-reference';

function getSlicesEasy(threadCPUPercentage: number[]): string[] {
  const time = Float64Array.from(threadCPUPercentage, (_, i) => i);
  const cpuRatio = new Float64Array(threadCPUPercentage.map((p) => p / 100));
  const slices = getSlices([0.05, 0.2, 0.4, 0.6, 0.8], cpuRatio, time);
  return printSliceTree(slices);
}

describe('Activity slice tree', function () {
  it('allocates the right amount of slots', function () {
    expect(getSlicesEasy([0, 0, 6, 0, 0, 0])).toEqual([
      '- 6% for 1.0ms (1 samples): 1.0ms - 2.0ms',
    ]);
    expect(getSlicesEasy([0, 0, 100, 0, 100, 0, 100, 0, 0, 0])).toEqual([
      '- 60% for 5.0ms (5 samples): 1.0ms - 6.0ms',
      '  - 100% for 1.0ms (1 samples): 1.0ms - 2.0ms',
      '  - 100% for 1.0ms (1 samples): 3.0ms - 4.0ms',
      '  - 100% for 1.0ms (1 samples): 5.0ms - 6.0ms',
    ]);
    expect(
      getSlicesEasy([
        0, 0, 6, 0, 0, 0, 0, 34, 86, 34, 0, 0, 0, 0, 12, 9, 0, 0, 0, 7, 0,
      ])
    ).toEqual([
      '- 10% for 18.0ms (18 samples): 1.0ms - 19.0ms',
      '  - 51% for 3.0ms (3 samples): 6.0ms - 9.0ms',
      '    - 86% for 1.0ms (1 samples): 7.0ms - 8.0ms',
    ]);
  });

  it('keeps ancestors of interesting child slices', function () {
    const slices = [
      { start: 0, end: 1, avg: 0.1, sum: 1, parent: null },
      ...Array.from({ length: 19 }, () => ({
        start: 0,
        end: 1,
        avg: 0.2,
        sum: 10,
        parent: null,
      })),
      { start: 0, end: 1, avg: 0.9, sum: 1000, parent: 0 },
    ];

    expect(printSliceTree({ slices, time: Float64Array.of(0, 1) })).toEqual([
      '- 10% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '  - 90% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
      '- 20% for 1.0ms (1 samples): 0.0ms - 1.0ms',
    ]);
  });
});

function makeRandom(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('activity slice tree differential', function () {
  it('matches the previous implementation on random inputs', function () {
    const rand = makeRandom(1234567);
    for (let trial = 0; trial < 300; trial++) {
      const n = 8 + Math.floor(rand() * 200);
      const time = new Float64Array(n);
      const cpuRatio = new Float64Array(n);
      let t = 0;
      for (let i = 0; i < n; i++) {
        t += rand() < 0.2 ? 0 : 1 + Math.floor(rand() * 3);
        time[i] = t;
        cpuRatio[i] = Math.floor(rand() * 101) / 100;
      }
      const m = 1 + Math.floor(rand() * 4);
      const thresholds = [0.05 * m, 0.2 * m, 0.4 * m, 0.6 * m, 0.8 * m];
      const startIndex = Math.floor(rand() * (n - 2));
      const endIndex =
        startIndex + 1 + Math.floor(rand() * (n - 1 - startIndex));
      const useRange = rand() < 0.3;
      const actualSlices = useRange
        ? getSlices(thresholds, cpuRatio, time, startIndex, endIndex)
        : getSlices(thresholds, cpuRatio, time);
      const expectedSlices = useRange
        ? getSlicesReference(thresholds, cpuRatio, time, startIndex, endIndex)
        : getSlicesReference(thresholds, cpuRatio, time);
      expect({ trial, slices: actualSlices.slices }).toEqual({
        trial,
        slices: expectedSlices,
      });
    }
  });

  it('matches the previous implementation for non-finite ratios', function () {
    const cases = [
      {
        cpu: Float64Array.of(0.5, NaN, 0.5, 0.5),
        time: Float64Array.of(0, 1, 2, 3),
      },
      {
        cpu: Float64Array.of(0.5, Infinity, 0.5),
        time: Float64Array.of(0, 1, 2),
      },
      {
        cpu: Float64Array.of(0.5, -Infinity, 0.5),
        time: Float64Array.of(0, 1, 2),
      },
    ];
    for (const { cpu, time } of cases) {
      const thresholds = [0.2, 0.5];
      expect(getSlices(thresholds, cpu, time).slices).toEqual(
        getSlicesReference(thresholds, cpu, time)
      );
    }
  });

  it('returns no slices for inverted or empty ranges', function () {
    expect(
      getSlices([0.5], Float64Array.of(1, 1), Float64Array.of(0, 1), 1, 0)
        .slices
    ).toEqual([]);
    expect(
      getSlices([0.5], new Float64Array(0), new Float64Array(0)).slices
    ).toEqual([]);
  });
});

describe('activity slice tree ranges and boundaries', function () {
  it('matches the previous implementation around thresholds and tiny deltas', function () {
    const ulp = 0.2 + Math.pow(2, -55) - 0.2;
    const cases = [
      {
        cpu: Float64Array.of(0.2, 0.2 + ulp, 0.2 - ulp, 0.2 + ulp, 0.2),
        time: Float64Array.of(0, 250, 500, 750, 1000),
      },
      {
        cpu: Float64Array.of(0.5, 0.5, 0.5, 0.5),
        time: Float64Array.of(0, 1e-12, 2e-12, 3e-12),
      },
      {
        cpu: Float64Array.of(0.2, 0.2, 0.2, 0.2),
        time: Float64Array.of(1e12, 1e12 + 1, 1e12 + 2, 1e12 + 3),
      },
      {
        cpu: Float64Array.of(0.5, 0.5, 0.5, 0.5, 0.5),
        time: Float64Array.of(0, 0, 1, 1, 2),
      },
    ];
    for (const { cpu, time } of cases) {
      const thresholds = [0.2, 0.5];
      expect(getSlices(thresholds, cpu, time).slices).toEqual(
        getSlicesReference(thresholds, cpu, time)
      );
    }
  });

  it('matches the previous implementation for non-finite timestamps', function () {
    const cases = [
      { cpu: Float64Array.of(0.5, 0.5, 0.5), time: Float64Array.of(0, NaN, 2) },
      {
        cpu: Float64Array.of(0.5, 0.5, 0.5),
        time: Float64Array.of(0, Infinity, 2),
      },
    ];
    for (const { cpu, time } of cases) {
      const thresholds = [0.2];
      expect(getSlices(thresholds, cpu, time).slices).toEqual(
        getSlicesReference(thresholds, cpu, time)
      );
    }
  });

  it('matches the previous implementation when all samples exceed the threshold', function () {
    const time = Float64Array.of(1e12, 1e12 + 1, 1e12 + 3, 1e12 + 7);
    const cpuRatio = Float64Array.of(0.51, 0.52, 0.53, 0.54);
    const thresholds = [0.5];
    expect(getSlices(thresholds, cpuRatio, time).slices).toEqual(
      getSlicesReference(thresholds, cpuRatio, time)
    );
  });
});

describe('activity slice tree constant ratios', function () {
  it('matches the previous implementation at every threshold', function () {
    const thresholds = [0.05, 0.2, 0.4, 0.6, 0.8];
    for (const ratio of thresholds) {
      for (let n = 2; n <= 40; n++) {
        const time = Float64Array.from({ length: n }, (_, i) => i);
        const cpuRatio = new Float64Array(n).fill(ratio);
        expect(getSlices(thresholds, cpuRatio, time).slices).toEqual(
          getSlicesReference(thresholds, cpuRatio, time)
        );
      }
    }
  });
});

describe('activity slice tree larger and non-monotone inputs', function () {
  it('matches the previous implementation with negative time steps', function () {
    const rand = makeRandom(777);
    const thresholds = [0.05, 0.2, 0.4, 0.6, 0.8];
    for (let trial = 0; trial < 100; trial++) {
      const n = 200 + Math.floor(rand() * 800);
      const time = new Float64Array(n);
      const cpuRatio = new Float64Array(n);
      let t = 1000;
      for (let i = 0; i < n; i++) {
        time[i] = t;
        t +=
          rand() < 0.1
            ? -(1 + Math.floor(rand() * 5))
            : 1 + Math.floor(rand() * 5);
        cpuRatio[i] = Math.floor(rand() * 101) / 100;
      }
      expect(getSlices(thresholds, cpuRatio, time).slices).toEqual(
        getSlicesReference(thresholds, cpuRatio, time)
      );
    }
  });

  it('matches the previous implementation at 20k samples', function () {
    const n = 20_000;
    const time = new Float64Array(n);
    const cpuRatio = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      time[i] = i * 0.37;
      cpuRatio[i] = i % 211 < 4 ? 0.4 : 0.05;
    }
    const thresholds = [0.1, 0.2];
    expect(getSlices(thresholds, cpuRatio, time).slices).toEqual(
      getSlicesReference(thresholds, cpuRatio, time)
    );
  });

  it('matches the previous implementation when time goes backwards', function () {
    const cases = [
      {
        cpu: Float64Array.of(0.5, 0.2, 0.6, 0.5),
        time: Float64Array.of(0, 10, 5, 15),
      },
      {
        cpu: Float64Array.of(0.5, 0.5, 0.5, 0.5),
        time: Float64Array.of(0, 5, 4, 9),
      },
      {
        cpu: Float64Array.of(0.5, 0.5, 0.5, 0.5),
        time: Float64Array.of(0, 10, 5, 4),
      },
      {
        cpu: Float64Array.of(0.5, 0.5, 0, 0),
        time: Float64Array.of(0, 1, 2, 3),
      },
    ];
    for (const { cpu, time } of cases) {
      const thresholds = [0.2, 0.4];
      expect(getSlices(thresholds, cpu, time).slices).toEqual(
        getSlicesReference(thresholds, cpu, time)
      );
    }
  });
});

describe('activity slice tree near the threshold', function () {
  it('matches the previous implementation on large near-threshold inputs', function () {
    const rand = makeRandom(20261129);
    const thresholds = [0.05, 0.2, 0.4, 0.6, 0.8];
    for (let trial = 0; trial < 60; trial++) {
      const n = 200 + Math.floor(rand() * 2800);
      const time = new Float64Array(n);
      const cpuRatio = new Float64Array(n);
      const base = thresholds[Math.floor(rand() * thresholds.length)];
      const ulp = Math.pow(2, -52) * base;
      let t = 0;
      for (let i = 0; i < n; i++) {
        t += 1 + Math.floor(rand() * 3);
        time[i] = t;
        cpuRatio[i] = Math.max(0, base + (Math.floor(rand() * 7) - 3) * ulp);
      }
      expect({
        trial,
        slices: getSlices(thresholds, cpuRatio, time).slices,
      }).toEqual({
        trial,
        slices: getSlicesReference(thresholds, cpuRatio, time),
      });
    }
  });
});
