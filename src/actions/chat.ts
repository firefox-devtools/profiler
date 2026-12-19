/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  getBaseURL,
  getModel,
  getProviderDisplayName,
  getStoredProviderPreset,
  getStoredProviderSettings,
  hasCompleteSettings,
  isChatFeatureEnabled,
  storeChatFeatureEnabled,
  storeProviderPreset,
  storeProviderSettings,
  type ChatProviderSettings,
} from 'firefox-profiler/app-logic/profile-chat/provider-settings';
import { buildViewContext } from 'firefox-profiler/app-logic/profile-chat/view-context';
import {
  describeUnknownChatError,
  type ChatProvider,
} from 'firefox-profiler/app-logic/profile-chat/providers/types';
import {
  getChatConversation,
  getChatDraft,
  getChatTranscript,
  getChatViewBeforeTurn,
  getChatProviderPreset,
  getChatConversationId,
  getChatProviderBaseURL,
  getChatProviderModel,
  getIsChatTurnRunning,
} from 'firefox-profiler/selectors/chat';
import {
  changeSelectedTab,
  updateUrlState,
} from 'firefox-profiler/actions/app';
import {
  changeSelectedFunctionIndex,
  changeSelectedMarker,
  changeSelectedThreads,
} from 'firefox-profiler/actions/profile-view';
import {
  getSelectedTab,
  getSelectedThreadsKey,
  getUrlState,
} from 'firefox-profiler/selectors/url-state';
import { getThreadsKey } from 'firefox-profiler/profile-logic/profile-data';
import { parseChatHandle } from 'firefox-profiler/app-logic/profile-chat/handles';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import type { Middleware } from 'redux';
import type {
  Action,
  ChatConversation,
  ChatError,
  ChatProviderPreset,
  ChatTurnOutcome,
  GetState,
  State,
  ThunkAction,
} from 'firefox-profiler/types';

// Limits how often streamed text is dispatched, to avoid a render per token.
const STREAMING_TEXT_THROTTLE_MS = 50;

type ChatTurn = {
  readonly controller: AbortController;
  readonly conversationId: number;
};

// The running turn of each store, keyed by its getState function, which the
// thunks and the middleware receive.
const _currentTurns: WeakMap<GetState, ChatTurn> = new WeakMap();

/**
 * Stop the running turn as soon as its conversation is gone, e.g. after "New
 * chat" or when another profile is loaded, so that its request doesn't keep
 * running and its commands don't run against the new state.
 */
export const stopChatTurnWithoutConversation: Middleware<{}, State> =
  (store) => (next) => (action) => {
    const result = next(action);
    const turn = _currentTurns.get(store.getState);
    if (
      turn !== undefined &&
      turn.conversationId !== getChatConversationId(store.getState())
    ) {
      turn.controller.abort();
    }
    return result;
  };

/**
 * Apply the chat settings stored in this browser, when the store is created.
 */
export function loadChatSettings(): ThunkAction<void> {
  return (dispatch) => {
    dispatch({
      type: 'CHANGE_CHAT_FEATURE_ENABLED',
      isEnabled: isChatFeatureEnabled(),
    });
    const preset = getStoredProviderPreset();
    // A new conversation, so that the empty one is in the preset's format.
    dispatch(
      _chatProviderChanged(preset, getStoredProviderSettings(preset), true)
    );
  };
}

/**
 * Show or hide the experimental chat, and remember the choice in this browser.
 */
export function setChatFeatureEnabled(isEnabled: boolean): ThunkAction<void> {
  return (dispatch) => {
    if (!isEnabled) {
      dispatch(cancelChatTurn());
    }
    storeChatFeatureEnabled(isEnabled);
    dispatch({ type: 'CHANGE_CHAT_FEATURE_ENABLED', isEnabled });
  };
}

export function openChat(): Action {
  return { type: 'OPEN_CHAT' };
}

export function closeChat(): Action {
  return { type: 'CLOSE_CHAT' };
}

export function updateChatDraft(text: string): Action {
  return { type: 'UPDATE_CHAT_DRAFT', text };
}

export function cancelChatTurn(): ThunkAction<void> {
  return (_dispatch, getState) => {
    _currentTurns.get(getState)?.controller.abort();
  };
}

export function resetChat(): ThunkAction<void> {
  return (dispatch) => {
    dispatch(cancelChatTurn());
    dispatch({ type: 'RESET_CHAT' });
  };
}

/**
 * Whether the current conversation can't continue with these settings.
 * Conversations aren't translated between providers, and some of their
 * content, such as encrypted reasoning, is only accepted by the model and
 * server that produced it.
 */
function _needsNewConversation(
  state: State,
  preset: ChatProviderPreset,
  settings: ChatProviderSettings
): boolean {
  return (
    preset !== getChatProviderPreset(state) ||
    getModel(preset, settings) !== getChatProviderModel(state) ||
    getBaseURL(preset, settings) !== getChatProviderBaseURL(state)
  );
}

function _chatProviderChanged(
  preset: ChatProviderPreset,
  settings: ChatProviderSettings,
  startsNewConversation: boolean
): Action {
  return {
    type: 'CHAT_PROVIDER_CHANGED',
    preset,
    model: getModel(preset, settings),
    baseURL: getBaseURL(preset, settings),
    hasCredentials: hasCompleteSettings(preset, settings),
    startsNewConversation,
  };
}

/**
 * Store the settings of a provider and select it. Selecting another provider,
 * model or server starts a new chat.
 */
export function saveChatProviderSettings(
  preset: ChatProviderPreset,
  settings: ChatProviderSettings
): ThunkAction<void> {
  return (dispatch, getState) => {
    const startsNewConversation = _needsNewConversation(
      getState(),
      preset,
      settings
    );
    if (startsNewConversation) {
      dispatch(cancelChatTurn());
    }
    storeProviderSettings(preset, settings);
    storeProviderPreset(preset);
    dispatch(_chatProviderChanged(preset, settings, startsNewConversation));
  };
}

/**
 * Forget the API key of a provider, keeping its other settings.
 */
export function forgetChatApiKey(
  preset: ChatProviderPreset
): ThunkAction<void> {
  return (dispatch, getState) => {
    const { apiKey: _apiKey, ...settings } = getStoredProviderSettings(preset);
    storeProviderSettings(preset, settings);
    if (preset === getChatProviderPreset(getState())) {
      dispatch(cancelChatTurn());
      dispatch(_chatProviderChanged(preset, settings, false));
    }
  };
}

/**
 * Send a message to the chat and run the turn: the model's response and any
 * profiler-cli commands it runs against the live store.
 */
export function sendChatMessage(text: string): ThunkAction<Promise<void>> {
  return _runChatTurn(text);
}

/**
 * Run a failed turn again. When it failed after its message was added to the
 * conversation, the conversation ends with that message or with the results of
 * the model's commands, so the turn continues from there. Otherwise the
 * message was put back in the message box, and it's sent again.
 */
export function retryChatTurn(): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const transcript = getChatTranscript(getState());
    const lastItem = transcript[transcript.length - 1];
    if (lastItem !== undefined && lastItem.type !== 'assistant') {
      await dispatch(_runChatTurn(null));
      return;
    }
    const draft = getChatDraft(getState()).trim();
    if (draft !== '') {
      await dispatch(_runChatTurn(draft));
    }
  };
}

// `text` is the new user message, or null to continue the conversation as it
// is.
function _runChatTurn(text: string | null): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const preset = getStoredProviderPreset();
    const settings = getStoredProviderSettings(preset);
    const startsNewConversation = _needsNewConversation(
      getState(),
      preset,
      settings
    );
    if (startsNewConversation || !hasCompleteSettings(preset, settings)) {
      // The settings changed in another tab.
      dispatch(_chatProviderChanged(preset, settings, startsNewConversation));
      return;
    }
    const conversationId = getChatConversationId(getState());
    if (getIsChatTurnRunning(getState())) {
      return;
    }
    // A turn whose conversation is gone, after "New chat" or a profile load,
    // is stopped.
    const previousTurn = _currentTurns.get(getState);
    if (previousTurn !== undefined) {
      if (previousTurn.conversationId === conversationId) {
        return;
      }
      previousTurn.controller.abort();
    }

    const store = { getState, dispatch };
    const controller = new AbortController();
    const turn = { controller, conversationId };
    _currentTurns.set(getState, turn);
    // Before anything async, so that the turn shows as running and a second
    // send is ignored while the turn is prepared.
    dispatch({
      type: text === null ? 'CHAT_TURN_RETRIED' : 'CHAT_MESSAGE_SENT',
      conversationId,
      viewBeforeTurn: getUrlState(getState()),
    });
    let isMessageAdded = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const cancelStreamingText = () => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    };

    // Replaced by the provider's own once it's loaded.
    let describeError: (error: unknown) => ChatError = describeUnknownChatError;

    // Runs the turn with the provider of the conversation's format. `wrap`
    // tags messages with that format for the actions.
    async function runTurn<M>(
      provider: ChatProvider<M>,
      history: M[],
      wrap: (messages: M[]) => ChatConversation
    ) {
      describeError = (error) => provider.describeError(error);
      // Loaded on demand to keep the SDK and commander out of the main bundle.
      const [engine, executor] = await Promise.all([
        import('firefox-profiler/app-logic/profile-chat/chat-engine'),
        import('firefox-profiler/app-logic/profile-chat/pq-browser-executor'),
      ]);

      let turnHistory = history;
      if (text !== null) {
        const status = await executor.getCurrentViewStatus(store);
        const userMessage = provider.makeUserMessage(
          text,
          buildViewContext(getState(), status)
        );
        dispatch({
          type: 'CHAT_TURN_STARTED',
          conversationId,
          messages: wrap([userMessage]),
        });
        turnHistory = [...history, userMessage];
      }
      isMessageAdded = true;

      let pendingText = '';
      return engine.runChatTurn({
        provider,
        history: turnHistory,
        runTool: (args) => {
          if (controller.signal.aborted) {
            return Promise.resolve({
              text: 'Cancelled: the conversation was closed.',
              isError: true,
            });
          }
          return executor.runProfilerCliCommand(store, args);
        },
        signal: controller.signal,
        onTextDelta: (streamedText) => {
          pendingText = streamedText;
          if (flushTimer === null) {
            flushTimer = setTimeout(() => {
              flushTimer = null;
              dispatch({
                type: 'CHAT_STREAMING_TEXT',
                conversationId,
                text: pendingText,
              });
            }, STREAMING_TEXT_THROTTLE_MS);
          }
        },
        onMessages: (messages, isRunningTools) => {
          cancelStreamingText();
          dispatch({
            type: 'CHAT_MESSAGES_APPENDED',
            conversationId,
            messages: wrap(messages),
            isRunningTools,
          });
        },
      });
    }

    try {
      const conversation = getChatConversation(getState());
      let outcome: ChatTurnOutcome;
      switch (conversation.format) {
        case 'anthropic': {
          const { createAnthropicProvider } =
            await import('firefox-profiler/app-logic/profile-chat/providers/anthropic');
          outcome = await runTurn(
            createAnthropicProvider(
              settings.apiKey ?? '',
              getModel(preset, settings) ?? ''
            ),
            conversation.messages,
            (messages) => ({ format: 'anthropic', messages })
          );
          break;
        }
        case 'openai-chat': {
          const { createOpenAIChatProvider } =
            await import('firefox-profiler/app-logic/profile-chat/providers/openai-chat');
          outcome = await runTurn(
            createOpenAIChatProvider({
              name: getProviderDisplayName(preset, settings),
              baseURL: getBaseURL(preset, settings),
              apiKey: settings.apiKey ?? null,
              model: getModel(preset, settings) ?? '',
            }),
            conversation.messages,
            (messages) => ({ format: 'openai-chat', messages })
          );
          break;
        }
        case 'openai-responses': {
          const { createOpenAIResponsesProvider } =
            await import('firefox-profiler/app-logic/profile-chat/providers/openai-responses');
          outcome = await runTurn(
            createOpenAIResponsesProvider({
              name: getProviderDisplayName(preset, settings),
              baseURL: getBaseURL(preset, settings),
              apiKey: settings.apiKey ?? '',
              model: getModel(preset, settings) ?? '',
            }),
            conversation.messages,
            (messages) => ({ format: 'openai-responses', messages })
          );
          break;
        }
        default:
          throw assertExhaustiveCheck(conversation);
      }

      cancelStreamingText();
      dispatch({
        type: 'CHAT_TURN_FINISHED',
        conversationId,
        outcome,
        viewAfterTurn: getUrlState(getState()),
      });
    } catch (error) {
      cancelStreamingText();
      // The key is kept even when the API rejects it: a 401 can also come from
      // an organization policy, such as no browser access with custom data
      // retention, where entering the key again wouldn't help.
      dispatch({
        type: 'CHAT_TURN_FAILED',
        conversationId,
        error: describeError(error),
        unsentText: isMessageAdded ? null : text,
        viewAfterTurn: getUrlState(getState()),
      });
    } finally {
      if (_currentTurns.get(getState) === turn) {
        _currentTurns.delete(getState);
      }
    }
  };
}

/**
 * Show the thread, function or marker that an answer mentions by its handle:
 * select the thread, show the function in the function list of the selected
 * threads, or select the marker like profiler-cli's "marker select" does.
 */
export function showChatHandle(handle: string): ThunkAction<void> {
  return (dispatch, getState) => {
    const target = parseChatHandle(getState(), handle);
    if (target === null) {
      return;
    }
    switch (target.type) {
      case 'thread':
        dispatch(changeSelectedThreads(new Set([target.threadIndex])));
        break;
      case 'function':
        dispatch(changeSelectedTab('function-list'));
        // Not a pointer selection, so that the list scrolls to the function.
        dispatch(
          changeSelectedFunctionIndex(
            getSelectedThreadsKey(getState()),
            target.funcIndex,
            { source: 'auto' }
          )
        );
        break;
      case 'marker': {
        const { threadIndexes, markerIndex } = target;
        dispatch(changeSelectedThreads(threadIndexes));
        dispatch(
          changeSelectedMarker(getThreadsKey(threadIndexes), markerIndex)
        );
        const selectedTab = getSelectedTab(getState());
        if (selectedTab !== 'marker-chart' && selectedTab !== 'marker-table') {
          dispatch(changeSelectedTab('marker-chart'));
        }
        break;
      }
      default:
        throw assertExhaustiveCheck(target);
    }
  };
}

/**
 * Go back to the view from before the last turn, which the model's commands
 * changed.
 */
export function restoreChatView(): ThunkAction<void> {
  return (dispatch, getState) => {
    const view = getChatViewBeforeTurn(getState());
    if (view !== null) {
      dispatch(updateUrlState(view));
    }
  };
}
