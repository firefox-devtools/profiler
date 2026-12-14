/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Screenshot queries for profiler-cli. Everything goes through the marker
 * schema: screenshot tracks come from the `timeline-screenshots` display
 * location, and images from fields with a `screenshot-data-url` format.
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  getCommittedRange,
  getGlobalTracks,
  getMarkerSchemaByName,
  getProfileRootRange,
  getStringTable,
  getZeroAt,
} from 'firefox-profiler/selectors/profile';
import { getThreadSelectors } from 'firefox-profiler/selectors/per-thread';
import { findScreenshotAtTime } from 'firefox-profiler/profile-logic/marker-data';
import { getScreenshotImageData } from 'firefox-profiler/profile-logic/marker-schema';
import { decodeDataUrl } from 'firefox-profiler/utils/base64';
import type { Store } from '../types/store';
import type {
  Marker,
  MarkerIndex,
  Milliseconds,
  StartEndRange,
  State,
  ThreadIndex,
} from 'firefox-profiler/types';
import type { ThreadMap } from './thread-map';
import type { MarkerMap } from './marker-map';
import type {
  SavedScreenshot,
  ScreenshotFrame,
  ScreenshotListResult,
  ScreenshotSaveResult,
  ScreenshotWindow,
  ScreenshotWindowSummary,
} from './types';

export const NO_SCREENSHOTS_IN_PROFILE_MESSAGE =
  'This profile has no screenshots. Firefox only records them when the "screenshots" profiler feature is enabled.';

/**
 * A screenshot track, with the indexes of its frames into the full marker list
 * of `threadIndexes`, sorted by start time. It's a single thread for the
 * timeline's tracks, and can be merged threads when the frames come from
 * marker handles of a merged thread selection.
 */
export type ScreenshotTrackFrames = {
  threadIndexes: Set<ThreadIndex>;
  window: ScreenshotWindow;
  markerIndexes: MarkerIndex[];
};

/**
 * How to narrow the frames of the current view. All times are absolute.
 */
export type ScreenshotSelection = {
  range?: StartEndRange;
  at?: Milliseconds;
  // Keeps the windows whose marker name contains it, case-insensitively.
  search?: string;
};

function makeScreenshotWindow(
  state: State,
  threadMap: ThreadMap,
  threadIndexes: Set<ThreadIndex>,
  name: string
): ScreenshotWindow {
  return {
    name,
    threadHandle: threadMap.handleForThreadIndexes(threadIndexes),
    threadName: getThreadSelectors(threadIndexes).getFriendlyThreadName(state),
  };
}

/**
 * Every screenshot track of the profile, in timeline order, with its frames in
 * the committed range. This includes the frames that only touch its edges, which
 * selectScreenshotFrames drops.
 */
export function getScreenshotTracks(
  store: Store,
  threadMap: ThreadMap
): ScreenshotTrackFrames[] {
  const state = store.getState();
  const tracks: ScreenshotTrackFrames[] = [];
  for (const globalTrack of getGlobalTracks(state)) {
    if (globalTrack.type !== 'screenshots') {
      continue;
    }
    const { threadIndex, markerName } = globalTrack;
    const indexesByName =
      getThreadSelectors(threadIndex).getRangeFilteredScreenshotIndexesByName(
        state
      );
    const threadIndexes = new Set([threadIndex]);
    tracks.push({
      threadIndexes,
      window: makeScreenshotWindow(state, threadMap, threadIndexes, markerName),
      markerIndexes: indexesByName.get(markerName) ?? [],
    });
  }
  return tracks;
}

/**
 * A frame stays on screen from its start until the next frame replaces it at
 * its end, so a frame that only touches the range at one of its edges was not
 * on screen during it.
 */
function isFrameOnScreenDuring(frame: Marker, range: StartEndRange): boolean {
  const { start, end } = frame;
  if (end === null) {
    return start >= range.start && start <= range.end;
  }
  if (range.start === range.end) {
    return start <= range.start && end > range.start;
  }
  return start < range.end && end > range.start;
}

/**
 * Check the --range and --at of a selection against the current view, and
 * clamp the --range to it, so that it is the range the frames are searched in.
 */
export function fitScreenshotSelectionToView(
  store: Store,
  selection: ScreenshotSelection
): ScreenshotSelection {
  const { range, at } = selection;
  const committedRange = getCommittedRange(store.getState());
  if (at !== undefined) {
    if (at < committedRange.start || at > committedRange.end) {
      throw new Error(
        'The --at time is outside the current view. Run "zoom pop" or "zoom clear" to widen it.'
      );
    }
  }
  if (range === undefined) {
    return selection;
  }
  if (range.end < committedRange.start || range.start > committedRange.end) {
    throw new Error(
      'The --range is outside the current view. Run "zoom pop" or "zoom clear" to widen it.'
    );
  }
  return {
    ...selection,
    range: {
      start: Math.max(range.start, committedRange.start),
      end: Math.min(range.end, committedRange.end),
    },
  };
}

/**
 * Narrow the frames of each track to the selection, dropping the tracks that
 * have no frame left. The selection must come from fitScreenshotSelectionToView.
 */
export function selectScreenshotFrames(
  store: Store,
  tracks: ScreenshotTrackFrames[],
  selection: ScreenshotSelection
): ScreenshotTrackFrames[] {
  const state = store.getState();
  const { range, at, search } = selection;
  const visibleRange = range ?? getCommittedRange(state);

  const lowerCaseSearch = search?.toLowerCase();
  const result: ScreenshotTrackFrames[] = [];
  for (const track of tracks) {
    if (
      lowerCaseSearch !== undefined &&
      !track.window.name.toLowerCase().includes(lowerCaseSearch)
    ) {
      continue;
    }

    const getMarker = getThreadSelectors(track.threadIndexes).getMarkerGetter(
      state
    );
    let markerIndexes;
    if (at === undefined) {
      markerIndexes = track.markerIndexes.filter((markerIndex) =>
        isFrameOnScreenDuring(getMarker(markerIndex), visibleRange)
      );
    } else {
      const frameIndex = findScreenshotAtTime(
        track.markerIndexes.map(getMarker),
        at
      );
      markerIndexes =
        frameIndex === null ? [] : [track.markerIndexes[frameIndex]];
    }

    if (markerIndexes.length > 0) {
      result.push({ ...track, markerIndexes });
    }
  }
  return result;
}

/**
 * Resolve marker handles to screenshot frames, grouped by track in the order
 * the handles were given. Throws for a handle that isn't a screenshot.
 */
export function getScreenshotFramesForHandles(
  store: Store,
  threadMap: ThreadMap,
  markerMap: MarkerMap,
  markerHandles: string[]
): ScreenshotTrackFrames[] {
  const state = store.getState();
  const markerSchemaByName = getMarkerSchemaByName(state);
  const tracksByKey = new Map<string, ScreenshotTrackFrames>();

  for (const markerHandle of markerHandles) {
    const { threadIndexes, threadsKey, markerIndex } =
      markerMap.markerForHandle(markerHandle);
    const threadSelectors = getThreadSelectors(threadIndexes);
    const marker = threadSelectors.getFullMarkerList(state)[markerIndex];
    if (
      !marker ||
      getScreenshotImageData(marker.data, markerSchemaByName) === null
    ) {
      const markerType = marker?.data?.type;
      const what =
        markerType === undefined
          ? 'is not a screenshot'
          : `is a "${markerType}" marker, not a screenshot`;
      throw new Error(
        `${markerHandle} ${what}. Run 'profiler-cli screenshot list' to find screenshot handles.`
      );
    }

    const key = `${threadsKey}:${marker.name}`;
    let track = tracksByKey.get(key);
    if (track === undefined) {
      track = {
        threadIndexes,
        window: makeScreenshotWindow(
          state,
          threadMap,
          threadIndexes,
          marker.name
        ),
        markerIndexes: [],
      };
      tracksByKey.set(key, track);
    }
    if (!track.markerIndexes.includes(markerIndex)) {
      track.markerIndexes.push(markerIndex);
    }
  }

  return [...tracksByKey.values()];
}

/**
 * List the frames of each track, cut at `limit` per track.
 */
export function collectScreenshotWindows(
  store: Store,
  markerMap: MarkerMap,
  tracks: ScreenshotTrackFrames[],
  limit: number | undefined
): ScreenshotListResult['windows'] {
  const state = store.getState();
  const zeroAt = getZeroAt(state);
  const markerSchemaByName = getMarkerSchemaByName(state);

  return tracks.map((track) => {
    const getMarker = getThreadSelectors(track.threadIndexes).getMarkerGetter(
      state
    );
    const listedIndexes =
      limit === undefined
        ? track.markerIndexes
        : track.markerIndexes.slice(0, limit);
    const frames: ScreenshotFrame[] = listedIndexes.map((markerIndex) => {
      const marker = getMarker(markerIndex);
      return {
        markerHandle: markerMap.handleForMarker(
          track.threadIndexes,
          markerIndex
        ),
        start: marker.start - zeroAt,
        duration: marker.end === null ? null : marker.end - marker.start,
        size: getScreenshotImageData(marker.data, markerSchemaByName)?.size,
      };
    });
    return { window: summarizeScreenshotTrack(store, track), frames };
  });
}

/**
 * Summarize a track with at least one frame.
 */
export function summarizeScreenshotTrack(
  store: Store,
  track: ScreenshotTrackFrames
): ScreenshotWindowSummary {
  const state = store.getState();
  const zeroAt = getZeroAt(state);
  const getMarker = getThreadSelectors(track.threadIndexes).getMarkerGetter(
    state
  );
  const markers = track.markerIndexes.map(getMarker);
  let end = -Infinity;
  for (const marker of markers) {
    end = Math.max(end, marker.end ?? marker.start);
  }
  return {
    ...track.window,
    frameCount: markers.length,
    start: markers[0].start - zeroAt,
    end: end - zeroAt,
    size: getScreenshotImageData(markers[0].data, getMarkerSchemaByName(state))
      ?.size,
  };
}

function extensionForMediaType(mediaType: string): string {
  // "image/svg+xml" -> "svg", "image/jpeg" -> "jpg"
  const subtype = mediaType.split('/')[1]?.split('+')[0] ?? '';
  if (subtype === 'jpeg') {
    return 'jpg';
  }
  return /^[a-z0-9]+$/.test(subtype) ? subtype : 'bin';
}

type ScreenshotFile = {
  file: SavedScreenshot;
  bytes: Uint8Array;
};

/**
 * Decode the image of every frame, and pick the file it goes to in the
 * `dirPath` directory: "<time>-<m-N>.<ext>", so that they sort by time and
 * never collide.
 */
function prepareScreenshotFiles(
  store: Store,
  markerMap: MarkerMap,
  tracks: ScreenshotTrackFrames[],
  dirPath: string
): Array<{ window: ScreenshotWindow; files: ScreenshotFile[] }> {
  const state = store.getState();
  const zeroAt = getZeroAt(state);
  const markerSchemaByName = getMarkerSchemaByName(state);
  const stringTable = getStringTable(state);

  // Zero-pad the seconds to the profile's width, so that "9.5s" doesn't sort
  // after "10.2s". Microseconds keep frames of the same millisecond in order,
  // since their handles don't sort numerically.
  const rootRange = getProfileRootRange(state);
  const secondsWidth = String(
    Math.floor((rootRange.end - rootRange.start) / 1000)
  ).length;
  const formatFileTime = (relativeMs: number) =>
    `${(relativeMs / 1000).toFixed(6).padStart(secondsWidth + 7, '0')}s`;

  return tracks.map((track) => {
    const getMarker = getThreadSelectors(track.threadIndexes).getMarkerGetter(
      state
    );
    const files = track.markerIndexes.map((markerIndex): ScreenshotFile => {
      const marker = getMarker(markerIndex);
      const markerHandle = markerMap.handleForMarker(
        track.threadIndexes,
        markerIndex
      );
      const imageData = getScreenshotImageData(marker.data, markerSchemaByName);
      const decoded =
        imageData === null
          ? null
          : decodeDataUrl(stringTable.getString(imageData.url));
      if (imageData === null || decoded === null) {
        throw new Error(`${markerHandle} has no readable screenshot image.`);
      }
      const start = marker.start - zeroAt;
      return {
        file: {
          path: path.join(
            dirPath,
            `${formatFileTime(start)}-${markerHandle}.${extensionForMediaType(decoded.mediaType)}`
          ),
          markerHandle,
          start,
          mimeType: decoded.mediaType,
          bytes: decoded.bytes.byteLength,
          size: imageData.size,
        },
        bytes: decoded.bytes,
      };
    });
    return { window: track.window, files };
  });
}

/**
 * Write the frames as image files into the `dirPath` directory, which is
 * created when missing. Files that already exist are overwritten: their names
 * come from the frame's time and handle, so in practice they hold the same
 * image.
 */
export function saveScreenshotFrames(
  store: Store,
  markerMap: MarkerMap,
  tracks: ScreenshotTrackFrames[],
  dirPath: string
): ScreenshotSaveResult {
  if (tracks.every((track) => track.markerIndexes.length === 0)) {
    throw new Error('No screenshots matched, nothing was saved.');
  }
  const stat = fs.statSync(dirPath, { throwIfNoEntry: false });
  if (stat !== undefined && !stat.isDirectory()) {
    throw new Error(`${dirPath} is a file, not a directory.`);
  }

  const windows = prepareScreenshotFiles(store, markerMap, tracks, dirPath);
  fs.mkdirSync(dirPath, { recursive: true });
  for (const { files } of windows) {
    for (const { file, bytes } of files) {
      fs.writeFileSync(file.path, bytes);
    }
  }

  return {
    type: 'screenshot-save',
    windows: windows.map(({ window, files }) => ({
      window,
      files: files.map(({ file }) => file),
    })),
  };
}
