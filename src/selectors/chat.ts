/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createSelector } from 'reselect';
import {
  getPreviewSelection,
  getProfileTimelineUnit,
  getZeroAt,
} from 'firefox-profiler/selectors/profile';
import {
  getAllCommittedRanges,
  getSelectedTab,
  getUrlState,
} from 'firefox-profiler/selectors/url-state';
import { urlFromState } from 'firefox-profiler/app-logic/url-handling';
import {
  selectedNodeSelectors,
  selectedThreadSelectors,
} from 'firefox-profiler/selectors/per-thread';
import { getFormattedTimelineValue } from 'firefox-profiler/profile-logic/committed-ranges';
import {
  getChatSelectedFunc,
  getChatSelectedNetworkMarker,
} from 'firefox-profiler/app-logic/profile-chat/view-context';
import { getChatTranscriptItems } from 'firefox-profiler/app-logic/profile-chat/providers/transcript';
import type {
  ChatConversation,
  ChatError,
  ChatProviderPreset,
  ChatState,
  ChatSuggestion,
  ChatTurnOutcome,
  ChatStatus,
  ChatTranscriptItem,
  ChatViewContextItem,
  Milliseconds,
  Selector,
  State,
  UrlState,
} from 'firefox-profiler/types';

export const getChat: Selector<ChatState> = (state) => state.chat;
export const getIsChatFeatureEnabled: Selector<boolean> = (state) =>
  getChat(state).isFeatureEnabled;
export const getIsChatOpen: Selector<boolean> = (state) =>
  getChat(state).isOpen;
export const getChatStatus: Selector<ChatStatus> = (state) =>
  getChat(state).status;
export const getChatError: Selector<ChatError | null> = (state) =>
  getChat(state).error;
export const getChatNotice: Selector<ChatTurnOutcome | null> = (state) =>
  getChat(state).notice;
export const getChatConversation: Selector<ChatConversation> = (state) =>
  getChat(state).conversation;
export const getChatStreamingText: Selector<string> = (state) =>
  getChat(state).streamingText;
export const getChatProviderPreset: Selector<ChatProviderPreset> = (state) =>
  getChat(state).providerPreset;
export const getChatProviderModel: Selector<string | null> = (state) =>
  getChat(state).providerModel;
export const getChatProviderBaseURL: Selector<string> = (state) =>
  getChat(state).providerBaseURL;
export const getChatHasCredentials: Selector<boolean> = (state) =>
  getChat(state).hasCredentials;
export const getChatConversationId: Selector<number> = (state) =>
  getChat(state).conversationId;
export const getChatDraft: Selector<string> = (state) => getChat(state).draft;

export const getChatViewBeforeTurn: Selector<UrlState | null> = (state) =>
  getChat(state).viewBeforeTurn;
const getChatViewAfterTurn: Selector<UrlState | null> = (state) =>
  getChat(state).viewAfterTurn;

/**
 * Whether the last turn changed the view, and the user is still looking at the
 * view it left, so that the one from before can be restored. The URLs tell
 * whether two views differ.
 */
export const getChatCanRestoreView: Selector<boolean> = createSelector(
  getChatViewBeforeTurn,
  getChatViewAfterTurn,
  getUrlState,
  (before, after, current) =>
    before !== null &&
    after !== null &&
    urlFromState(before) !== urlFromState(after) &&
    urlFromState(current) === urlFromState(after)
);

export const getIsChatTurnRunning: Selector<boolean> = (state) => {
  const status = getChatStatus(state);
  return status === 'streaming' || status === 'running-tool';
};

export const getChatTranscript: Selector<ChatTranscriptItem[]> = createSelector(
  getChatConversation,
  getChatTranscriptItems
);

const MAX_CHAT_SUGGESTIONS = 4;

const getChatSelectedFunctionName: Selector<string | null> = (state) =>
  getChatSelectedFunc(state) === null
    ? null
    : selectedNodeSelectors.getName(state);

// The marker selection only matters in the tabs that show it.
const getChatSelectedMarkerName: Selector<string | null> = (state) => {
  const tab = getSelectedTab(state);
  if (tab !== 'marker-chart' && tab !== 'marker-table') {
    return null;
  }
  return selectedThreadSelectors.getSelectedMarker(state)?.name ?? null;
};

/**
 * Starter questions for the empty chat. The ones about what the user is
 * looking at come first.
 */
export const getChatSuggestions: Selector<ChatSuggestion[]> = createSelector(
  (state: State) => getPreviewSelection(state) !== null,
  getChatSelectedFunctionName,
  getChatSelectedMarkerName,
  (state: State) => getChatSelectedNetworkMarker(state) !== null,
  getSelectedTab,
  (
    hasSelection,
    selectedFunctionName,
    selectedMarkerName,
    hasSelectedNetworkMarker,
    tab
  ) => {
    const suggestions: ChatSuggestion[] = [];
    if (hasSelection) {
      suggestions.push({ type: 'selected-range' });
    }
    if (selectedFunctionName !== null) {
      suggestions.push({
        type: 'selected-function',
        functionName: selectedFunctionName,
      });
    }
    if (selectedMarkerName !== null) {
      suggestions.push({
        type: 'selected-marker',
        markerName: selectedMarkerName,
      });
    }
    if (hasSelectedNetworkMarker) {
      suggestions.push({ type: 'selected-network-request' });
    }
    if (tab === 'marker-chart' || tab === 'marker-table') {
      suggestions.push({ type: 'longest-markers' });
    }
    // There are at most 3 suggestions above, so this one is always kept.
    suggestions.push(
      { type: 'main-problems' },
      { type: 'main-thread-functions' },
      { type: 'busiest-threads' }
    );
    return suggestions.slice(0, MAX_CHAT_SUGGESTIONS);
  }
);

function _formatRange(
  start: Milliseconds,
  end: Milliseconds,
  unit: string
): { start: string; end: string } {
  // Enough digits to tell the start and the end apart.
  const precision = (end - start) / 10;
  return {
    start: getFormattedTimelineValue(start, unit, precision),
    end: getFormattedTimelineValue(end, unit, precision),
  };
}

const getChatSelectedMarkerNameForStatus: Selector<string | null> = (state) =>
  selectedThreadSelectors.getSelectedMarker(state)?.name ?? null;

const getChatSelectedNetworkRequestName: Selector<string | null> = (state) => {
  const markerIndex = getChatSelectedNetworkMarker(state);
  return markerIndex === null
    ? null
    : selectedThreadSelectors.getMarkerGetter(state)(markerIndex).name;
};

/**
 * The parts of the view that each message tells the model about, see
 * view-context.ts, so that the user knows what "this" refers to. Times are
 * relative to the profile start, like in the timeline.
 */
export const getChatViewContext: Selector<ChatViewContextItem[]> =
  createSelector(
    selectedThreadSelectors.getFriendlyThreadName,
    getAllCommittedRanges,
    getPreviewSelection,
    getZeroAt,
    getProfileTimelineUnit,
    getChatSelectedFunctionName,
    getChatSelectedMarkerNameForStatus,
    getChatSelectedNetworkRequestName,
    (
      threadName,
      committedRanges,
      previewSelection,
      zeroAt,
      unit,
      functionName,
      markerName,
      networkRequestName
    ) => {
      const items: ChatViewContextItem[] = [
        { type: 'thread', name: threadName },
      ];
      if (committedRanges.length > 0) {
        const { start, end } = committedRanges[committedRanges.length - 1];
        items.push({
          type: 'committed-range',
          ..._formatRange(start, end, unit),
        });
      }
      if (previewSelection !== null) {
        items.push({
          type: 'preview-selection',
          ..._formatRange(
            previewSelection.selectionStart - zeroAt,
            previewSelection.selectionEnd - zeroAt,
            unit
          ),
        });
      }
      if (functionName !== null) {
        items.push({ type: 'function', name: functionName });
      }
      if (markerName !== null) {
        items.push({ type: 'marker', name: markerName });
      }
      if (networkRequestName !== null) {
        items.push({ type: 'network-request', name: networkRequestName });
      }
      return items;
    }
  );
