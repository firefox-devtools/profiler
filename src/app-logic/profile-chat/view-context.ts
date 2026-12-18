/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  getPreviewSelection,
  getProfileRootRange,
} from 'firefox-profiler/selectors/profile';
import {
  getSelectedTab,
  getSelectedThreadIndexes,
} from 'firefox-profiler/selectors/url-state';
import {
  selectedNodeSelectors,
  selectedThreadSelectors,
} from 'firefox-profiler/selectors/per-thread';
import { getLeafFuncIndex } from 'firefox-profiler/profile-logic/profile-data';
import { getFunctionHandle } from 'firefox-profiler/profile-query/function-map';
import { getMarkerHandle } from 'firefox-profiler/profile-query/marker-map';
import type {
  CallNodePath,
  IndexIntoFuncTable,
  MarkerIndex,
  State,
} from 'firefox-profiler/types';

export const VIEW_CONTEXT_START = '<current_view>';

/**
 * Whether a call node path is the only root of the call tree. That node covers
 * the whole thread, and the call tree selects it by itself when the samples
 * have no deeper stacks, so it doesn't point at anything.
 */
function _isOnlyRoot(state: State, path: CallNodePath): boolean {
  if (path.length !== 1) {
    return false;
  }
  // The roots of the inverted tree are the functions that ran. The call tree
  // only has the roots with samples, unlike the call node table, which comes
  // from the stacks of all threads.
  return (
    !selectedThreadSelectors.getCallNodeInfo(state).isInverted() &&
    selectedThreadSelectors.getCallTree(state).getRoots().length === 1
  );
}

/**
 * The function of the selected call node, or null when the selected tab
 * doesn't show the call node selection, or when the selection is the only
 * root of the call tree.
 */
export function getChatSelectedFunc(state: State): IndexIntoFuncTable | null {
  switch (getSelectedTab(state)) {
    case 'calltree':
    case 'flame-graph':
    case 'stack-chart': {
      const path = selectedThreadSelectors.getSelectedCallNodePath(state);
      return path.length === 0 || _isOnlyRoot(state, path)
        ? null
        : getLeafFuncIndex(path);
    }
    default:
      return null;
  }
}

/**
 * The marker of the request selected in the network chart, or null when the
 * selected tab isn't the network chart. profiler-cli's `status` already
 * describes the selected marker of the marker chart and marker table.
 */
export function getChatSelectedNetworkMarker(state: State): MarkerIndex | null {
  return getSelectedTab(state) === 'network-chart'
    ? selectedThreadSelectors.getSelectedNetworkMarkerIndex(state)
    : null;
}

function _formatMs(time: number): string {
  return `${Math.round(time * 1000) / 1000}ms`;
}

function _describeSelections(state: State): string {
  const lines = [];
  const previewSelection = getPreviewSelection(state);
  if (previewSelection !== null) {
    // profiler-cli times are relative to the profile start.
    const zeroAt = getProfileRootRange(state).start;
    const range = `${_formatMs(previewSelection.selectionStart - zeroAt)},${_formatMs(previewSelection.selectionEnd - zeroAt)}`;
    lines.push(
      `Selected range in the timeline, not zoomed in: ${range}. Commands ignore it unless you run "zoom push ${range}".`
    );
  }
  const funcIndex = getChatSelectedFunc(state);
  if (funcIndex !== null) {
    lines.push(
      `Selected call node: ${getFunctionHandle(funcIndex)} ${selectedNodeSelectors.getName(state)}`
    );
  }
  const networkMarkerIndex = getChatSelectedNetworkMarker(state);
  if (networkMarkerIndex !== null) {
    const marker =
      selectedThreadSelectors.getMarkerGetter(state)(networkMarkerIndex);
    lines.push(
      `Selected network request: ${getMarkerHandle(getSelectedThreadIndexes(state), networkMarkerIndex)} ${marker.name}`
    );
  }
  return lines.map((line) => `${line}\n`).join('');
}

/**
 * Describe what the user is looking at, for the end of each user message.
 * `status` is the profiler-cli `status` output (selected thread and marker,
 * committed ranges, filters).
 */
export function buildViewContext(state: State, status: string): string {
  return `${VIEW_CONTEXT_START}\nSelected tab: ${getSelectedTab(state)}\n${_describeSelections(state)}${status}\n</current_view>`;
}
