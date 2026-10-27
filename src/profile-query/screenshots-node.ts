/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The Node-only half of the screenshot queries: writing the frames as image
 * files.
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  getMarkerSchemaByName,
  getProfileRootRange,
  getStringTable,
  getZeroAt,
} from 'firefox-profiler/selectors/profile';
import { getThreadSelectors } from 'firefox-profiler/selectors/per-thread';
import { getScreenshotImageData } from 'firefox-profiler/profile-logic/marker-schema';
import { decodeDataUrl } from 'firefox-profiler/utils/base64';
import { getMarkerHandle } from './marker-map';
import type { ScreenshotTrackFrames } from './screenshots';
import type {
  QuerierStore,
  SavedScreenshot,
  ScreenshotSaveResult,
  ScreenshotWindow,
} from './types';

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
 * `dirPath` directory: "<time>-<m-T-N>.<ext>", so that they sort by time and
 * never collide.
 */
function prepareScreenshotFiles(
  store: QuerierStore,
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
      const markerHandle = getMarkerHandle(track.threadIndexes, markerIndex);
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
  store: QuerierStore,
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

  const windows = prepareScreenshotFiles(store, tracks, dirPath);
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
