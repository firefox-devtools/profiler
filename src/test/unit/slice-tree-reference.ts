/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Copy of src/utils/slice-tree.ts at 3becfb1, the implementation this change
 * replaces, with two renames and the return type narrowed. Used as the
 * differential oracle: do not "fix" it.
 */

import type { Slice } from '../../utils/slice-tree';

function addIndexReference(
  threshold: number,
  cpuRatio: Float64Array,
  time: Float64Array<ArrayBuffer>,
  items: Slice[],
  parent: number | null,
  startIndex: number = 0,
  endIndex: number = cpuRatio.length - 1
) {
  let currentStartIndex = startIndex;
  while (true) {
    let currentEndIndex = endIndex;
    while (
      currentStartIndex < currentEndIndex &&
      cpuRatio[currentStartIndex + 1] < threshold
    ) {
      currentStartIndex++;
    }

    while (
      currentStartIndex < currentEndIndex &&
      cpuRatio[currentEndIndex] < threshold
    ) {
      currentEndIndex--;
    }

    if (currentStartIndex === currentEndIndex) {
      break;
    }

    const startTime = time[currentStartIndex];
    let sum = 0;
    let lastEndIndexWithAvgExceedingThreshold = currentStartIndex + 1;
    let lastEndIndexWithAvgExceedingThresholdAvg = threshold;
    let lastEndIndexWithAvgExceedingThresholdSum = 0;
    let timeBefore = startTime;
    for (let i = currentStartIndex + 1; i <= currentEndIndex; i++) {
      const timeAfter = time[i];
      const timeDelta = timeAfter - timeBefore;
      sum += cpuRatio[i] * timeDelta;
      if (timeAfter > startTime) {
        const avg = sum / (timeAfter - startTime);
        if (avg >= threshold) {
          lastEndIndexWithAvgExceedingThreshold = i;
          lastEndIndexWithAvgExceedingThresholdAvg = avg;
          lastEndIndexWithAvgExceedingThresholdSum = sum;
        }
      }
      timeBefore = timeAfter;
    }

    items.push({
      start: currentStartIndex,
      end: lastEndIndexWithAvgExceedingThreshold,
      avg: lastEndIndexWithAvgExceedingThresholdAvg,
      sum: lastEndIndexWithAvgExceedingThresholdSum,
      parent,
    });
    currentStartIndex = lastEndIndexWithAvgExceedingThreshold;
  }
}

export function getSlicesReference(
  thresholds: number[],
  cpuRatio: Float64Array,
  time: Float64Array<ArrayBuffer>,
  startIndex: number = 0,
  endIndex: number = cpuRatio.length - 1
): Slice[] {
  const firstThreshold = thresholds[0];
  const slices = new Array<Slice>();
  addIndexReference(
    firstThreshold,
    cpuRatio,
    time,
    slices,
    null,
    startIndex,
    endIndex
  );
  for (let i = 0; i < slices.length; i++) {
    const slice = slices[i];
    const nextThreshold = thresholds.find((thresh) => thresh > slice.avg);
    if (nextThreshold === undefined) {
      continue;
    }
    addIndexReference(
      nextThreshold,
      cpuRatio,
      time,
      slices,
      i,
      slice.start,
      slice.end
    );
  }
  return slices;
}
