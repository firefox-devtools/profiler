/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export type Slice = {
  start: number;
  end: number;
  avg: number;
  sum: number;
  parent: number | null;
};

function lastIndexReaching(
  suffixMax: Float64Array,
  from: number,
  to: number,
  target: number
): number {
  let low = from;
  let high = to;
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2);
    if (suffixMax[mid] >= target) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low;
}

function scanEndpoint(
  threshold: number,
  cpuRatio: Float64Array,
  time: Float64Array<ArrayBuffer>,
  startIndex: number,
  scanEndIndex: number
): { end: number; avg: number; sum: number } {
  const startTime = time[startIndex];
  let sum = 0;
  let timeBefore = startTime;
  let end = startIndex + 1;
  let avg = threshold;
  let sumAtEnd = 0;
  for (let i = startIndex + 1; i <= scanEndIndex; i++) {
    const timeAfter = time[i];
    const timeDelta = timeAfter - timeBefore;
    sum += cpuRatio[i] * timeDelta;
    if (timeAfter > startTime) {
      const candidate = sum / (timeAfter - startTime);
      if (candidate >= threshold) {
        end = i;
        avg = candidate;
        sumAtEnd = sum;
      }
    }
    timeBefore = timeAfter;
  }
  return { end, avg, sum: sumAtEnd };
}

type ScanBuffers = {
  excess: Float64Array | null;
  suffixMax: Float64Array | null;
};

function buildPrefix(
  threshold: number,
  cpuRatio: Float64Array,
  time: Float64Array<ArrayBuffer>,
  startIndex: number,
  endIndex: number,
  buffers: ScanBuffers
): { excess: Float64Array; suffixMax: Float64Array; slack: number } {
  const length = endIndex - startIndex + 1;
  if (
    buffers.excess === null ||
    buffers.suffixMax === null ||
    buffers.excess.length < length
  ) {
    buffers.excess = new Float64Array(length);
    buffers.suffixMax = new Float64Array(length);
  }
  const excess = buffers.excess;
  const suffixMax = buffers.suffixMax;
  const abs = Math.abs;
  let magnitude = 0;
  excess[0] = 0;
  for (let i = startIndex + 1; i <= endIndex; i++) {
    const offset = i - startIndex;
    const timeDelta = time[i] - time[i - 1];
    const ratioTime = cpuRatio[i] * timeDelta;
    const term = ratioTime - threshold * timeDelta;
    excess[offset] = excess[offset - 1] + term;
    magnitude += abs(term) + abs(ratioTime) + abs(threshold * timeDelta);
  }
  const last = length - 1;
  suffixMax[last] = excess[last];
  for (let i = last - 1; i >= 0; i--) {
    const current = excess[i];
    const next = suffixMax[i + 1];
    suffixMax[i] = current > next ? current : next;
  }
  // Generous: lowering it can change the output.
  const slack = 64 * length * Number.EPSILON * magnitude;
  return { excess, suffixMax, slack };
}

function addIndexIntervalsExceedingThreshold(
  threshold: number,
  cpuRatio: Float64Array,
  time: Float64Array<ArrayBuffer>,
  items: Slice[],
  parent: number | null,
  startIndex: number,
  endIndex: number,
  buffers: ScanBuffers
) {
  // The trim only depends on endIndex, so it runs once.
  let currentEndIndex = endIndex;
  while (
    currentEndIndex > startIndex &&
    cpuRatio[currentEndIndex] < threshold
  ) {
    currentEndIndex--;
  }
  let currentStartIndex = startIndex;
  while (
    currentStartIndex < currentEndIndex &&
    cpuRatio[currentStartIndex + 1] < threshold
  ) {
    currentStartIndex++;
  }
  if (currentStartIndex >= currentEndIndex) {
    return;
  }

  const first = scanEndpoint(
    threshold,
    cpuRatio,
    time,
    currentStartIndex,
    currentEndIndex
  );
  items.push({ start: currentStartIndex, ...first, parent });
  currentStartIndex = first.end;
  if (currentStartIndex >= currentEndIndex) {
    return;
  }

  const base = currentStartIndex;
  const { excess, suffixMax, slack } = buildPrefix(
    threshold,
    cpuRatio,
    time,
    base,
    currentEndIndex,
    buffers
  );

  while (currentStartIndex < currentEndIndex) {
    while (
      currentStartIndex < currentEndIndex &&
      cpuRatio[currentStartIndex + 1] < threshold
    ) {
      currentStartIndex++;
    }
    if (currentStartIndex >= currentEndIndex) {
      break;
    }

    let scanEndIndex = currentEndIndex;
    if (Number.isFinite(slack)) {
      scanEndIndex =
        lastIndexReaching(
          suffixMax,
          currentStartIndex + 1 - base,
          currentEndIndex - base,
          excess[currentStartIndex - base] - slack
        ) + base;
    }

    const found = scanEndpoint(
      threshold,
      cpuRatio,
      time,
      currentStartIndex,
      scanEndIndex
    );
    items.push({ start: currentStartIndex, ...found, parent });
    currentStartIndex = found.end;
  }
}

export type SliceTree = {
  slices: Slice[];
  time: Float64Array<ArrayBuffer>;
};

export function getSlices(
  thresholds: number[],
  cpuRatio: Float64Array,
  time: Float64Array<ArrayBuffer>,
  startIndex: number = 0,
  endIndex: number = cpuRatio.length - 1
): SliceTree {
  const slices = new Array<Slice>();
  if (endIndex < startIndex) {
    return { slices, time };
  }
  const buffers: ScanBuffers = { excess: null, suffixMax: null };
  addIndexIntervalsExceedingThreshold(
    thresholds[0],
    cpuRatio,
    time,
    slices,
    null,
    startIndex,
    endIndex,
    buffers
  );
  for (let i = 0; i < slices.length; i++) {
    const slice = slices[i];
    const nextThreshold = thresholds.find((thresh) => thresh > slice.avg);
    if (nextThreshold === undefined) {
      continue;
    }
    addIndexIntervalsExceedingThreshold(
      nextThreshold,
      cpuRatio,
      time,
      slices,
      i,
      slice.start,
      slice.end,
      buffers
    );
  }
  return { slices, time };
}

function sliceToString(slice: Slice, time: Float64Array<ArrayBuffer>): string {
  const { avg, start, end } = slice;
  const startTime = time[start];
  const endTime = time[end];
  const duration = endTime - startTime;
  const sampleCount = end - start;
  return `${Math.round(avg * 100)}% for ${duration.toFixed(1)}ms (${sampleCount} samples): ${startTime.toFixed(1)}ms - ${endTime.toFixed(1)}ms`;
}

function appendSliceSubtree(
  slices: Slice[],
  startIndex: number,
  parent: number | null,
  childrenStartPerParent: Array<number | null>,
  interestingSliceIndexes: Set<number>,
  nestingDepth: number,
  time: Float64Array<ArrayBuffer>,
  s: string[]
) {
  for (let i = startIndex; i < slices.length; i++) {
    if (!interestingSliceIndexes.has(i)) {
      continue;
    }

    const slice = slices[i];
    if (slice.parent !== parent) {
      break;
    }

    s.push('  '.repeat(nestingDepth) + '- ' + sliceToString(slice, time));

    const childrenStart = childrenStartPerParent[i];
    if (childrenStart !== null) {
      appendSliceSubtree(
        slices,
        childrenStart,
        i,
        childrenStartPerParent,
        interestingSliceIndexes,
        nestingDepth + 1,
        time,
        s
      );
    }
  }
}

export function printSliceTree({ slices, time }: SliceTree): string[] {
  if (slices.length === 0) {
    return ['No significant activity.'];
  }

  const childrenStartPerParent = new Array(slices.length);
  const indexAndSumPerSlice = [];
  for (let i = 0; i < slices.length; i++) {
    childrenStartPerParent[i] = null;
    const { parent, sum } = slices[i];
    indexAndSumPerSlice.push({ i, sum });
    if (parent !== null && childrenStartPerParent[parent] === null) {
      childrenStartPerParent[parent] = i;
    }
  }
  indexAndSumPerSlice.sort((a, b) => b.sum - a.sum);
  const interestingSliceIndexes = new Set<number>();
  for (const { i } of indexAndSumPerSlice.slice(0, 20)) {
    let currentIndex: number | null = i;
    while (
      currentIndex !== null &&
      !interestingSliceIndexes.has(currentIndex)
    ) {
      interestingSliceIndexes.add(currentIndex);
      currentIndex = slices[currentIndex].parent;
    }
  }

  const s = new Array<string>();
  appendSliceSubtree(
    slices,
    0,
    null,
    childrenStartPerParent,
    interestingSliceIndexes,
    0,
    time,
    s
  );

  return s;
}
