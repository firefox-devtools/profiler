/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { getProfile } from 'firefox-profiler/selectors/profile';
import { getThreadSelectors } from 'firefox-profiler/selectors/per-thread';
import { parseFunctionHandle } from 'firefox-profiler/profile-query/function-map';
import { parseMarkerHandle } from 'firefox-profiler/profile-query/marker-map';
import type {
  IndexIntoFuncTable,
  MarkerIndex,
  State,
  ThreadIndex,
} from 'firefox-profiler/types';

/**
 * What a profiler-cli handle in an answer of the chat refers to.
 */
export type ChatHandleTarget =
  | { readonly type: 'thread'; readonly threadIndex: ThreadIndex }
  | { readonly type: 'function'; readonly funcIndex: IndexIntoFuncTable }
  | {
      readonly type: 'marker';
      readonly threadIndexes: Set<ThreadIndex>;
      readonly markerIndex: MarkerIndex;
    };

/**
 * Find what a thread, function or marker handle refers to in the loaded
 * profile, or null when it doesn't exist there.
 */
export function parseChatHandle(
  state: State,
  handle: string
): ChatHandleTarget | null {
  const profile = getProfile(state);
  const threadMatch = /^t-(\d+)$/.exec(handle);
  if (threadMatch !== null) {
    const threadIndex = Number(threadMatch[1]);
    return threadIndex < profile.threads.length
      ? { type: 'thread', threadIndex }
      : null;
  }
  try {
    if (handle.startsWith('f-')) {
      return {
        type: 'function',
        funcIndex: parseFunctionHandle(handle, profile.shared.funcTable.length),
      };
    }
    if (handle.startsWith('m-')) {
      const { threadIndexes, markerIndex } = parseMarkerHandle(
        handle,
        profile.threads.length
      );
      const markerCount =
        getThreadSelectors(threadIndexes).getFullMarkerList(state).length;
      return markerIndex < markerCount
        ? { type: 'marker', threadIndexes, markerIndex }
        : null;
    }
  } catch {
    // The parsers throw for handles that don't exist in the profile.
  }
  return null;
}
