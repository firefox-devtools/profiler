/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type {
  Reducer,
  ChatConversation,
  ChatProviderPreset,
  ChatState,
} from 'firefox-profiler/types';
import { CHAT_PROVIDER_PRESETS } from 'firefox-profiler/app-logic/profile-chat/provider-settings';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';

function _emptyConversation(preset: ChatProviderPreset): ChatConversation {
  return { format: CHAT_PROVIDER_PRESETS[preset].format, messages: [] };
}

// The settings stored in this browser are applied when the store is created,
// see loadChatSettings.
const INITIAL_STATE: ChatState = {
  isFeatureEnabled: false,
  isOpen: false,
  status: 'idle',
  error: null,
  notice: null,
  conversation: _emptyConversation('anthropic'),
  streamingText: '',
  providerPreset: 'anthropic',
  providerModel: null,
  providerBaseURL: '',
  hasCredentials: false,
  conversationId: 0,
  draft: '',
  viewBeforeTurn: null,
  viewAfterTurn: null,
};

function _startNewConversation(state: ChatState): ChatState {
  return {
    ...state,
    status: 'idle',
    error: null,
    notice: null,
    conversation: _emptyConversation(state.providerPreset),
    streamingText: '',
    conversationId: state.conversationId + 1,
    viewBeforeTurn: null,
    viewAfterTurn: null,
  };
}

function _appendMessages(
  conversation: ChatConversation,
  appended: ChatConversation
): ChatConversation {
  // The format only changes with a new conversation, and turns of an older
  // conversation are dropped before this, so a mismatch is a bug.
  switch (conversation.format) {
    case 'anthropic':
      if (appended.format === 'anthropic') {
        return {
          format: 'anthropic',
          messages: [...conversation.messages, ...appended.messages],
        };
      }
      break;
    case 'openai-chat':
      if (appended.format === 'openai-chat') {
        return {
          format: 'openai-chat',
          messages: [...conversation.messages, ...appended.messages],
        };
      }
      break;
    case 'openai-responses':
      if (appended.format === 'openai-responses') {
        return {
          format: 'openai-responses',
          messages: [...conversation.messages, ...appended.messages],
        };
      }
      break;
    default:
      throw assertExhaustiveCheck(conversation);
  }
  throw new Error(
    `Can't append ${appended.format} messages to a ${conversation.format} conversation.`
  );
}

const chat: Reducer<ChatState> = (state = INITIAL_STATE, action) => {
  switch (action.type) {
    case 'CHANGE_CHAT_FEATURE_ENABLED':
      return {
        ...state,
        isFeatureEnabled: action.isEnabled,
        isOpen: action.isEnabled && state.isOpen,
      };
    case 'OPEN_CHAT':
      return { ...state, isOpen: true };
    case 'CLOSE_CHAT':
      return { ...state, isOpen: false };
    case 'CHAT_PROVIDER_CHANGED': {
      const newState = {
        ...state,
        providerPreset: action.preset,
        providerModel: action.model,
        providerBaseURL: action.baseURL,
        hasCredentials: action.hasCredentials,
      };
      return action.startsNewConversation
        ? _startNewConversation(newState)
        : newState;
    }
    case 'UPDATE_CHAT_DRAFT':
      return { ...state, draft: action.text };
    case 'RESET_CHAT':
    case 'PROFILE_LOADED':
    case 'REVERT_TO_PRE_PUBLISHED_STATE':
      // A conversation is about one profile, so a new one starts a new chat.
      return _startNewConversation(state);
    default:
      break;
  }

  if (
    !('conversationId' in action) ||
    action.conversationId !== state.conversationId
  ) {
    return state;
  }

  switch (action.type) {
    case 'CHAT_MESSAGE_SENT':
      return {
        ...state,
        status: 'streaming',
        error: null,
        notice: null,
        streamingText: '',
        draft: '',
        viewBeforeTurn: action.viewBeforeTurn,
        viewAfterTurn: null,
      };
    case 'CHAT_TURN_RETRIED':
      return {
        ...state,
        status: 'streaming',
        error: null,
        notice: null,
        streamingText: '',
        viewBeforeTurn: action.viewBeforeTurn,
        viewAfterTurn: null,
      };
    case 'CHAT_TURN_STARTED':
      return {
        ...state,
        conversation: _appendMessages(state.conversation, action.messages),
      };
    case 'CHAT_STREAMING_TEXT':
      return { ...state, streamingText: action.text };
    case 'CHAT_MESSAGES_APPENDED':
      return {
        ...state,
        status: action.isRunningTools ? 'running-tool' : 'streaming',
        streamingText: '',
        conversation: _appendMessages(state.conversation, action.messages),
      };
    case 'CHAT_TURN_FINISHED':
      return {
        ...state,
        status: 'idle',
        streamingText: '',
        notice: action.outcome.type === 'done' ? null : action.outcome,
        viewAfterTurn: action.viewAfterTurn,
      };
    case 'CHAT_TURN_FAILED':
      return {
        ...state,
        status: 'error',
        streamingText: '',
        error: action.error,
        viewAfterTurn: action.viewAfterTurn,
        // Unless the user started writing another message meanwhile.
        draft:
          action.unsentText !== null && state.draft === ''
            ? action.unsentText
            : state.draft,
      };
    default:
      return state;
  }
};

export default chat;
