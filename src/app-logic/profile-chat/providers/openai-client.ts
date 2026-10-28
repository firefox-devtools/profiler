/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Streamed requests to OpenAI-compatible APIs. This uses `fetch` instead of
 * the openai SDK, which is several hundred KB for the one streamed request
 * that the providers make. The SDK is only used for its types.
 */

import type { ChatError } from 'firefox-profiler/types';
import { describeUnknownChatError } from './types';

/**
 * An error response from the API, or an error event in a streamed response.
 */
export class OpenAIAPIError extends Error {
  // null for an error event in a streamed response.
  status: number | null;

  constructor(status: number | null, message: string) {
    super(message);
    this.name = 'OpenAIAPIError';
    this.status = status;
  }
}

/**
 * The request couldn't reach the server, e.g. because it's down or doesn't
 * allow cross-origin requests.
 */
export class OpenAIConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenAIConnectionError';
  }
}

type ServerSentEvent = { event: string | null; data: string };

// OpenAI and most compatible servers send `{ error: { message } }`, some send
// `{ error: "message" }`, and the Responses API's error events send
// `{ message }`.
function _getErrorMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }
  const { error, message } = body as { error?: unknown; message?: unknown };
  if (typeof error === 'string') {
    return error;
  }
  if (typeof error === 'object' && error !== null) {
    return _getErrorMessage(error);
  }
  return typeof message === 'string' ? message : null;
}

async function _getResponseError(response: Response): Promise<OpenAIAPIError> {
  let message = null;
  try {
    message = _getErrorMessage(await response.json());
  } catch {
    // Not JSON, e.g. an error page from a proxy.
  }
  return new OpenAIAPIError(
    response.status,
    message ?? `${response.status} ${response.statusText}`.trim()
  );
}

/**
 * Split a server-sent event stream into its events. Comments and fields other
 * than `event` and `data` are ignored.
 */
async function* _readServerSentEvents(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<ServerSentEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let event: string | null = null;
  let dataLines: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      // The last line may be incomplete until the stream is done.
      buffer = done ? '' : (lines.pop() ?? '');
      if (done) {
        // A stream may end without the blank line after its last event.
        lines.push('');
      }
      for (const rawLine of lines) {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (line === '') {
          if (dataLines.length > 0) {
            yield { event, data: dataLines.join('\n') };
          }
          event = null;
          dataLines = [];
          continue;
        }
        const colonIndex = line.indexOf(':');
        if (colonIndex === 0) {
          continue;
        }
        const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
        let fieldValue = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
        if (fieldValue.startsWith(' ')) {
          fieldValue = fieldValue.slice(1);
        }
        if (field === 'data') {
          dataLines.push(fieldValue);
        } else if (field === 'event') {
          event = fieldValue;
        }
      }
      if (done) {
        return;
      }
    }
  } finally {
    // Stops the download when the caller stops early or the stream fails.
    // Not awaited, as it may only settle once the server closes the stream.
    reader.cancel().catch(() => {});
  }
}

/**
 * POST `body` as JSON to `url`, and yield the JSON events of the streamed
 * response. `Event` isn't checked: it's the type that the API documents for
 * the request.
 */
export async function* streamOpenAIEvents<Event>(
  url: string,
  apiKey: string | null,
  body: object,
  signal: AbortSignal
): AsyncGenerator<Event> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  // Local servers usually don't need a key.
  if (apiKey !== null) {
    headers.authorization = `Bearer ${apiKey}`;
  }

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    throw new OpenAIConnectionError(
      error instanceof Error ? error.message : String(error)
    );
  }
  if (!response.ok) {
    throw await _getResponseError(response);
  }
  if (response.body === null) {
    throw new OpenAIAPIError(response.status, 'The response has no body.');
  }

  for await (const { event, data } of _readServerSentEvents(response.body)) {
    if (data === '[DONE]') {
      return;
    }
    const parsed: unknown = JSON.parse(data);
    // Errors that happen after the response started streaming, e.g. on
    // OpenRouter when the upstream provider fails.
    if (event === 'error' || (parsed as { error?: unknown } | null)?.error) {
      throw new OpenAIAPIError(
        null,
        _getErrorMessage(parsed) ?? 'The server sent an error.'
      );
    }
    yield parsed as Event;
  }
}

/**
 * Classify an error from `streamOpenAIEvents` for display. `name` is the
 * provider name for the message.
 */
export function describeOpenAIError(error: unknown, name: string): ChatError {
  if (error instanceof OpenAIConnectionError) {
    return { type: 'connection', provider: name, message: error.message };
  }
  if (error instanceof OpenAIAPIError) {
    switch (error.status) {
      case 401:
        return { type: 'auth', provider: name, message: error.message };
      case 403:
        return { type: 'permission', message: error.message };
      case 429:
        return { type: 'rate-limit', provider: name };
      default:
        return { type: 'api', status: error.status, message: error.message };
    }
  }
  return describeUnknownChatError(error);
}
