/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import { Localized } from '@fluent/react';
import {
  CHAT_PROVIDER_PRESETS,
  CHAT_PROVIDER_PRESET_ORDER,
  fetchModelList,
  getBaseURL,
  getModel,
  getStoredProviderSettings,
  hasCompleteSettings,
  storeProviderSettings,
  type ChatProviderSettings as Settings,
} from 'firefox-profiler/app-logic/profile-chat/provider-settings';
import {
  createPkceParams,
  exchangeOpenRouterCode,
  getOpenRouterAuthURL,
  OpenRouterSignInCancelledError,
  OpenRouterSignInFailedError,
  waitForOpenRouterCode,
  type PkceParams,
} from 'firefox-profiler/app-logic/profile-chat/providers/openrouter-auth';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import { ChatErrorMessage } from './ChatTranscript';
import type { ChatError, ChatProviderPreset } from 'firefox-profiler/types';

type Props = {
  // The selected provider.
  readonly preset: ChatProviderPreset;
  readonly error: ChatError | null;
  readonly onSave: (preset: ChatProviderPreset, settings: Settings) => void;
  readonly onForgetApiKey: (preset: ChatProviderPreset) => void;
  // Null when there's nothing to go back to, because no provider is set up yet.
  readonly onCancel: (() => void) | null;
};

type ModelList =
  | { readonly status: 'none' }
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly models: string[] }
  | { readonly status: 'error'; readonly message: string };

// The value of the select option that switches to typing a model name.
const OTHER_MODEL_VALUE = '__other__';

// Wait for the user to stop typing a key before fetching models.
const MODEL_LIST_DELAY_MS = 500;

// How often to check whether the OpenRouter window was closed, and how long
// to wait for the code after that.
const POPUP_CLOSED_POLL_MS = 500;
const POPUP_CLOSED_DELAY_MS = 1000;

const LOCAL_MODELS_DOCS_URL =
  'https://github.com/firefox-devtools/profiler/blob/main/docs-developer/profile-chat.md#local-models';

function _link(href: string) {
  return <a href={href} target="_blank" rel="noopener noreferrer" />;
}

function PresetDescription({
  preset,
}: {
  readonly preset: ChatProviderPreset;
}) {
  switch (preset) {
    case 'anthropic':
      return (
        <Localized
          id="ChatProviderSettings--description-anthropic"
          elems={{ a: _link('https://console.anthropic.com/settings/keys') }}
        >
          <p>
            Enter an <a>Anthropic API key</a> to ask questions about this
            profile.
          </p>
        </Localized>
      );
    case 'openai':
      return (
        <Localized
          id="ChatProviderSettings--description-openai"
          elems={{ a: _link('https://platform.openai.com/api-keys') }}
        >
          <p>
            Enter an <a>OpenAI API key</a> and pick a model to ask questions
            about this profile.
          </p>
        </Localized>
      );
    case 'openrouter':
      return (
        <Localized
          id="ChatProviderSettings--description-openrouter"
          elems={{ a: _link('https://openrouter.ai/settings/keys') }}
        >
          <p>
            Connect your OpenRouter account to create an API key for this site,
            or paste an existing <a>OpenRouter key</a>. OpenRouter gives access
            to models from many providers.
          </p>
        </Localized>
      );
    case 'local':
      return (
        <Localized
          id="ChatProviderSettings--description-local"
          elems={{ a: _link(LOCAL_MODELS_DOCS_URL) }}
        >
          <p>
            Use a model running on this computer, through its OpenAI-compatible
            API. The model needs to support tool calling and a long context.
            Ollama needs to allow requests from this site, see the{' '}
            <a>documentation</a>.
          </p>
        </Localized>
      );
    case 'custom':
      return (
        <Localized id="ChatProviderSettings--description-custom">
          <p>
            Use any server that implements the OpenAI Chat Completions API, such
            as a company gateway. The model needs to support tool calling.
          </p>
        </Localized>
      );
    default:
      throw assertExhaustiveCheck(preset);
  }
}

const PRESET_LABELS: {
  readonly [K in ChatProviderPreset]: { l10nId: string; fallback: string };
} = {
  anthropic: {
    l10nId: 'ChatProviderSettings--provider-anthropic',
    fallback: 'Anthropic',
  },
  openai: {
    l10nId: 'ChatProviderSettings--provider-openai',
    fallback: 'OpenAI',
  },
  openrouter: {
    l10nId: 'ChatProviderSettings--provider-openrouter',
    fallback: 'OpenRouter',
  },
  local: {
    l10nId: 'ChatProviderSettings--provider-local',
    fallback: 'Local model (Ollama, LM Studio)',
  },
  custom: {
    l10nId: 'ChatProviderSettings--provider-custom',
    fallback: 'Other OpenAI-compatible server',
  },
};

function PresetPrivacy({ preset }: { readonly preset: ChatProviderPreset }) {
  switch (preset) {
    case 'anthropic':
      return (
        <Localized id="ChatProviderSettings--privacy-anthropic">
          <p className="chatProviderSettingsPrivacy">
            Settings are stored in this browser only. Your questions and the
            parts of the profile needed to answer them, such as function names,
            URLs and marker data, are sent to Anthropic.
          </p>
        </Localized>
      );
    case 'openai':
      return (
        <Localized id="ChatProviderSettings--privacy-openai">
          <p className="chatProviderSettingsPrivacy">
            Settings are stored in this browser only. Your questions and the
            parts of the profile needed to answer them, such as function names,
            URLs and marker data, are sent to OpenAI.
          </p>
        </Localized>
      );
    case 'openrouter':
      return (
        <Localized
          id="ChatProviderSettings--privacy-openrouter"
          elems={{ a: _link('https://openrouter.ai/settings/keys') }}
        >
          <p className="chatProviderSettingsPrivacy">
            Settings are stored in this browser only. Your questions and the
            parts of the profile needed to answer them, such as function names,
            URLs and marker data, are sent to OpenRouter and to the provider of
            the model you pick. You can revoke the key in your{' '}
            <a>OpenRouter settings</a>.
          </p>
        </Localized>
      );
    case 'local':
      return (
        <Localized id="ChatProviderSettings--privacy-local">
          <p className="chatProviderSettingsPrivacy">
            Settings are stored in this browser only. Your questions and the
            parts of the profile needed to answer them stay on this computer,
            unless the URL points to another machine.
          </p>
        </Localized>
      );
    case 'custom':
      return (
        <Localized id="ChatProviderSettings--privacy-custom">
          <p className="chatProviderSettingsPrivacy">
            Settings are stored in this browser only. Your questions and the
            parts of the profile needed to answer them, such as function names,
            URLs and marker data, are sent to the server at this URL.
          </p>
        </Localized>
      );
    default:
      throw assertExhaustiveCheck(preset);
  }
}

function SignInStatusMessage({ signIn }: { readonly signIn: SignInStatus }) {
  switch (signIn.status) {
    case 'idle':
      return null;
    case 'waiting':
      return (
        <Localized id="ChatProviderSettings--connect-waiting">
          <span className="chatProviderSettingsHint">
            Finish signing in to OpenRouter in the window that opened.
          </span>
        </Localized>
      );
    case 'popup-blocked':
      return (
        <Localized id="ChatProviderSettings--connect-popup-blocked">
          <span className="chatError">
            The OpenRouter window was blocked. Allow pop-ups for this site, or
            paste a key instead.
          </span>
        </Localized>
      );
    case 'cancelled':
      return (
        <Localized id="ChatProviderSettings--connect-cancelled">
          <span className="chatProviderSettingsHint">
            The OpenRouter sign-in was cancelled.
          </span>
        </Localized>
      );
    case 'window-closed':
      return (
        <Localized id="ChatProviderSettings--connect-window-closed">
          <span className="chatProviderSettingsHint">
            The OpenRouter window was closed before the sign-in finished.
          </span>
        </Localized>
      );
    case 'timed-out':
      return (
        <Localized id="ChatProviderSettings--connect-timed-out">
          <span className="chatError">
            The OpenRouter sign-in took too long. Connect again to retry.
          </span>
        </Localized>
      );
    case 'no-code':
      return (
        <Localized id="ChatProviderSettings--connect-no-code">
          <span className="chatError">
            OpenRouter didn’t send back a sign-in code. Connect again to retry.
          </span>
        </Localized>
      );
    case 'error':
      return (
        <Localized
          id="ChatProviderSettings--connect-error"
          vars={{ message: signIn.message }}
        >
          <span className="chatError">
            Could not connect OpenRouter: {signIn.message}
          </span>
        </Localized>
      );
    default:
      throw assertExhaustiveCheck(signIn);
  }
}

/**
 * Fetch the model list of the provider while the form is shown, so that the
 * model field can suggest them.
 */
function useModelList(
  preset: ChatProviderPreset,
  baseURL: string,
  apiKey: string
): ModelList {
  const [modelList, setModelList] = React.useState<ModelList>({
    status: 'none',
  });
  const info = CHAT_PROVIDER_PRESETS[preset];
  const canFetch =
    info.hasModelChoice &&
    (info.defaultBaseURL === null || baseURL !== '') &&
    (info.isModelListPublic || !info.requiresApiKey || apiKey !== '');

  React.useEffect(() => {
    if (!canFetch) {
      setModelList({ status: 'none' });
      return undefined;
    }
    setModelList({ status: 'loading' });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchModelList(preset, baseURL, apiKey || null, controller.signal).then(
        (models) => setModelList({ status: 'loaded', models }),
        (error) => {
          if (!controller.signal.aborted) {
            setModelList({ status: 'error', message: error.message });
          }
        }
      );
    }, MODEL_LIST_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [canFetch, preset, baseURL, apiKey]);

  return modelList;
}

type SignInStatus =
  | { readonly status: 'idle' }
  | { readonly status: 'waiting' }
  | { readonly status: 'popup-blocked' }
  | { readonly status: 'cancelled' }
  | { readonly status: 'window-closed' }
  | { readonly status: 'timed-out' }
  | { readonly status: 'no-code' }
  | { readonly status: 'error'; readonly message: string };

/**
 * The "Connect OpenRouter" flow, see openrouter-auth.ts. The PKCE parameters
 * are prepared ahead of the click, so that the popup opens synchronously.
 */
function useOpenRouterSignIn(
  isEnabled: boolean,
  onApiKey: (apiKey: string) => void
) {
  const [pkce, setPkce] = React.useState<PkceParams | null>(null);
  const [signIn, setSignIn] = React.useState<SignInStatus>({ status: 'idle' });
  const controllerRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    if (!isEnabled || pkce !== null) {
      return undefined;
    }
    let isCancelled = false;
    createPkceParams().then((params) => {
      if (!isCancelled) {
        setPkce(params);
      }
    });
    return () => {
      isCancelled = true;
    };
  }, [isEnabled, pkce]);

  React.useEffect(() => {
    if (!isEnabled) {
      controllerRef.current?.abort();
      setSignIn({ status: 'idle' });
    }
  }, [isEnabled]);

  React.useEffect(() => () => controllerRef.current?.abort(), []);

  const connect = React.useCallback(() => {
    if (pkce === null) {
      return;
    }
    const popup = window.open(
      getOpenRouterAuthURL(pkce, window.location.origin),
      'profiler-openrouter-auth',
      'popup,width=600,height=760'
    );
    if (popup === null) {
      setSignIn({ status: 'popup-blocked' });
      return;
    }
    // Like noopener, so that the OpenRouter pages can't navigate this one.
    // noopener itself would hide whether the popup was blocked.
    popup.opener = null;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setSignIn({ status: 'waiting' });

    // The callback page closes the window after sending the code, so a
    // closed window only means something after a while. It doesn't stop the
    // sign-in, in case the code comes anyway.
    let closedTimeout: ReturnType<typeof setTimeout> | undefined;
    const closedInterval = setInterval(() => {
      if (popup.closed) {
        clearInterval(closedInterval);
        closedTimeout = setTimeout(
          () =>
            setSignIn((current) =>
              current.status === 'waiting'
                ? { status: 'window-closed' }
                : current
            ),
          POPUP_CLOSED_DELAY_MS
        );
      }
    }, POPUP_CLOSED_POLL_MS);
    const stopWatchingPopup = () => {
      clearInterval(closedInterval);
      clearTimeout(closedTimeout);
    };
    controller.signal.addEventListener('abort', stopWatchingPopup);
    // Codes are single-use, so prepare the next sign-in.
    setPkce(null);

    waitForOpenRouterCode(pkce.state, controller.signal)
      .then((code) =>
        exchangeOpenRouterCode(code, pkce.codeVerifier, controller.signal)
      )
      .then(
        (apiKey) => {
          stopWatchingPopup();
          setSignIn({ status: 'idle' });
          onApiKey(apiKey);
        },
        (error) => {
          stopWatchingPopup();
          if (controller.signal.aborted) {
            return;
          }
          if (error instanceof OpenRouterSignInCancelledError) {
            setSignIn({ status: 'cancelled' });
          } else if (error instanceof OpenRouterSignInFailedError) {
            setSignIn({ status: error.reason });
          } else {
            setSignIn({ status: 'error', message: error.message });
          }
        }
      );
  }, [pkce, onApiKey]);

  return { canConnect: pkce !== null, signIn, connect };
}

export function ChatProviderSettings({
  preset: selectedPreset,
  error,
  onSave,
  onForgetApiKey,
  onCancel,
}: Props) {
  const [preset, setPreset] = React.useState(selectedPreset);
  const [stored, setStored] = React.useState(() =>
    getStoredProviderSettings(selectedPreset)
  );
  const [apiKey, setApiKey] = React.useState(stored.apiKey ?? '');
  const [baseURL, setBaseURL] = React.useState(
    getBaseURL(selectedPreset, stored)
  );
  // The URL that the user finished typing. The model list is only fetched
  // from it, so that the API key isn't sent to the hosts of partial URLs.
  const [finishedBaseURL, setFinishedBaseURL] = React.useState(() =>
    getBaseURL(selectedPreset, stored).trim()
  );
  const [model, setModel] = React.useState(
    getModel(selectedPreset, stored) ?? ''
  );
  const info = CHAT_PROVIDER_PRESETS[preset];
  const modelList = useModelList(
    preset,
    baseURL.trim() === finishedBaseURL ? finishedBaseURL : '',
    apiKey.trim()
  );
  // Whether the model is typed instead of picked from the list.
  const [isTypingModel, setIsTypingModel] = React.useState(false);
  const providerSelectRef = React.useRef<HTMLSelectElement>(null);
  const apiKeyInputRef = React.useRef<HTMLInputElement>(null);
  const isModelFocusPendingRef = React.useRef(false);
  const modelFieldRef = React.useRef<HTMLInputElement & HTMLSelectElement>(
    null
  );

  // The form replaces the drawer's content, including the button that opened
  // it, so the focus would be lost otherwise.
  React.useEffect(() => {
    providerSelectRef.current?.focus();
  }, []);

  const onPresetChange = React.useCallback(
    (event: React.ChangeEvent<HTMLSelectElement>) => {
      const newPreset = event.target.value as ChatProviderPreset;
      const settings = getStoredProviderSettings(newPreset);
      setPreset(newPreset);
      setStored(settings);
      setApiKey(settings.apiKey ?? '');
      setBaseURL(getBaseURL(newPreset, settings));
      setFinishedBaseURL(getBaseURL(newPreset, settings).trim());
      setModel(getModel(newPreset, settings) ?? '');
      setIsTypingModel(false);
    },
    []
  );

  const onBaseURLChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setBaseURL(event.target.value),
    []
  );
  const onBaseURLBlur = React.useCallback(
    () => setFinishedBaseURL(baseURL.trim()),
    [baseURL]
  );
  const onApiKeyChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setApiKey(event.target.value),
    []
  );
  const onModelChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setModel(event.target.value),
    []
  );
  const onModelSelectChange = React.useCallback(
    (event: React.ChangeEvent<HTMLSelectElement>) => {
      if (event.target.value === OTHER_MODEL_VALUE) {
        setIsTypingModel(true);
      } else {
        setModel(event.target.value);
      }
    },
    []
  );
  const modelListModels =
    modelList.status === 'loaded' && modelList.models.length > 0
      ? modelList.models
      : null;
  // The dropdown is also shown, disabled, while the list is still to come.
  const isPickingModel =
    !isTypingModel &&
    (modelListModels !== null ||
      (info.hasModelList &&
        modelList.status !== 'error' &&
        modelList.status !== 'loaded'));

  React.useEffect(() => {
    if (
      isModelFocusPendingRef.current &&
      (modelList.status === 'loaded' || modelList.status === 'error')
    ) {
      isModelFocusPendingRef.current = false;
      modelFieldRef.current?.focus();
    }
  }, [modelList.status]);

  React.useEffect(() => {
    if (isTypingModel) {
      modelFieldRef.current?.focus();
    }
  }, [isTypingModel]);

  const settings: Settings = React.useMemo(() => {
    const { canChangeBaseURL, hasModelChoice } = CHAT_PROVIDER_PRESETS[preset];
    return {
      ...(apiKey.trim() !== '' ? { apiKey: apiKey.trim() } : {}),
      ...(canChangeBaseURL && baseURL.trim() !== ''
        ? { baseURL: baseURL.trim() }
        : {}),
      ...(hasModelChoice && model.trim() !== '' ? { model: model.trim() } : {}),
    };
  }, [preset, apiKey, baseURL, model]);
  const canSave = hasCompleteSettings(preset, settings);

  const onSubmit = React.useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      if (canSave) {
        onSave(preset, settings);
      }
    },
    [canSave, onSave, preset, settings]
  );

  // The key is stored right away, so that it isn't lost when the form is
  // left without saving: it was created in the user's OpenRouter account.
  const onSignInApiKey = React.useCallback((newApiKey: string) => {
    const newStored = {
      ...getStoredProviderSettings('openrouter'),
      apiKey: newApiKey,
    };
    storeProviderSettings('openrouter', newStored);
    setStored(newStored);
    setApiKey(newApiKey);
    // The Connect button goes away, and the model is what's left to choose.
    // The model dropdown is disabled until the list is reloaded with the key.
    modelFieldRef.current?.focus();
    isModelFocusPendingRef.current = true;
  }, []);
  const { canConnect, signIn, connect } = useOpenRouterSignIn(
    info.hasSignIn,
    onSignInApiKey
  );

  const onForgetApiKeyClick = React.useCallback(() => {
    onForgetApiKey(preset);
    setApiKey('');
    setStored(getStoredProviderSettings(preset));
    // The Forget key button goes away.
    apiKeyInputRef.current?.focus();
  }, [onForgetApiKey, preset]);

  return (
    <form className="chatProviderSettings" onSubmit={onSubmit}>
      {onCancel === null ? (
        <Localized id="ChatProviderSettings--intro">
          <p className="chatProviderSettingsIntro">
            Ask questions about this profile in plain language. An AI model
            looks through the profile and explains what it finds, using your own
            account with the provider you choose.
          </p>
        </Localized>
      ) : null}
      <label className="chatProviderSettingsField">
        <Localized id="ChatProviderSettings--provider-label">
          <span>Provider</span>
        </Localized>
        <select
          ref={providerSelectRef}
          className="chatProviderSettingsInput"
          value={preset}
          onChange={onPresetChange}
        >
          {CHAT_PROVIDER_PRESET_ORDER.map((value) => (
            <Localized key={value} id={PRESET_LABELS[value].l10nId}>
              <option value={value}>{PRESET_LABELS[value].fallback}</option>
            </Localized>
          ))}
        </select>
      </label>
      <PresetDescription preset={preset} />
      {error !== null && preset === selectedPreset ? (
        <ChatErrorMessage
          error={error}
          preset={selectedPreset}
          onRetry={null}
          onOpenSettings={null}
        />
      ) : null}
      {info.hasSignIn && apiKey === '' ? (
        <div className="chatProviderSettingsField">
          <Localized id="ChatProviderSettings--connect-openrouter-button">
            <button
              className="photon-button photon-button-primary chatProviderSettingsConnectButton"
              type="button"
              disabled={!canConnect}
              onClick={connect}
            >
              Connect OpenRouter
            </button>
          </Localized>
          <SignInStatusMessage signIn={signIn} />
        </div>
      ) : null}
      {info.canChangeBaseURL ? (
        <label className="chatProviderSettingsField">
          <Localized id="ChatProviderSettings--base-url-label">
            <span>Server URL</span>
          </Localized>
          <input
            className="chatProviderSettingsInput photon-input"
            type="url"
            placeholder={info.defaultBaseURL || 'https://example.com/v1'}
            value={baseURL}
            onChange={onBaseURLChange}
            onBlur={onBaseURLBlur}
          />
        </label>
      ) : null}
      <label className="chatProviderSettingsField">
        {info.requiresApiKey ? (
          <Localized id="ChatProviderSettings--api-key-label">
            <span>API key</span>
          </Localized>
        ) : (
          <Localized id="ChatProviderSettings--api-key-optional-label">
            <span>API key (optional)</span>
          </Localized>
        )}
        <input
          ref={apiKeyInputRef}
          className="chatProviderSettingsInput photon-input"
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={onApiKeyChange}
        />
      </label>
      {info.hasModelChoice ? (
        <div className="chatProviderSettingsField">
          <label className="chatProviderSettingsField">
            <Localized id="ChatProviderSettings--model-label">
              <span>Model</span>
            </Localized>
            {isPickingModel ? (
              <select
                ref={modelFieldRef}
                className="chatProviderSettingsInput"
                value={model}
                disabled={modelListModels === null}
                onChange={onModelSelectChange}
              >
                {model === '' ? (
                  <Localized id="ChatProviderSettings--model-select-placeholder">
                    <option value="" disabled>
                      Choose a model
                    </option>
                  </Localized>
                ) : null}
                {model !== '' && !modelListModels?.includes(model) ? (
                  <option value={model}>{model}</option>
                ) : null}
                {modelListModels?.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
                <Localized id="ChatProviderSettings--model-select-other">
                  <option value={OTHER_MODEL_VALUE}>Other…</option>
                </Localized>
              </select>
            ) : (
              <Localized
                id="ChatProviderSettings--model-input"
                attrs={{ placeholder: true }}
              >
                <input
                  ref={modelFieldRef}
                  className="chatProviderSettingsInput photon-input"
                  type="text"
                  autoComplete="off"
                  placeholder="Model name"
                  value={model}
                  onChange={onModelChange}
                />
              </Localized>
            )}
          </label>
          {modelList.status === 'loading' ? (
            <Localized id="ChatProviderSettings--models-loading">
              <span className="chatProviderSettingsHint">
                Loading the model list…
              </span>
            </Localized>
          ) : null}
          {modelList.status === 'error' ? (
            <Localized
              id="ChatProviderSettings--models-error"
              vars={{ message: modelList.message }}
            >
              <span className="chatProviderSettingsHint">
                Could not load the model list ({modelList.message}). Type the
                model name instead.
              </span>
            </Localized>
          ) : null}
        </div>
      ) : null}
      <PresetPrivacy preset={preset} />
      <div className="chatProviderSettingsButtons">
        <Localized id="ChatProviderSettings--save-button">
          <button
            className="photon-button photon-button-primary"
            type="submit"
            disabled={!canSave}
          >
            Save
          </button>
        </Localized>
        {onCancel !== null ? (
          <Localized id="ChatProviderSettings--cancel-button">
            <button className="photon-button" type="button" onClick={onCancel}>
              Cancel
            </button>
          </Localized>
        ) : null}
        {stored.apiKey ? (
          <Localized id="ChatProviderSettings--forget-key-button">
            <button
              className="photon-button"
              type="button"
              onClick={onForgetApiKeyClick}
            >
              Forget key
            </button>
          </Localized>
        ) : null}
      </div>
    </form>
  );
}
