/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Turn a conversation into the transcript to render. This is used by a
 * selector, so it must only import types from the provider SDKs.
 */

import type { BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { ResponseInputItem } from 'openai/resources/responses/responses';
import type {
  ChatConversation,
  ChatTranscriptItem,
} from 'firefox-profiler/types';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import { VIEW_CONTEXT_START } from 'firefox-profiler/app-logic/profile-chat/view-context';
import { getProfilerCliArgsFromInput } from 'firefox-profiler/app-logic/profile-chat/profiler-cli-tool';

type ToolCallResult = { text: string; isError: boolean };

// OpenAI tool results don't have an error flag, so the results of failed
// commands start with this prefix.
const OPENAI_TOOL_ERROR_PREFIX = 'Error: ';

/**
 * The output of an OpenAI tool result, which marks errors with the prefix
 * that the transcript looks for.
 */
export function getOpenAIToolOutput(text: string, isError: boolean): string {
  return isError && !text.startsWith(OPENAI_TOOL_ERROR_PREFIX)
    ? OPENAI_TOOL_ERROR_PREFIX + text
    : text;
}

// In Chat Completions user messages, the view context follows the user's text
// after this separator.
const OPENAI_VIEW_CONTEXT_SEPARATOR = '\n\n' + VIEW_CONTEXT_START;

function _getAnthropicTranscript(
  messages: BetaMessageParam[]
): ChatTranscriptItem[] {
  const items: ChatTranscriptItem[] = [];
  const toolResults = new Map<string, ToolCallResult>();
  for (const message of messages) {
    if (message.role !== 'user' || typeof message.content === 'string') {
      continue;
    }
    for (const block of message.content ?? []) {
      if (block.type === 'tool_result') {
        toolResults.set(block.tool_use_id, {
          text:
            typeof block.content === 'string'
              ? block.content
              : (block.content ?? [])
                  .map((part) => (part.type === 'text' ? part.text : ''))
                  .join(''),
          isError: block.is_error ?? false,
        });
      }
    }
  }

  for (const message of messages) {
    const { role, content } = message;
    if (role !== 'user' && role !== 'assistant') {
      continue;
    }
    if (typeof content === 'string') {
      items.push({ type: role, text: content });
      continue;
    }
    for (const block of content ?? []) {
      switch (block.type) {
        case 'text':
          if (role === 'user' && block.text.startsWith(VIEW_CONTEXT_START)) {
            break;
          }
          if (block.text !== '') {
            items.push({ type: role, text: block.text });
          }
          break;
        case 'tool_use':
          items.push({
            type: 'tool-call',
            id: block.id,
            command:
              getProfilerCliArgsFromInput(block.input) ??
              JSON.stringify(block.input),
            result: toolResults.get(block.id) ?? null,
          });
          break;
        default:
          // Thinking, tool results and fallback markers aren't shown.
          break;
      }
    }
  }
  return items;
}

function _getOpenAIText(
  content: ChatCompletionMessageParam['content'] | undefined
): string {
  if (typeof content === 'string') {
    return content;
  }
  return (content ?? [])
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('');
}

function _getOpenAIChatTranscript(
  messages: ChatCompletionMessageParam[]
): ChatTranscriptItem[] {
  const toolResults = new Map<string, ToolCallResult>();
  for (const message of messages) {
    if (message.role === 'tool') {
      const text = _getOpenAIText(message.content);
      toolResults.set(message.tool_call_id, {
        text,
        isError: text.startsWith(OPENAI_TOOL_ERROR_PREFIX),
      });
    }
  }

  const items: ChatTranscriptItem[] = [];
  for (const message of messages) {
    switch (message.role) {
      case 'user': {
        const text = _getOpenAIText(message.content);
        const end = text.lastIndexOf(OPENAI_VIEW_CONTEXT_SEPARATOR);
        items.push({
          type: 'user',
          text: end === -1 ? text : text.slice(0, end),
        });
        break;
      }
      case 'assistant': {
        const text = _getOpenAIText(message.content);
        if (text !== '') {
          items.push({ type: 'assistant', text });
        }
        for (const toolCall of message.tool_calls ?? []) {
          if (toolCall.type !== 'function') {
            continue;
          }
          items.push({
            type: 'tool-call',
            id: toolCall.id,
            command: _getCommand(toolCall.function.arguments),
            result: toolResults.get(toolCall.id) ?? null,
          });
        }
        break;
      }
      default:
        // System and tool messages aren't shown.
        break;
    }
  }
  return items;
}

// The command line in the JSON arguments of an OpenAI function call, or the
// arguments as the model sent them.
function _getCommand(args: string): string {
  try {
    return getProfilerCliArgsFromInput(JSON.parse(args)) ?? args;
  } catch {
    return args;
  }
}

function _getOpenAIResponsesTranscript(
  items: ResponseInputItem[]
): ChatTranscriptItem[] {
  const toolResults = new Map<string, ToolCallResult>();
  for (const item of items) {
    if (
      item.type === 'function_call_output' &&
      typeof item.call_id === 'string' &&
      typeof item.output === 'string'
    ) {
      toolResults.set(item.call_id, {
        text: item.output,
        isError: item.output.startsWith(OPENAI_TOOL_ERROR_PREFIX),
      });
    }
  }

  const transcript: ChatTranscriptItem[] = [];
  for (const item of items) {
    if (item.type === 'function_call') {
      transcript.push({
        type: 'tool-call',
        id: item.call_id,
        command: _getCommand(item.arguments),
        result: toolResults.get(item.call_id) ?? null,
      });
      continue;
    }
    if (
      !('role' in item) ||
      !('content' in item) ||
      (item.type ?? 'message') !== 'message'
    ) {
      // Reasoning and tool results aren't shown.
      continue;
    }
    const { role, content } = item;
    if (role !== 'user' && role !== 'assistant') {
      continue;
    }
    if (typeof content === 'string') {
      transcript.push({ type: role, text: content });
      continue;
    }
    const text = content
      .map((part) => {
        if (part.type === 'input_text' || part.type === 'output_text') {
          return part.text.startsWith(VIEW_CONTEXT_START) ? '' : part.text;
        }
        return '';
      })
      .filter((partText) => partText !== '')
      .join('\n\n');
    if (text !== '') {
      transcript.push({ type: role, text });
    }
  }
  return transcript;
}

/**
 * The user's text (without the view context block), the assistant's text, and
 * each tool call paired with its result.
 */
export function getChatTranscriptItems(
  conversation: ChatConversation
): ChatTranscriptItem[] {
  switch (conversation.format) {
    case 'anthropic':
      return _getAnthropicTranscript(conversation.messages);
    case 'openai-chat':
      return _getOpenAIChatTranscript(conversation.messages);
    case 'openai-responses':
      return _getOpenAIResponsesTranscript(conversation.messages);
    default:
      throw assertExhaustiveCheck(conversation);
  }
}
