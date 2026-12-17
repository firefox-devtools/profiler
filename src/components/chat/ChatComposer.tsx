/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import { Localized } from '@fluent/react';

type Props = {
  readonly isTurnRunning: boolean;
  // Whether the conversation has started, to ask for a follow-up question.
  readonly hasMessages: boolean;
  // The model that answers, or null when the provider picks it.
  readonly model: string | null;
  readonly onOpenSettings: () => void;
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  readonly onSend: (text: string) => void;
  readonly onStop: () => void;
};

export function ChatComposer({
  isTurnRunning,
  hasMessages,
  model,
  onOpenSettings,
  text,
  onTextChange,
  onSend,
  onStop,
}: Props) {
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  React.useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // The box grows with the text, up to its CSS max-height.
  React.useLayoutEffect(() => {
    const input = inputRef.current;
    if (input) {
      input.style.height = 'auto';
      input.style.height = `${input.scrollHeight}px`;
    }
  }, [text]);

  const send = React.useCallback(() => {
    const trimmed = text.trim();
    if (trimmed === '' || isTurnRunning) {
      return;
    }
    // The draft is cleared once the message is accepted.
    onSend(trimmed);
    // The Send button is replaced by the Stop button.
    inputRef.current?.focus();
  }, [text, isTurnRunning, onSend]);

  const stop = React.useCallback(() => {
    onStop();
    inputRef.current?.focus();
  }, [onStop]);

  const onChange = React.useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) =>
      onTextChange(event.target.value),
    [onTextChange]
  );

  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      // Enter sends, Shift+Enter inserts a new line. Safari fires the Enter
      // that ends an IME composition with isComposing false, but keyCode 229.
      if (
        event.key === 'Enter' &&
        !event.shiftKey &&
        !event.nativeEvent.isComposing &&
        event.keyCode !== 229
      ) {
        event.preventDefault();
        send();
      }
    },
    [send]
  );

  return (
    <div className="chatComposer">
      <div className="chatComposerBox">
        <Localized
          id={
            hasMessages
              ? 'ChatComposer--follow-up-input'
              : 'ChatComposer--input'
          }
          attrs={{ placeholder: true, 'aria-label': true }}
        >
          <textarea
            ref={inputRef}
            className="chatComposerInput"
            rows={2}
            placeholder={
              hasMessages
                ? 'Ask a follow-up question'
                : 'Ask about this profile'
            }
            aria-label="Your question"
            value={text}
            onChange={onChange}
            onKeyDown={onKeyDown}
          />
        </Localized>
        <div className="chatComposerActions">
          {model === null ? null : (
            <Localized
              id="ChatComposer--model-button"
              vars={{ model }}
              attrs={{ title: true, 'aria-label': true }}
            >
              <button
                className="chatComposerModelButton"
                type="button"
                title="Change the provider or the model"
                aria-label={`Model: ${model}`}
                onClick={onOpenSettings}
              >
                {model}
              </button>
            </Localized>
          )}
          {isTurnRunning ? (
            // The keys keep React from reusing the Send button, which a second
            // key press would then activate as Stop.
            <Localized key="stop" id="ChatComposer--stop-button">
              <button
                className="chatComposerButton photon-button photon-button-micro"
                type="button"
                onClick={stop}
              >
                Stop
              </button>
            </Localized>
          ) : (
            <Localized key="send" id="ChatComposer--send-button">
              <button
                className="chatComposerButton chatComposerSendButton photon-button photon-button-micro"
                type="button"
                disabled={text.trim() === ''}
                onClick={send}
              >
                Send
              </button>
            </Localized>
          )}
        </div>
      </div>
    </div>
  );
}
