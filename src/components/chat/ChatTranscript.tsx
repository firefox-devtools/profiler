/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import { Localized, useLocalization } from '@fluent/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import classNames from 'classnames';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import type {
  ChatError,
  ChatProviderPreset,
  ChatStatus,
  ChatTranscriptItem,
  ChatTurnOutcome,
} from 'firefox-profiler/types';

type Props = {
  readonly items: ChatTranscriptItem[];
  readonly preset: ChatProviderPreset;
  readonly streamingText: string;
  readonly status: ChatStatus;
  readonly notice: ChatTurnOutcome | null;
  readonly error: ChatError | null;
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

const MARKDOWN_COMPONENTS = { a: ChatLink };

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
        remarkRehypeOptions={remarkRehypeOptions}
        disallowedElements={['img']}
      >
        {text}
      </Markdown>
    </div>
  );
});

function ChatNotice({ notice }: { readonly notice: ChatTurnOutcome }) {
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
        <Localized id="ChatTranscript--notice-max-tokens">
          <p className="chatNotice">
            The response was cut off because it got too long.
          </p>
        </Localized>
      );
    case 'context-full':
      return (
        <Localized id="ChatTranscript--notice-context-full">
          <p className="chatNotice">
            The conversation is too long for the model. Start a new chat to
            continue.
          </p>
        </Localized>
      );
    case 'tool-limit':
      return (
        <Localized id="ChatTranscript--notice-tool-limit">
          <p className="chatNotice">
            Stopped after too many profiler commands. Ask a narrower question,
            or send “continue”.
          </p>
        </Localized>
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

type ErrorProps = {
  readonly error: ChatError;
  // The provider of the conversation, which the error came from.
  readonly preset: ChatProviderPreset;
  // Whether the error is shown in the settings form, where the key can be
  // changed right away.
  readonly isInSettings: boolean;
};

export function ChatErrorMessage({ error, preset, isInSettings }: ErrorProps) {
  switch (error.type) {
    case 'auth': {
      const rejected = (
        <Localized
          id="ChatError--auth-rejected"
          vars={{ provider: error.provider, message: error.message }}
        >
          <p className="chatError">
            {error.provider} rejected the API key: {error.message}
          </p>
        </Localized>
      );
      return isInSettings ? (
        rejected
      ) : (
        <>
          {rejected}
          <Localized id="ChatError--auth-rejected-settings-hint">
            <p className="chatError">
              Open “Settings” to enter a different one.
            </p>
          </Localized>
        </>
      );
    }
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

type ToolCallProps = {
  readonly command: string;
  readonly result: { readonly text: string; readonly isError: boolean } | null;
};

/**
 * A profiler-cli command the model ran, collapsed to the command line, so the
 * user can see why the view changed and expand it to see what the model saw.
 */
export function ChatToolCallChip({ command, result }: ToolCallProps) {
  return (
    <details
      className={classNames('chatToolCall', {
        chatToolCallRunning: result === null,
        chatToolCallError: result?.isError,
      })}
    >
      {/* The summary is cut off when it's too long. */}
      <summary className="chatToolCallSummary" title={`pq ${command}`}>
        {result?.isError ? (
          <>
            <Localized id="ChatTranscript--tool-call-failed">
              <span className="chatToolCallFailed">Failed:</span>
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

export function ChatTranscript({
  items,
  preset,
  streamingText,
  status,
  notice,
  error,
}: Props) {
  const scrollerRef = React.useRef<HTMLDivElement>(null);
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
      aria-busy={status === 'streaming' || status === 'running-tool'}
    >
      {items.length === 0 ? (
        <Localized id="ChatTranscript--empty">
          <p className="chatTranscriptEmpty">
            Ask a question about this profile, for example “Which functions take
            the most time on the main thread?”
          </p>
        </Localized>
      ) : null}
      {
        // The transcript is append-only, so positions are stable keys. Tool
        // call ids aren't, as some servers reuse them in later turns.
      }
      {items.map((item, index) => {
        switch (item.type) {
          case 'user':
            return (
              <div key={index} className="chatMessage chatMessageUser">
                {item.text}
              </div>
            );
          case 'assistant':
            return (
              <div key={index} className="chatMessage chatMessageAssistant">
                <ChatMarkdown text={item.text} />
              </div>
            );
          case 'tool-call':
            return (
              <ChatToolCallChip
                key={index}
                command={item.command}
                result={item.result}
              />
            );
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
        <Localized id="ChatTranscript--thinking">
          <p className="chatTranscriptThinking">Thinking…</p>
        </Localized>
      ) : null}
      {notice !== null ? <ChatNotice notice={notice} /> : null}
      {error !== null ? (
        <ChatErrorMessage error={error} preset={preset} isInSettings={false} />
      ) : null}
    </div>
  );
}
