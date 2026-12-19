/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The chat provider for OpenAI-compatible Chat Completions endpoints: OpenAI,
 * OpenRouter, local servers such as Ollama or LM Studio, and gateways.
 */

import type {
  ChatCompletionAssistantMessageParam,
  ChatCompletionChunk,
  ChatCompletionFunctionTool,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions';
import { getSystemPromptParts } from 'firefox-profiler/app-logic/profile-chat/system-prompt';
import {
  getProfilerCliArgs,
  PROFILER_CLI_TOOL_DESCRIPTION,
  PROFILER_CLI_TOOL_NAME,
  PROFILER_CLI_TOOL_PARAMETERS,
} from 'firefox-profiler/app-logic/profile-chat/profiler-cli-tool';
import { describeOpenAIError, streamOpenAIEvents } from './openai-client';
import { getOpenAIToolOutput } from './transcript';
import type {
  ChatProvider,
  ProviderResponse,
  ProviderStopReason,
  ToolCall,
} from './types';

export type OpenAIChatProviderOptions = {
  // The name for error messages, e.g. "OpenAI" or "localhost:11434".
  name: string;
  baseURL: string;
  // Local servers usually don't need one.
  apiKey: string | null;
  model: string;
};

type StreamedToolCall = { id: string; name: string; arguments: string };

// Counts the ids given to tool calls that came without one, so that they're
// unique for the whole conversation.
let _generatedToolCallIdCount = 0;

// Not strict: other servers than OpenAI may reject or ignore the field, and
// the arguments are checked anyway.
const PROFILER_CLI_TOOL: ChatCompletionFunctionTool = {
  type: 'function',
  function: {
    name: PROFILER_CLI_TOOL_NAME,
    description: PROFILER_CLI_TOOL_DESCRIPTION,
    parameters: PROFILER_CLI_TOOL_PARAMETERS,
  },
};

/**
 * A function tool call, with its JSON arguments checked. Unparseable arguments
 * are reported to the model as invalid input.
 */
export function parseFunctionToolCall(
  id: string,
  name: string,
  args: string
): ToolCall {
  let input: unknown = null;
  try {
    input = JSON.parse(args);
  } catch {
    // Left as null.
  }
  return { id, name, args: getProfilerCliArgs(name, input) };
}

type FinishReason = ChatCompletionChunk.Choice['finish_reason'];

function _getStopReason(
  finishReason: FinishReason,
  hasToolCalls: boolean,
  hasRefusal: boolean
): ProviderStopReason {
  switch (finishReason) {
    case 'length':
      return 'max-tokens';
    case 'content_filter':
      return 'refusal';
    default:
      // 'stop', 'tool_calls', null from servers that leave it out, and the
      // values of other servers, such as OpenRouter's 'error'.
      if (hasRefusal) {
        return 'refusal';
      }
      // Some servers end with 'stop' even when there are tool calls.
      return hasToolCalls ? 'tool-calls' : 'end';
  }
}

/**
 * A turn that was stopped or failed before the model answered leaves its user
 * message without a reply, so the next one follows it directly. Some chat
 * templates, e.g. Gemma's and Mistral's in llama.cpp and LM Studio, reject
 * that, so send them as one message.
 */
function _mergeConsecutiveUserMessages(
  history: ChatCompletionMessageParam[]
): ChatCompletionMessageParam[] {
  const merged: ChatCompletionMessageParam[] = [];
  for (const message of history) {
    const previous = merged[merged.length - 1];
    if (
      previous !== undefined &&
      previous.role === 'user' &&
      message.role === 'user' &&
      typeof previous.content === 'string' &&
      typeof message.content === 'string'
    ) {
      merged[merged.length - 1] = {
        role: 'user',
        content: `${previous.content}\n\n${message.content}`,
      };
    } else {
      merged.push(message);
    }
  }
  return merged;
}

export function createOpenAIChatProvider({
  name,
  baseURL,
  apiKey,
  model,
}: OpenAIChatProviderOptions): ChatProvider<ChatCompletionMessageParam> {
  const url = baseURL.replace(/\/+$/, '') + '/chat/completions';
  const systemPrompt = getSystemPromptParts().join('\n\n');

  return {
    makeUserMessage(text, viewContext) {
      return {
        role: 'user',
        // A plain string, which every compatible server accepts.
        content: `${text}\n\n${viewContext}`,
      };
    },

    async streamResponse(
      history,
      canUseTools,
      signal,
      onText
    ): Promise<ProviderResponse<ChatCompletionMessageParam>> {
      const stream = streamOpenAIEvents<ChatCompletionChunk>(
        url,
        apiKey,
        {
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            ..._mergeConsecutiveUserMessages(history),
          ],
          tools: [PROFILER_CLI_TOOL],
          // Only sent when needed, as some servers don't support it.
          ...(canUseTools ? {} : { tool_choice: 'none' as const }),
          stream: true,
        },
        signal
      );

      let text = '';
      let refusal = '';
      let finishReason: FinishReason = null;
      const toolCalls: StreamedToolCall[] = [];
      // The call that each index last referred to. Some servers leave the
      // index out, and some use the same index for parallel calls with
      // different ids.
      const toolCallsByIndex = new Map<number | undefined, StreamedToolCall>();
      // OpenRouter asks for these to be sent back with tool calls, as some
      // models need their reasoning to continue.
      const reasoningDetails: unknown[] = [];
      for await (const chunk of stream) {
        const choice = chunk.choices[0];
        if (choice === undefined) {
          continue;
        }
        const { delta } = choice;
        if (delta?.content) {
          text += delta.content;
          onText(text);
        }
        if (delta?.refusal) {
          refusal += delta.refusal;
        }
        for (const toolCallDelta of delta?.tool_calls ?? []) {
          const index: number | undefined = toolCallDelta.index;
          let toolCall = toolCallsByIndex.get(index);
          if (
            toolCall === undefined ||
            (toolCallDelta.id &&
              toolCall.id &&
              toolCallDelta.id !== toolCall.id)
          ) {
            toolCall = { id: '', name: '', arguments: '' };
            toolCalls.push(toolCall);
            toolCallsByIndex.set(index, toolCall);
          }
          if (toolCallDelta.id) {
            toolCall.id = toolCallDelta.id;
          }
          if (toolCallDelta.function?.name && toolCall.name === '') {
            toolCall.name = toolCallDelta.function.name;
          }
          toolCall.arguments += toolCallDelta.function?.arguments ?? '';
        }
        const details = (delta as { reasoning_details?: unknown } | undefined)
          ?.reasoning_details;
        if (Array.isArray(details)) {
          reasoningDetails.push(...details);
        }
        if (choice.finish_reason) {
          finishReason = choice.finish_reason;
        }
      }

      const streamedToolCalls = toolCalls.map((toolCall) => ({
        ...toolCall,
        // Some servers leave the id out.
        id: toolCall.id || `call_generated_${++_generatedToolCallIdCount}`,
      }));

      const messages: ChatCompletionMessageParam[] = [];
      if (text !== '' || refusal !== '' || streamedToolCalls.length > 0) {
        const message: ChatCompletionAssistantMessageParam & {
          reasoning_details?: unknown[];
        } = {
          role: 'assistant',
          content: text === '' && streamedToolCalls.length > 0 ? null : text,
        };
        if (refusal !== '') {
          message.refusal = refusal;
        }
        if (streamedToolCalls.length > 0) {
          message.tool_calls = streamedToolCalls.map(
            ({ id, name, arguments: args }) => ({
              id,
              type: 'function',
              function: { name, arguments: args },
            })
          );
        }
        if (reasoningDetails.length > 0) {
          message.reasoning_details = reasoningDetails;
        }
        messages.push(message);
      }

      return {
        messages,
        toolCalls: streamedToolCalls.map(({ id, name, arguments: args }) =>
          parseFunctionToolCall(id, name, args)
        ),
        stop: _getStopReason(
          finishReason,
          streamedToolCalls.length > 0,
          refusal !== ''
        ),
        refusalExplanation: refusal === '' ? null : refusal,
      };
    },

    makeToolResultMessages(results) {
      return results.map(({ id, text, isError }) => ({
        role: 'tool',
        tool_call_id: id,
        content: getOpenAIToolOutput(text, isError),
      }));
    },

    describeError: (error) => describeOpenAIError(error, name),
  };
}
