/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The chat providers the user can choose from, and their settings in
 * localStorage. When localStorage can't be used (e.g. with cookies disabled),
 * they're kept in memory until the page is reloaded.
 *
 * This module is in the main bundle, so it must not import a provider SDK.
 */

import type {
  ChatConversationFormat,
  ChatProviderPreset,
} from 'firefox-profiler/types';

const ENABLED_STORAGE_KEY = 'profiler.chat.enabled';
const PRESET_STORAGE_KEY = 'profiler.chat.provider';
const SETTINGS_STORAGE_KEY_PREFIX = 'profiler.chat.settings.';

export type ChatProviderSettings = {
  readonly apiKey?: string;
  readonly baseURL?: string;
  readonly model?: string;
};

type PresetInfo = {
  readonly format: ChatConversationFormat;
  // The base URL used when the settings don't have one. Null when the format
  // doesn't need one.
  readonly defaultBaseURL: string | null;
  readonly canChangeBaseURL: boolean;
  readonly requiresApiKey: boolean;
  // Whether the user picks the model.
  readonly hasModelChoice: boolean;
  // The model used when the settings don't have one. Null when the user has
  // to pick one.
  readonly defaultModel: string | null;
  // Whether the server is known to have a model list, so that the form shows
  // a dropdown while it loads rather than a text field.
  readonly hasModelList: boolean;
  // Whether the model list can be fetched without an API key.
  readonly isModelListPublic: boolean;
  // Whether the model list says which models support tool calling, so that
  // the others can be left out.
  readonly canFilterToolModels: boolean;
  // Whether the user can get a key by signing in, see openrouter-auth.ts.
  readonly hasSignIn: boolean;
  // The name used in messages like "Could not reach OpenAI". Null to use the
  // host of the base URL.
  readonly name: string | null;
};

export const CHAT_PROVIDER_PRESETS: {
  readonly [K in ChatProviderPreset]: PresetInfo;
} = {
  anthropic: {
    format: 'anthropic',
    defaultBaseURL: null,
    canChangeBaseURL: false,
    requiresApiKey: true,
    hasModelChoice: true,
    defaultModel: 'claude-opus-5-5',
    hasModelList: true,
    isModelListPublic: false,
    canFilterToolModels: false,
    hasSignIn: false,
    name: 'Anthropic',
  },
  openai: {
    // Chat Completions doesn't support function tools with reasoning on all
    // of OpenAI's reasoning models.
    format: 'openai-responses',
    defaultBaseURL: 'https://api.openai.com/v1',
    canChangeBaseURL: false,
    requiresApiKey: true,
    hasModelChoice: true,
    defaultModel: null,
    hasModelList: true,
    isModelListPublic: false,
    canFilterToolModels: false,
    hasSignIn: false,
    name: 'OpenAI',
  },
  openrouter: {
    format: 'openai-chat',
    defaultBaseURL: 'https://openrouter.ai/api/v1',
    canChangeBaseURL: false,
    requiresApiKey: true,
    hasModelChoice: true,
    defaultModel: null,
    hasModelList: true,
    isModelListPublic: true,
    canFilterToolModels: true,
    hasSignIn: true,
    name: 'OpenRouter',
  },
  local: {
    format: 'openai-chat',
    // Ollama's OpenAI-compatible endpoint. LM Studio uses port 1234.
    defaultBaseURL: 'http://localhost:11434/v1',
    canChangeBaseURL: true,
    requiresApiKey: false,
    hasModelChoice: true,
    defaultModel: null,
    hasModelList: false,
    isModelListPublic: false,
    canFilterToolModels: false,
    hasSignIn: false,
    name: null,
  },
  custom: {
    format: 'openai-chat',
    defaultBaseURL: '',
    canChangeBaseURL: true,
    requiresApiKey: false,
    hasModelChoice: true,
    defaultModel: null,
    hasModelList: false,
    isModelListPublic: false,
    canFilterToolModels: false,
    hasSignIn: false,
    name: null,
  },
};

export const CHAT_PROVIDER_PRESET_ORDER: ChatProviderPreset[] = [
  'anthropic',
  'openai',
  'openrouter',
  'local',
  'custom',
];

const _memoryStorage = new Map<string, string>();

function _getItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return _memoryStorage.get(key) ?? null;
  }
}

// Removes the item when `value` is null.
function _setItem(key: string, value: string | null): void {
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    if (value === null) {
      _memoryStorage.delete(key);
    } else {
      _memoryStorage.set(key, value);
    }
  }
}

function _isPreset(value: string | null): value is ChatProviderPreset {
  return CHAT_PROVIDER_PRESET_ORDER.some((preset) => preset === value);
}

/**
 * The chat is hidden unless enabled from the console with
 * window.experimental.enableProfileChat(), which is remembered in this browser.
 */
export function isChatFeatureEnabled(): boolean {
  return _getItem(ENABLED_STORAGE_KEY) === 'true';
}

export function storeChatFeatureEnabled(isEnabled: boolean): void {
  _setItem(ENABLED_STORAGE_KEY, isEnabled ? 'true' : null);
}

export function getStoredProviderPreset(): ChatProviderPreset {
  const preset = _getItem(PRESET_STORAGE_KEY);
  return _isPreset(preset) ? preset : 'anthropic';
}

export function getStoredProviderSettings(
  preset: ChatProviderPreset
): ChatProviderSettings {
  try {
    const json = _getItem(SETTINGS_STORAGE_KEY_PREFIX + preset);
    const settings: unknown = json === null ? null : JSON.parse(json);
    if (typeof settings !== 'object' || settings === null) {
      return {};
    }
    const { apiKey, baseURL, model } = settings as Record<string, unknown>;
    return {
      ...(typeof apiKey === 'string' && apiKey !== '' ? { apiKey } : {}),
      ...(typeof baseURL === 'string' && baseURL !== '' ? { baseURL } : {}),
      ...(typeof model === 'string' && model !== '' ? { model } : {}),
    };
  } catch {
    return {};
  }
}

export function storeProviderPreset(preset: ChatProviderPreset): void {
  _setItem(PRESET_STORAGE_KEY, preset);
}

export function storeProviderSettings(
  preset: ChatProviderPreset,
  settings: ChatProviderSettings
): void {
  _setItem(SETTINGS_STORAGE_KEY_PREFIX + preset, JSON.stringify(settings));
}

export function getBaseURL(
  preset: ChatProviderPreset,
  settings: ChatProviderSettings
): string {
  const info = CHAT_PROVIDER_PRESETS[preset];
  if (info.canChangeBaseURL && settings.baseURL) {
    return settings.baseURL;
  }
  return info.defaultBaseURL ?? '';
}

/**
 * The model to send messages to, or null when none is chosen yet.
 */
export function getModel(
  preset: ChatProviderPreset,
  settings: ChatProviderSettings
): string | null {
  return settings.model ?? CHAT_PROVIDER_PRESETS[preset].defaultModel;
}

/**
 * Whether `settings` has everything needed to send a message.
 */
export function hasCompleteSettings(
  preset: ChatProviderPreset,
  settings: ChatProviderSettings
): boolean {
  const info = CHAT_PROVIDER_PRESETS[preset];
  return (
    (!info.requiresApiKey || Boolean(settings.apiKey)) &&
    (!info.hasModelChoice || getModel(preset, settings) !== null) &&
    (info.defaultBaseURL === null || getBaseURL(preset, settings) !== '')
  );
}

/**
 * The provider name for messages, e.g. "OpenAI" or "localhost:11434".
 */
export function getProviderDisplayName(
  preset: ChatProviderPreset,
  settings: ChatProviderSettings
): string {
  const { name } = CHAT_PROVIDER_PRESETS[preset];
  if (name !== null) {
    return name;
  }
  const baseURL = getBaseURL(preset, settings);
  try {
    return new URL(baseURL).host;
  } catch {
    return baseURL;
  }
}

const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=1000';

// OpenAI's list also has embedding, speech, image and moderation models, and
// no field to tell them apart from the models that can chat.
function _isOpenAIChatModel(id: string): boolean {
  return (
    /^(gpt-|o\d|chatgpt-)/.test(id) &&
    !/(audio|realtime|transcribe|diarize|tts|image|embedding|moderation|search|instruct)/.test(
      id
    )
  );
}

function _getModelListHeaders(
  isAnthropic: boolean,
  apiKey: string | null
): Record<string, string> {
  if (isAnthropic) {
    return {
      'x-api-key': apiKey ?? '',
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };
  }
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

async function _getResponseError(response: Response): Promise<Error> {
  const status = `${response.status} ${response.statusText}`.trim();
  try {
    const json = (await response.json()) as { error?: { message?: unknown } };
    const message = json?.error?.message;
    return new Error(typeof message === 'string' ? message : status);
  } catch {
    return new Error(status);
  }
}

/**
 * List the models that can be used with a preset. This uses fetch rather than
 * the SDKs so that the settings form doesn't load them. Anthropic's models
 * are in the order of the API, newest first, and the others are sorted by id.
 * On OpenRouter, models that don't list "tools" in their supported parameters
 * are left out.
 */
export async function fetchModelList(
  preset: ChatProviderPreset,
  baseURL: string,
  apiKey: string | null,
  signal: AbortSignal
): Promise<string[]> {
  const { format, canFilterToolModels } = CHAT_PROVIDER_PRESETS[preset];
  const isAnthropic = format === 'anthropic';
  const response = await fetch(
    isAnthropic
      ? ANTHROPIC_MODELS_URL
      : baseURL.replace(/\/+$/, '') + '/models',
    { headers: _getModelListHeaders(isAnthropic, apiKey), signal }
  );
  if (!response.ok) {
    throw await _getResponseError(response);
  }
  const json = (await response.json()) as { data?: unknown };
  if (!Array.isArray(json.data)) {
    throw new Error('Unexpected response');
  }
  const ids = json.data
    .filter(
      (model: { supported_parameters?: unknown }) =>
        !canFilterToolModels ||
        (Array.isArray(model?.supported_parameters) &&
          model.supported_parameters.includes('tools'))
    )
    .map((model: { id?: unknown }) => model?.id)
    .filter((id): id is string => typeof id === 'string')
    .filter((id) => preset !== 'openai' || _isOpenAIChatModel(id));
  return isAnthropic ? ids : ids.sort();
}
