/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { PureComponent, type KeyboardEvent } from 'react';
import { Localized } from '@fluent/react';

import explicitConnect from 'firefox-profiler/utils/connect';
import { ResizableWithSplitter } from 'firefox-profiler/components/shared/ResizableWithSplitter';
import {
  cancelChatTurn,
  closeChat,
  forgetChatApiKey,
  resetChat,
  restoreChatView,
  retryChatTurn,
  saveChatProviderSettings,
  sendChatMessage,
  updateChatDraft,
} from 'firefox-profiler/actions/chat';
import {
  getChatDraft,
  getChatError,
  getChatHasCredentials,
  getChatNotice,
  getChatProviderModel,
  getChatProviderPreset,
  getChatStatus,
  getChatSuggestions,
  getChatStreamingText,
  getChatTranscript,
  getChatViewContext,
  getChatCanRestoreView,
  getIsChatTurnRunning,
} from 'firefox-profiler/selectors/chat';
import { ChatProviderSettings } from './ChatProviderSettings';
import { ChatComposer } from './ChatComposer';
import { ChatTranscript } from './ChatTranscript';

import type {
  ChatError,
  ChatProviderPreset,
  ChatStatus,
  ChatSuggestion,
  ChatTranscriptItem,
  ChatTurnOutcome,
  ChatViewContextItem,
} from 'firefox-profiler/types';
import type { ConnectedProps } from 'firefox-profiler/utils/connect';

import './ChatDrawer.css';

type StateProps = {
  readonly hasCredentials: boolean;
  readonly preset: ChatProviderPreset;
  readonly model: string | null;
  readonly status: ChatStatus;
  readonly error: ChatError | null;
  readonly notice: ChatTurnOutcome | null;
  readonly transcript: ChatTranscriptItem[];
  readonly streamingText: string;
  readonly isTurnRunning: boolean;
  readonly draft: string;
  readonly suggestions: ChatSuggestion[];
  readonly viewContext: ChatViewContextItem[];
  readonly canRestoreView: boolean;
};

type DispatchProps = {
  readonly closeChat: typeof closeChat;
  readonly resetChat: typeof resetChat;
  readonly retryChatTurn: typeof retryChatTurn;
  readonly restoreChatView: typeof restoreChatView;
  readonly forgetChatApiKey: typeof forgetChatApiKey;
  readonly saveChatProviderSettings: typeof saveChatProviderSettings;
  readonly sendChatMessage: typeof sendChatMessage;
  readonly cancelChatTurn: typeof cancelChatTurn;
  readonly updateChatDraft: typeof updateChatDraft;
};

type Props = ConnectedProps<{}, StateProps, DispatchProps>;

type State = {
  readonly isSettingsOpen: boolean;
};

class ChatDrawerImpl extends PureComponent<Props, State> {
  override state: State = { isSettingsOpen: false };

  _onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      this.props.closeChat();
    }
  };

  _onSend = (text: string) => {
    this.props.sendChatMessage(text);
  };

  _openSettings = () => {
    this.setState({ isSettingsOpen: true });
  };

  _closeSettings = () => {
    this.setState({ isSettingsOpen: false });
  };

  _onSaveSettings = (...args: Parameters<typeof saveChatProviderSettings>) => {
    this.props.saveChatProviderSettings(...args);
    this.setState({ isSettingsOpen: false });
  };

  override render() {
    const {
      hasCredentials,
      preset,
      model,
      status,
      error,
      notice,
      transcript,
      streamingText,
      isTurnRunning,
      draft,
      suggestions,
      viewContext,
      closeChat,
      resetChat,
      retryChatTurn,
      restoreChatView,
      canRestoreView,
      forgetChatApiKey,
      cancelChatTurn,
      updateChatDraft,
    } = this.props;
    const showSettings = !hasCredentials || this.state.isSettingsOpen;

    return (
      <ResizableWithSplitter
        className="chatDrawerWrapper"
        splitterPosition="start"
        controlledProperty="width"
        percent={false}
        initialSize="380px"
      >
        <aside
          className="chatDrawer"
          aria-labelledby="chatDrawerTitle"
          onKeyDown={this._onKeyDown}
        >
          <header className="chatDrawerHeader">
            <Localized id="ChatDrawer--title">
              <h2 className="chatDrawerTitle" id="chatDrawerTitle">
                Ask about this profile
              </h2>
            </Localized>
            {showSettings ? null : (
              <>
                <Localized
                  id="ChatDrawer--new-chat-button"
                  attrs={{ title: true }}
                >
                  <button
                    className="chatDrawerHeaderButton chatDrawerNewChatButton photon-button photon-button-ghost"
                    title="New chat"
                    type="button"
                    onClick={resetChat}
                  />
                </Localized>
                <Localized
                  id="ChatDrawer--settings-button"
                  attrs={{ title: true }}
                >
                  <button
                    className="chatDrawerHeaderButton chatDrawerSettingsButton photon-button photon-button-ghost"
                    title="Settings"
                    type="button"
                    onClick={this._openSettings}
                  />
                </Localized>
              </>
            )}
            <Localized id="ChatDrawer--close-button" attrs={{ title: true }}>
              <button
                className="chatDrawerHeaderButton chatDrawerCloseButton photon-button photon-button-ghost"
                title="Close"
                type="button"
                onClick={closeChat}
              />
            </Localized>
          </header>
          {showSettings ? (
            <ChatProviderSettings
              preset={preset}
              error={error}
              onSave={this._onSaveSettings}
              onForgetApiKey={forgetChatApiKey}
              onCancel={hasCredentials ? this._closeSettings : null}
            />
          ) : (
            <>
              <ChatTranscript
                items={transcript}
                preset={preset}
                streamingText={streamingText}
                status={status}
                notice={notice}
                error={error}
                suggestions={suggestions}
                onSuggestionClick={this._onSend}
                onRetry={retryChatTurn}
                onOpenSettings={this._openSettings}
                onNewChat={resetChat}
                canRestoreView={canRestoreView}
                onRestoreView={restoreChatView}
              />
              <ChatComposer
                isTurnRunning={isTurnRunning}
                hasMessages={transcript.length > 0}
                model={model}
                onOpenSettings={this._openSettings}
                viewContext={viewContext}
                text={draft}
                onTextChange={updateChatDraft}
                onSend={this._onSend}
                onStop={cancelChatTurn}
              />
            </>
          )}
        </aside>
      </ResizableWithSplitter>
    );
  }
}

export const ChatDrawer = explicitConnect<{}, StateProps, DispatchProps>({
  mapStateToProps: (state) => ({
    hasCredentials: getChatHasCredentials(state),
    preset: getChatProviderPreset(state),
    model: getChatProviderModel(state),
    status: getChatStatus(state),
    error: getChatError(state),
    notice: getChatNotice(state),
    transcript: getChatTranscript(state),
    streamingText: getChatStreamingText(state),
    isTurnRunning: getIsChatTurnRunning(state),
    draft: getChatDraft(state),
    suggestions: getChatSuggestions(state),
    viewContext: getChatViewContext(state),
    canRestoreView: getChatCanRestoreView(state),
  }),
  mapDispatchToProps: {
    closeChat,
    resetChat,
    retryChatTurn,
    restoreChatView,
    forgetChatApiKey,
    saveChatProviderSettings,
    sendChatMessage,
    cancelChatTurn,
    updateChatDraft,
  },
  component: ChatDrawerImpl,
});
