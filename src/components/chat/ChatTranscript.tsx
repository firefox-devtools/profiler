/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import { Localized, useLocalization } from '@fluent/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import classNames from 'classnames';
import copy from 'copy-to-clipboard';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import explicitConnect from 'firefox-profiler/utils/connect';
import { showChatHandle } from 'firefox-profiler/actions/chat';
import { parseChatHandle } from 'firefox-profiler/app-logic/profile-chat/handles';
import { isViewChangingCommand } from 'firefox-profiler/app-logic/profile-chat/profiler-cli-tool';
import type { ConnectedProps } from 'firefox-profiler/utils/connect';
import type {
  ChatError,
  ChatProviderPreset,
  ChatStatus,
  ChatSuggestion,
  ChatTranscriptItem,
  ChatTranscriptMessage,
  ChatTranscriptToolCall,
  ChatTurnOutcome,
} from 'firefox-profiler/types';

type Props = {
  readonly items: ChatTranscriptItem[];
  readonly preset: ChatProviderPreset;
  readonly streamingText: string;
  readonly status: ChatStatus;
  readonly notice: ChatTurnOutcome | null;
  readonly error: ChatError | null;
  readonly suggestions: ChatSuggestion[];
  readonly onSuggestionClick: (text: string) => void;
  readonly onRetry: () => void;
  readonly onOpenSettings: () => void;
  readonly onNewChat: () => void;
  // Whether the last turn changed the view, which can be restored.
  readonly canRestoreView: boolean;
  readonly onRestoreView: () => void;
};

/**
 * A link in an answer. A prompt injection in the profile could make the model
 * write a link that sends profile data to another site in its URL, so the
 * site is shown next to the text, unless the text is the URL itself. Only
 * absolute http and https links are kept: react-markdown turns unsafe ones,
 * like javascript: links, into an empty href.
 */
function ChatLink({
  href,
  children,
}: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  if (href === undefined || !/^https?:\/\//i.test(href)) {
    return <>{children}</>;
  }
  let host;
  try {
    host = new URL(href).host;
  } catch {
    return <>{children}</>;
  }
  return (
    <>
      <a href={href} title={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
      {children === href ? null : (
        <span className="chatLinkHost"> ({host})</span>
      )}
    </>
  );
}

// The thread, function and marker handles of profiler-cli, e.g. "t-3",
// "f-120", "m-3-42", or "m-0+2-42" for a marker of merged threads.
const HANDLE_RE = /\b(?:[tf]-\d+|m-\d+(?:\+\d+)*-\d+)\b/g;

// The parts of a hast tree that the plugin below uses.
type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

function _splitHandles(text: string): HastNode[] {
  const nodes: HastNode[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(HANDLE_RE)) {
    if (match.index > lastIndex) {
      nodes.push({ type: 'text', value: text.slice(lastIndex, match.index) });
    }
    nodes.push({
      type: 'element',
      tagName: 'span',
      properties: { dataProfilerHandle: match[0] },
      children: [{ type: 'text', value: match[0] }],
    });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    nodes.push({ type: 'text', value: text.slice(lastIndex) });
  }
  return nodes;
}

function _wrapHandles(node: HastNode) {
  // Links already go somewhere, and code blocks are mostly command output.
  if (
    node.children === undefined ||
    node.tagName === 'a' ||
    node.tagName === 'pre'
  ) {
    return;
  }
  const children: HastNode[] = [];
  for (const child of node.children) {
    if (child.type === 'text' && child.value !== undefined) {
      children.push(..._splitHandles(child.value));
    } else {
      _wrapHandles(child);
      children.push(child);
    }
  }
  node.children = children;
}

/**
 * A rehype plugin that wraps the thread, function and marker handles of an
 * answer in
 * spans with a data-profiler-handle attribute, which ChatSpan renders as
 * buttons.
 */
function rehypeProfilerHandles() {
  return (tree: HastNode) => _wrapHandles(tree);
}

type HandleOwnProps = {
  readonly handle: string;
  readonly children: React.ReactNode;
};

type HandleStateProps = {
  // Whether the handle exists in the profile.
  readonly isValid: boolean;
};

type HandleDispatchProps = {
  readonly showChatHandle: typeof showChatHandle;
};

type HandleProps = ConnectedProps<
  HandleOwnProps,
  HandleStateProps,
  HandleDispatchProps
>;

/**
 * A thread, function or marker handle in an answer, which shows that thread,
 * function or marker in the profiler when clicked. A handle that doesn't exist
 * in the profile stays text.
 */
class ChatHandleImpl extends React.PureComponent<HandleProps> {
  _onClick = () => {
    this.props.showChatHandle(this.props.handle);
  };

  _renderButton(l10nId: string, title: string) {
    return (
      <Localized id={l10nId} attrs={{ title: true }}>
        <button
          type="button"
          className="chatHandle"
          title={title}
          onClick={this._onClick}
        >
          {this.props.children}
        </button>
      </Localized>
    );
  }

  override render() {
    const { handle, children, isValid } = this.props;
    if (!isValid) {
      return children;
    }
    if (handle.startsWith('t-')) {
      return this._renderButton(
        'ChatTranscript--thread-handle',
        'Select this thread'
      );
    }
    if (handle.startsWith('f-')) {
      return this._renderButton(
        'ChatTranscript--function-handle',
        'Show this function in the function list'
      );
    }
    return this._renderButton(
      'ChatTranscript--marker-handle',
      'Select this marker'
    );
  }
}

const ChatHandle = explicitConnect<
  HandleOwnProps,
  HandleStateProps,
  HandleDispatchProps
>({
  mapStateToProps: (state, { handle }) => ({
    isValid: parseChatHandle(state, handle) !== null,
  }),
  mapDispatchToProps: { showChatHandle },
  component: ChatHandleImpl,
});

function ChatSpan({
  node: _node,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { readonly node?: unknown }) {
  const handle = (props as Record<string, unknown>)['data-profiler-handle'];
  if (typeof handle === 'string') {
    return <ChatHandle handle={handle}>{props.children}</ChatHandle>;
  }
  return <span {...props} />;
}

const MARKDOWN_COMPONENTS = { a: ChatLink, span: ChatSpan };

const REHYPE_PLUGINS = [rehypeProfilerHandles];

// GitHub-flavored markdown, mostly for tables, which models often use to
// summarize profiler-cli output.
const REMARK_PLUGINS = [remarkGfm];

// Memoized, because the transcript renders again for each streamed update and
// parsing all the finished answers again each time is slow.
const ChatMarkdown = React.memo(function ChatMarkdown({
  text,
}: {
  readonly text: string;
}) {
  const { l10n } = useLocalization();
  // GitHub-flavored markdown footnotes come with a heading for screen
  // readers. Their links are in-page links, which ChatLink shows as text, so
  // the back links are left empty.
  const remarkRehypeOptions = React.useMemo(
    () => ({
      footnoteLabel: l10n.getString(
        'ChatTranscript--footnotes-label',
        null,
        'Footnotes'
      ),
      footnoteBackContent: () => [],
    }),
    [l10n]
  );
  // react-markdown doesn't render raw HTML unless a plugin enables it. Images
  // are dropped because loading one sends a request without a click, so a
  // prompt injection in the profile could leak profile data in its URL.
  return (
    <div className="chatMarkdown">
      <Markdown
        components={MARKDOWN_COMPONENTS}
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        remarkRehypeOptions={remarkRehypeOptions}
        disallowedElements={['img']}
      >
        {text}
      </Markdown>
    </div>
  );
});

function ChatSuggestionButton({
  text,
  onClick,
}: {
  readonly text: string;
  readonly onClick: (text: string) => void;
}) {
  const onButtonClick = React.useCallback(() => onClick(text), [onClick, text]);
  return (
    <button type="button" className="chatSuggestion" onClick={onButtonClick}>
      {text}
    </button>
  );
}

function ChatSuggestions({
  suggestions,
  onClick,
}: {
  readonly suggestions: ChatSuggestion[];
  readonly onClick: (text: string) => void;
}) {
  const { l10n } = useLocalization();
  return (
    <div className="chatSuggestions">
      {suggestions.map((suggestion) => {
        const { l10nId, vars, text } = getSuggestionText(suggestion);
        return (
          <ChatSuggestionButton
            key={suggestion.type}
            text={l10n.getString(l10nId, vars, text)}
            onClick={onClick}
          />
        );
      })}
    </div>
  );
}

function getSuggestionText(suggestion: ChatSuggestion): {
  l10nId: string;
  vars: Record<string, string> | null;
  text: string;
} {
  switch (suggestion.type) {
    case 'selected-range':
      return {
        l10nId: 'ChatTranscript--suggestion-selected-range',
        vars: null,
        text: 'Why is the selected range slow?',
      };
    case 'selected-function': {
      const { functionName } = suggestion;
      return {
        l10nId: 'ChatTranscript--suggestion-selected-function',
        vars: { functionName },
        text: `What does ${functionName} do, and what calls it?`,
      };
    }
    case 'selected-marker': {
      const { markerName } = suggestion;
      return {
        l10nId: 'ChatTranscript--suggestion-selected-marker',
        vars: { markerName },
        text: `What does the selected ${markerName} marker show?`,
      };
    }
    case 'selected-network-request':
      return {
        l10nId: 'ChatTranscript--suggestion-selected-network-request',
        vars: null,
        text: 'Why does the selected network request take this long?',
      };
    case 'longest-markers':
      return {
        l10nId: 'ChatTranscript--suggestion-longest-markers',
        vars: null,
        text: 'Which markers take the longest?',
      };
    case 'main-thread-functions':
      return {
        l10nId: 'ChatTranscript--suggestion-main-thread-functions',
        vars: null,
        text: 'Which functions take the most time on the main thread?',
      };
    case 'busiest-threads':
      return {
        l10nId: 'ChatTranscript--suggestion-busiest-threads',
        vars: null,
        text: 'Which threads are the busiest?',
      };
    case 'main-problems':
      return {
        l10nId: 'ChatTranscript--suggestion-main-problems',
        vars: null,
        text: 'What are the main performance problems in this profile?',
      };
    default:
      throw assertExhaustiveCheck(suggestion);
  }
}

type NoticeProps = {
  readonly notice: ChatTurnOutcome;
  // Asks the model to go on with its answer.
  readonly onContinue: () => void;
  readonly onNewChat: () => void;
};

function ChatNotice({ notice, onContinue, onNewChat }: NoticeProps) {
  switch (notice.type) {
    case 'done':
      return null;
    case 'cancelled':
      return (
        <Localized id="ChatTranscript--notice-cancelled">
          <p className="chatNotice">Stopped.</p>
        </Localized>
      );
    case 'max-tokens':
      return (
        <>
          <Localized id="ChatTranscript--notice-max-tokens">
            <p className="chatNotice">
              The response was cut off because it got too long.
            </p>
          </Localized>
          <ChatActionButton
            l10nId="ChatTranscript--continue-button"
            text="Continue"
            onClick={onContinue}
          />
        </>
      );
    case 'context-full':
      return (
        <>
          <Localized id="ChatTranscript--notice-context-full">
            <p className="chatNotice">
              The conversation is too long for the model. Start a new chat to
              continue.
            </p>
          </Localized>
          <ChatActionButton
            l10nId="ChatTranscript--new-chat-button"
            text="New chat"
            onClick={onNewChat}
          />
        </>
      );
    case 'tool-limit':
      return (
        <>
          <Localized id="ChatTranscript--notice-tool-limit">
            <p className="chatNotice">
              Stopped after too many profiler commands. Ask a narrower question,
              or let it continue.
            </p>
          </Localized>
          <ChatActionButton
            l10nId="ChatTranscript--continue-button"
            text="Continue"
            onClick={onContinue}
          />
        </>
      );
    case 'refusal':
      return notice.explanation === null ? (
        <Localized id="ChatTranscript--notice-refusal">
          <p className="chatNotice">The response was declined.</p>
        </Localized>
      ) : (
        <Localized
          id="ChatTranscript--notice-refusal-with-explanation"
          vars={{ explanation: notice.explanation }}
        >
          <p className="chatNotice">
            The response was declined: {notice.explanation}
          </p>
        </Localized>
      );
    default:
      throw assertExhaustiveCheck(notice);
  }
}

/**
 * A button that does what a notice or an error asks the user to do.
 */
function ChatActionButton({
  l10nId,
  text,
  onClick,
}: {
  readonly l10nId: string;
  readonly text: string;
  readonly onClick: () => void;
}) {
  return (
    <div className="chatActions">
      <Localized id={l10nId}>
        <button
          className="photon-button photon-button-micro"
          type="button"
          onClick={onClick}
        >
          {text}
        </button>
      </Localized>
    </div>
  );
}

type ErrorProps = {
  readonly error: ChatError;
  // The provider of the conversation, which the error came from.
  readonly preset: ChatProviderPreset;
  // Runs the failed turn again, or null where it can't be retried.
  readonly onRetry: (() => void) | null;
  // Null in the settings form, where the key or model can be changed right
  // away.
  readonly onOpenSettings: (() => void) | null;
};

export function ChatErrorMessage(props: ErrorProps) {
  const { error, onRetry, onOpenSettings } = props;
  // Retrying doesn't help when the provider refuses the key or the model, but
  // another key or model in the settings can.
  const needsSettings = error.type === 'auth' || error.type === 'permission';
  let action = null;
  if (needsSettings && onOpenSettings !== null) {
    action = (
      <ChatActionButton
        l10nId="ChatError--open-settings-button"
        text="Open settings"
        onClick={onOpenSettings}
      />
    );
  } else if (!needsSettings && onRetry !== null) {
    action = (
      <ChatActionButton
        l10nId="ChatError--retry-button"
        text="Retry"
        onClick={onRetry}
      />
    );
  }
  return (
    <>
      <ChatErrorText {...props} />
      {action}
    </>
  );
}

function ChatErrorText({ error, preset }: ErrorProps) {
  switch (error.type) {
    case 'auth':
      return (
        <Localized
          id="ChatError--auth-rejected"
          vars={{ provider: error.provider, message: error.message }}
        >
          <p className="chatError">
            {error.provider} rejected the API key: {error.message}
          </p>
        </Localized>
      );
    case 'rate-limit':
      return (
        <Localized
          id="ChatError--rate-limited"
          vars={{ provider: error.provider }}
        >
          <p className="chatError">
            {error.provider} is rate limiting requests. Wait a bit and try
            again.
          </p>
        </Localized>
      );
    case 'permission':
      return (
        <Localized id="ChatError--permission" vars={{ message: error.message }}>
          <p className="chatError">
            This API key is not allowed to use the model: {error.message}
          </p>
        </Localized>
      );
    case 'connection':
      return (
        <>
          <Localized
            id="ChatError--connection-failed"
            vars={{ provider: error.provider, message: error.message }}
          >
            <p className="chatError">
              Could not reach {error.provider}: {error.message}
            </p>
          </Localized>
          {preset === 'local' ? (
            <Localized id="ChatError--connection-local-hint">
              <p className="chatError">
                Check that the server is running and allows requests from this
                site. For Ollama, set OLLAMA_ORIGINS.
              </p>
            </Localized>
          ) : null}
        </>
      );
    case 'api':
    case 'unknown':
      return (
        <Localized id="ChatError--other" vars={{ message: error.message }}>
          <p className="chatError">Something went wrong: {error.message}</p>
        </Localized>
      );
    default:
      throw assertExhaustiveCheck(error);
  }
}

// A command that failed didn't change anything, and a running one isn't done.
function _hasChangedView(toolCall: ChatTranscriptToolCall): boolean {
  return (
    toolCall.result !== null &&
    !toolCall.result.isError &&
    isViewChangingCommand(toolCall.command)
  );
}

function ChatSpinner() {
  return <span className="chatSpinner" aria-hidden="true" />;
}

/**
 * A profiler-cli command the model ran, collapsed to the command line, so the
 * user can see why the view changed and expand it to see what the model saw.
 */
function ChatToolCallChip({
  toolCall,
}: {
  readonly toolCall: ChatTranscriptToolCall;
}) {
  const { command, result } = toolCall;
  return (
    <details
      className={classNames('chatToolCall', {
        chatToolCallRunning: result === null,
        chatToolCallError: result?.isError,
      })}
    >
      {/* The summary is cut off when it's too long. */}
      <summary className="chatToolCallSummary" title={`pq ${command}`}>
        {result === null ? <ChatSpinner /> : null}
        {result?.isError ? (
          <>
            <Localized id="ChatTranscript--tool-call-failed">
              <span className="chatToolCallFailed">Failed:</span>
            </Localized>{' '}
          </>
        ) : null}
        {_hasChangedView(toolCall) ? (
          <>
            <Localized id="ChatTranscript--tool-call-changed-view">
              <span className="chatToolCallChangedView">Changed the view:</span>
            </Localized>{' '}
          </>
        ) : null}
        <code>pq {command}</code>
      </summary>
      {result !== null ? (
        <pre className="chatToolCallOutput">{result.text}</pre>
      ) : null}
    </details>
  );
}

/**
 * Consecutive commands collapsed to one line, so that they don't push the
 * answer out of view.
 */
function ChatToolCallGroup({
  toolCalls,
}: {
  readonly toolCalls: ChatTranscriptToolCall[];
}) {
  // The results of a round of commands all come at once, at its end.
  const isRunning = toolCalls.some((toolCall) => toolCall.result === null);
  let summary;
  if (isRunning) {
    summary = (
      <>
        <ChatSpinner />
        <Localized id="ChatTranscript--tool-group-running">
          <span>Running profiler commands…</span>
        </Localized>
      </>
    );
  } else if (toolCalls.some(_hasChangedView)) {
    summary = (
      <Localized
        id="ChatTranscript--tool-group-done-changed-view"
        vars={{ count: toolCalls.length }}
      >
        <span>
          Ran {toolCalls.length} profiler commands and changed the view
        </span>
      </Localized>
    );
  } else {
    summary = (
      <Localized
        id="ChatTranscript--tool-group-done"
        vars={{ count: toolCalls.length }}
      >
        <span>Ran {toolCalls.length} profiler commands</span>
      </Localized>
    );
  }
  return (
    <details
      className={classNames('chatToolCallGroup', {
        chatToolCallRunning: isRunning,
      })}
    >
      <summary className="chatToolCallSummary">{summary}</summary>
      <div className="chatToolCallGroupList">
        {toolCalls.map((toolCall, index) => (
          <ChatToolCallChip key={index} toolCall={toolCall} />
        ))}
      </div>
    </details>
  );
}

type TranscriptRow =
  | { readonly type: 'item'; readonly item: ChatTranscriptMessage }
  | {
      readonly type: 'tool-calls';
      readonly toolCalls: ChatTranscriptToolCall[];
    };

function _groupToolCalls(items: ChatTranscriptItem[]): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  let toolCalls: ChatTranscriptToolCall[] | null = null;
  for (const item of items) {
    if (item.type === 'tool-call') {
      if (toolCalls === null) {
        toolCalls = [];
        rows.push({ type: 'tool-calls', toolCalls });
      }
      toolCalls.push(item);
    } else {
      toolCalls = null;
      rows.push({ type: 'item', item });
    }
  }
  return rows;
}

/**
 * The text to copy for each answer, keyed by the row of its last text. It's
 * all the model's text of a turn, so that the texts before its commands don't
 * get their own button. The answer of a running turn isn't complete yet.
 */
function _getAnswerTexts(
  rows: TranscriptRow[],
  isTurnRunning: boolean
): Map<number, string> {
  const answers = new Map();
  let texts: string[] = [];
  let lastRowIndex = -1;
  const endAnswer = () => {
    if (texts.length > 0) {
      answers.set(lastRowIndex, texts.join('\n\n'));
    }
    texts = [];
  };
  rows.forEach((row, rowIndex) => {
    if (row.type !== 'item') {
      return;
    }
    if (row.item.type === 'user') {
      endAnswer();
    } else {
      texts.push(row.item.text);
      lastRowIndex = rowIndex;
    }
  });
  if (!isTurnRunning) {
    endAnswer();
  }
  return answers;
}

// How long the copy button says that the answer was copied.
const COPIED_LABEL_MS = 2000;

/**
 * Copies an answer as markdown, for example to paste it into a bug.
 */
function ChatCopyButton({ text }: { readonly text: string }) {
  const [isCopied, setIsCopied] = React.useState(false);
  React.useEffect(() => {
    if (!isCopied) {
      return undefined;
    }
    const timer = setTimeout(() => setIsCopied(false), COPIED_LABEL_MS);
    return () => clearTimeout(timer);
  }, [isCopied]);
  const onClick = React.useCallback(() => {
    copy(text);
    setIsCopied(true);
  }, [text]);
  return (
    <button type="button" className="chatCopyButton" onClick={onClick}>
      {isCopied ? (
        <Localized id="ChatTranscript--copy-button-copied">
          <span>Copied</span>
        </Localized>
      ) : (
        <Localized id="ChatTranscript--copy-button">
          <span>Copy</span>
        </Localized>
      )}
    </button>
  );
}

export function ChatTranscript({
  items,
  preset,
  streamingText,
  status,
  notice,
  error,
  suggestions,
  onSuggestionClick,
  onRetry,
  onOpenSettings,
  onNewChat,
  canRestoreView,
  onRestoreView,
}: Props) {
  const { l10n } = useLocalization();
  const onContinue = React.useCallback(
    () =>
      onSuggestionClick(
        l10n.getString('ChatTranscript--continue-message', null, 'Continue')
      ),
    [l10n, onSuggestionClick]
  );
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const rows = React.useMemo(() => _groupToolCalls(items), [items]);
  const isTurnRunning = status === 'streaming' || status === 'running-tool';
  const answerTexts = React.useMemo(
    () => _getAnswerTexts(rows, isTurnRunning),
    [rows, isTurnRunning]
  );
  const isNearBottomRef = React.useRef(true);

  const onScroll = React.useCallback(() => {
    const scroller = scrollerRef.current;
    if (scroller) {
      isNearBottomRef.current =
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
    }
  }, []);

  // Follow new content, unless the user scrolled up to read.
  React.useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller && isNearBottomRef.current) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }, [items, streamingText, status, notice, error]);

  return (
    <div
      className="chatTranscript"
      ref={scrollerRef}
      onScroll={onScroll}
      role="log"
      // Screen readers announce the answer once it's complete instead of each
      // streamed update.
      aria-busy={isTurnRunning}
    >
      {items.length === 0 ? (
        <>
          <Localized id="ChatTranscript--empty">
            <p className="chatTranscriptEmpty">
              Ask a question about this profile, or start with one of these.
            </p>
          </Localized>
          <ChatSuggestions
            suggestions={suggestions}
            onClick={onSuggestionClick}
          />
        </>
      ) : null}
      {
        // The transcript is append-only and only its last group of commands
        // can grow, so positions are stable keys. Tool call ids aren't, as
        // some servers reuse them in later turns.
      }
      {rows.map((row, index) => {
        if (row.type === 'tool-calls') {
          return row.toolCalls.length === 1 ? (
            <ChatToolCallChip key={index} toolCall={row.toolCalls[0]} />
          ) : (
            <ChatToolCallGroup key={index} toolCalls={row.toolCalls} />
          );
        }
        const { item } = row;
        switch (item.type) {
          case 'user':
            return (
              <div key={index} className="chatMessage chatMessageUser">
                {item.text}
              </div>
            );
          case 'assistant': {
            const answerText = answerTexts.get(index);
            return (
              <React.Fragment key={index}>
                <div className="chatMessage chatMessageAssistant">
                  <ChatMarkdown text={item.text} />
                </div>
                {answerText === undefined ? null : (
                  <ChatCopyButton text={answerText} />
                )}
              </React.Fragment>
            );
          }
          default:
            throw assertExhaustiveCheck(item);
        }
      })}
      {streamingText !== '' ? (
        <div className="chatMessage chatMessageAssistant">
          <ChatMarkdown text={streamingText} />
        </div>
      ) : null}
      {status === 'streaming' && streamingText === '' ? (
        <p className="chatTranscriptThinking">
          <ChatSpinner />
          <Localized id="ChatTranscript--thinking">
            <span>Thinking…</span>
          </Localized>
        </p>
      ) : null}
      {notice !== null ? (
        <ChatNotice
          notice={notice}
          onContinue={onContinue}
          onNewChat={onNewChat}
        />
      ) : null}
      {error !== null ? (
        <ChatErrorMessage
          error={error}
          preset={preset}
          onRetry={onRetry}
          onOpenSettings={onOpenSettings}
        />
      ) : null}
      {canRestoreView ? (
        <ChatActionButton
          l10nId="ChatTranscript--restore-view-button"
          text="Restore my view"
          onClick={onRestoreView}
        />
      ) : null}
    </div>
  );
}
