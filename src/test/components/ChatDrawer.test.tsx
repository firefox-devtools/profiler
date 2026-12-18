/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Provider } from 'react-redux';
import copy from 'copy-to-clipboard';

import { ProfileViewer } from 'firefox-profiler/components/app/ProfileViewer';
import {
  getSelectedTab,
  getSelectedThreadIndexes,
} from 'firefox-profiler/selectors/url-state';
import { selectedThreadSelectors } from 'firefox-profiler/selectors/per-thread';
import { ensureExists } from 'firefox-profiler/utils/types';
import {
  render,
  screen,
  act,
  within,
} from 'firefox-profiler/test/fixtures/testing-library';
import { blankStore } from 'firefox-profiler/test/fixtures/stores';
import {
  changeSelectedTab,
  updateUrlState,
} from 'firefox-profiler/actions/app';
import {
  changeSelectedThreads,
  commitRange,
  updatePreviewSelection,
} from 'firefox-profiler/actions/profile-view';
import { viewProfile } from 'firefox-profiler/actions/receive-profile';
import { setChatFeatureEnabled } from 'firefox-profiler/actions/chat';
import { stateFromLocation } from 'firefox-profiler/app-logic/url-handling';
import {
  addRawMarkersToThread,
  getProfileFromTextSamples,
  type TestDefinedRawMarker,
} from 'firefox-profiler/test/fixtures/profiles/processed-profile';
import { INTERVAL } from 'firefox-profiler/app-logic/constants';
import { fireFullClick } from 'firefox-profiler/test/fixtures/utils';
import { autoMockDomRect } from 'firefox-profiler/test/fixtures/mocks/domrect';
import { computeCodeChallenge } from 'firefox-profiler/app-logic/profile-chat/providers/openrouter-auth';
import * as chatSelectors from 'firefox-profiler/selectors/chat';
import { getIsChatOpen } from 'firefox-profiler/selectors/chat';
import {
  makeSseResponse,
  mockMessagesApi,
} from 'firefox-profiler/test/fixtures/anthropic-api';
import { fireEvent, waitFor } from '@testing-library/react';
// ProfileViewer loads the drawer lazily. Loading it here keeps that cost out
// of the first test that opens it, which could time out on slow CI machines.
import 'firefox-profiler/components/chat/ChatDrawer';

// We're not interested in the timeline in this test.
jest.mock('../../components/timeline', () => ({
  Timeline: 'custom-timeline',
}));

// The model ids in the model select, once the list has loaded.
function getModelOptions() {
  return [...screen.getByLabelText('Model').querySelectorAll('option')]
    .map((option) => option.value)
    .filter((value) => value !== '' && value !== '__other__');
}

describe('ChatDrawer', function () {
  autoMockDomRect();

  const getDrawer = () =>
    within(ensureExists(document.querySelector<HTMLElement>('.chatDrawer')));

  afterEach(function () {
    window.localStorage.clear();
    jest.restoreAllMocks();
  });

  function setup({
    enabled = true,
    apiKey = null as string | null,
    workerMarkers = [] as TestDefinedRawMarker[],
  } = {}) {
    if (enabled) {
      window.localStorage.setItem('profiler.chat.enabled', 'true');
    }
    if (apiKey !== null) {
      window.localStorage.setItem(
        'profiler.chat.settings.anthropic',
        JSON.stringify({ apiKey })
      );
    }
    const { profile } = getProfileFromTextSamples(
      `
        A    A    A
        B    B    C
      `,
      `
        X    X
        Ygc  Ygc
      `
    );
    profile.threads[0].name = 'GeckoMain';
    profile.threads[1].name = 'DOM Worker';
    addRawMarkersToThread(profile.threads[1], profile.shared, workerMarkers);
    const store = blankStore();
    store.dispatch(
      updateUrlState(
        stateFromLocation({ pathname: '/from-browser', search: '', hash: '' })
      )
    );
    store.dispatch(viewProfile(profile));
    const renderResult = render(
      <Provider store={store}>
        <ProfileViewer />
      </Provider>
    );

    const openChat = () =>
      fireFullClick(
        screen.getByRole('button', { name: 'Ask about this profile' })
      );
    const getInput = () =>
      screen.getByRole('textbox', { name: 'Your question' });
    // The drawer is loaded lazily, so wait for it.
    const send = async (text: string) => {
      const input = await screen.findByRole('textbox', {
        name: 'Your question',
      });
      fireEvent.change(input, { target: { value: text } });
      fireEvent.keyDown(input, { key: 'Enter' });
    };
    const getStoredSettings = (preset: string) =>
      JSON.parse(
        window.localStorage.getItem(`profiler.chat.settings.${preset}`) ??
          'null'
      );
    return {
      ...renderResult,
      store,
      openChat,
      getInput,
      send,
      getStoredSettings,
    };
  }

  it('is hidden without the feature flag', function () {
    setup({ enabled: false });
    expect(
      screen.queryByRole('button', { name: 'Ask about this profile' })
    ).not.toBeInTheDocument();
    expect(document.querySelector('.chatDrawer')).toBeNull();
  });

  it('can be enabled and disabled without a reload', async function () {
    const { store, openChat } = setup({ enabled: false });
    act(() => {
      store.dispatch(setChatFeatureEnabled(true));
    });
    expect(window.localStorage.getItem('profiler.chat.enabled')).toBe('true');
    openChat();
    expect(await screen.findByText(/sent to Anthropic/)).toBeInTheDocument();

    act(() => {
      store.dispatch(setChatFeatureEnabled(false));
    });
    expect(window.localStorage.getItem('profiler.chat.enabled')).toBeNull();
    expect(document.querySelector('.chatDrawer')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Ask about this profile' })
    ).not.toBeInTheDocument();
  });

  it('asks for an Anthropic key, then shows the composer', async function () {
    window.fetchMock.get('https://api.anthropic.com/v1/models?limit=1000', {
      data: [{ id: 'claude-b' }, { id: 'claude-a' }],
    });
    const { openChat, getStoredSettings } = setup();
    openChat();
    expect(await screen.findByText(/sent to Anthropic/)).toBeInTheDocument();
    expect(screen.getByText(/in plain language/)).toBeInTheDocument();
    // The default model is used until another one is chosen.
    expect(screen.getByLabelText('Model')).toHaveValue('claude-opus-5-5');
    const saveButton = screen.getByRole('button', { name: 'Save' });
    expect(saveButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: ' sk-ant-test ' },
    });
    // The list keeps the order of the API, newest first, after the model in use.
    await waitFor(() =>
      expect(getModelOptions()).toEqual([
        'claude-opus-5-5',
        'claude-b',
        'claude-a',
      ])
    );
    const call = ensureExists(
      window.fetchMock.callHistory.lastCall(
        'https://api.anthropic.com/v1/models?limit=1000'
      )
    );
    expect(call.options.headers).toMatchObject({
      'x-api-key': 'sk-ant-test',
      'anthropic-dangerous-direct-browser-access': 'true',
    });
    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'claude-a' },
    });
    fireFullClick(saveButton);

    expect(getStoredSettings('anthropic')).toEqual({
      apiKey: 'sk-ant-test',
      model: 'claude-a',
    });
    expect(window.localStorage.getItem('profiler.chat.provider')).toBe(
      'anthropic'
    );
    expect(
      screen.getByPlaceholderText('Ask about this profile')
    ).toBeInTheDocument();

    // The settings show the stored key, which can be forgotten.
    fireFullClick(getDrawer().getByRole('button', { name: 'Settings' }));
    expect(screen.getByLabelText('API key')).toHaveValue('sk-ant-test');
    fireFullClick(screen.getByRole('button', { name: 'Forget key' }));
    expect(getStoredSettings('anthropic')).toEqual({ model: 'claude-a' });
    expect(screen.getByLabelText('API key')).toHaveValue('');
    // Nothing to go back to without a key.
    expect(
      screen.queryByRole('button', { name: 'Cancel' })
    ).not.toBeInTheDocument();
  });

  it('keeps the focus in the drawer when its content changes', async function () {
    const { openChat, store } = setup();
    openChat();
    expect(await screen.findByLabelText('Provider')).toHaveFocus();
    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'sk-ant-test' },
    });
    fireFullClick(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByPlaceholderText('Ask about this profile')).toHaveFocus();

    fireFullClick(getDrawer().getByRole('button', { name: 'Settings' }));
    expect(screen.getByLabelText('Provider')).toHaveFocus();
    fireFullClick(screen.getByRole('button', { name: 'Forget key' }));
    expect(screen.getByLabelText('API key')).toHaveFocus();

    fireEvent.keyDown(screen.getByLabelText('API key'), { key: 'Escape' });
    expect(getIsChatOpen(store.getState())).toBe(false);
  });

  it('can go back from the settings without changing them', async function () {
    const { openChat } = setup({ apiKey: 'sk-ant-test' });
    openChat();
    await screen.findByPlaceholderText('Ask about this profile');
    fireFullClick(getDrawer().getByRole('button', { name: 'Settings' }));
    expect(screen.queryByText(/in plain language/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Provider'), {
      target: { value: 'openai' },
    });
    fireFullClick(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.getByPlaceholderText('Ask about this profile')
    ).toBeInTheDocument();
    expect(window.localStorage.getItem('profiler.chat.provider')).toBeNull();
  });

  it('shows the model next to the message box, and opens the settings from it', async function () {
    const { openChat } = setup({ apiKey: 'sk-ant-test' });
    openChat();
    const modelButton = await screen.findByRole('button', {
      name: /^Model: \W?claude-opus-5-5\W?$/,
    });
    expect(modelButton).toHaveTextContent('claude-opus-5-5');
    expect(modelButton).toHaveAttribute(
      'title',
      'Change the provider or the model'
    );
    fireFullClick(modelButton);
    expect(screen.getByLabelText('Provider')).toHaveFocus();
  });

  it('configures OpenAI with a model from the model list', async function () {
    window.fetchMock.get('https://api.openai.com/v1/models', {
      object: 'list',
      data: [
        { id: 'gpt-b' },
        { id: 'text-embedding-3-small' },
        { id: 'gpt-a' },
        { id: 'gpt-4o-mini-tts' },
      ],
    });
    const { openChat, getStoredSettings } = setup();
    openChat();
    const providerSelect = await screen.findByLabelText('Provider');
    fireEvent.change(providerSelect, { target: { value: 'openai' } });
    expect(screen.getByText(/sent to OpenAI/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Server URL')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('API key'), {
      target: { value: 'sk-openai' },
    });
    expect(
      await screen.findByText('Loading the model list…')
    ).toBeInTheDocument();
    // Models that can't chat are left out.
    await waitFor(() => expect(getModelOptions()).toEqual(['gpt-a', 'gpt-b']));
    const call = ensureExists(
      window.fetchMock.callHistory.lastCall('https://api.openai.com/v1/models')
    );
    expect((call.options.headers as Record<string, string>).authorization).toBe(
      'Bearer sk-openai'
    );

    // A model is required.
    const saveButton = screen.getByRole('button', { name: 'Save' });
    expect(saveButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'gpt-a' },
    });
    fireFullClick(saveButton);
    expect(getStoredSettings('openai')).toEqual({
      apiKey: 'sk-openai',
      model: 'gpt-a',
    });
    expect(window.localStorage.getItem('profiler.chat.provider')).toBe(
      'openai'
    );
    expect(
      screen.getByPlaceholderText('Ask about this profile')
    ).toBeInTheDocument();
  });

  it('connects OpenRouter through the popup and lists tool models', async function () {
    window.fetchMock.get('https://openrouter.ai/api/v1/models', {
      data: [
        { id: 'vendor/chat-only', supported_parameters: ['max_tokens'] },
        { id: 'vendor/with-tools', supported_parameters: ['tools'] },
      ],
    });
    window.fetchMock.post('https://openrouter.ai/api/v1/auth/keys', {
      key: 'sk-or-v1-test',
    });
    const popup = { opener: window, closed: false };
    const openSpy = jest
      .spyOn(window, 'open')
      .mockReturnValue(popup as unknown as Window);
    const { openChat, getStoredSettings } = setup();
    openChat();
    fireEvent.change(await screen.findByLabelText('Provider'), {
      target: { value: 'openrouter' },
    });
    expect(
      screen.getByText(/sent to OpenRouter and to the provider/)
    ).toBeInTheDocument();

    const connectButton = screen.getByRole('button', {
      name: 'Connect OpenRouter',
    });
    // Enabled once the PKCE parameters are ready.
    await waitFor(() => expect(connectButton).toBeEnabled());
    fireFullClick(connectButton);
    expect(openSpy).toHaveBeenCalledTimes(1);
    // OpenRouter's pages can't navigate the profiler.
    expect(popup.opener).toBeNull();
    const authURL = new URL(openSpy.mock.calls[0][0] as string);
    expect(authURL.origin + authURL.pathname).toBe(
      'https://openrouter.ai/auth'
    );
    expect(authURL.searchParams.get('callback_url')).toBe(
      'http://localhost/oauth/openrouter-callback.html'
    );
    expect(
      screen.getByText(/Finish signing in to OpenRouter/)
    ).toBeInTheDocument();

    // What res/oauth/openrouter-callback.js does in the popup.
    const callback = new BroadcastChannel('profiler-openrouter-auth');
    callback.postMessage({
      code: 'code-1',
      state: authURL.searchParams.get('state'),
    });
    callback.close();

    await waitFor(() =>
      expect(screen.getByLabelText('API key')).toHaveValue('sk-or-v1-test')
    );
    // Stored right away, the key exists in the user's account now.
    expect(getStoredSettings('openrouter')).toEqual({
      apiKey: 'sk-or-v1-test',
    });
    // The Connect button is gone, so the focus moves on to the model, once
    // its list has loaded.
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveFocus());
    expect(
      screen.getByRole('button', { name: 'Forget key' })
    ).toBeInTheDocument();
    const exchange = window.fetchMock.callHistory.lastCall(
      'https://openrouter.ai/api/v1/auth/keys'
    );
    const exchangeBody = JSON.parse(exchange?.options.body as string);
    expect(exchangeBody.code).toBe('code-1');
    expect(await computeCodeChallenge(exchangeBody.code_verifier)).toBe(
      authURL.searchParams.get('code_challenge')
    );

    await waitFor(() =>
      expect(getModelOptions()).toEqual(['vendor/with-tools'])
    );
    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'vendor/with-tools' },
    });
    fireFullClick(screen.getByRole('button', { name: 'Save' }));
    expect(getStoredSettings('openrouter')).toEqual({
      apiKey: 'sk-or-v1-test',
      model: 'vendor/with-tools',
    });
    expect(window.localStorage.getItem('profiler.chat.provider')).toBe(
      'openrouter'
    );
    openSpy.mockRestore();
  });

  it('says when the OpenRouter sign-in is denied', async function () {
    window.fetchMock.get('https://openrouter.ai/api/v1/models', { data: [] });
    const openSpy = jest.spyOn(window, 'open').mockReturnValue({} as Window);
    const { openChat } = setup();
    openChat();
    fireEvent.change(await screen.findByLabelText('Provider'), {
      target: { value: 'openrouter' },
    });
    const connectButton = screen.getByRole('button', {
      name: 'Connect OpenRouter',
    });
    await waitFor(() => expect(connectButton).toBeEnabled());
    fireFullClick(connectButton);
    expect(
      screen.getByText(/Finish signing in to OpenRouter/)
    ).toBeInTheDocument();

    // OpenRouter redirects without a code or a state when access is denied.
    const callback = new BroadcastChannel('profiler-openrouter-auth');
    callback.postMessage({ code: null, state: null });
    callback.close();

    expect(
      await screen.findByText('The OpenRouter sign-in was cancelled.')
    ).toBeInTheDocument();
    openSpy.mockRestore();
  });

  it('says when the OpenRouter window is closed before the sign-in finished', async function () {
    window.fetchMock.get('https://openrouter.ai/api/v1/models', { data: [] });
    const popup = { opener: window, closed: false };
    const openSpy = jest
      .spyOn(window, 'open')
      .mockReturnValue(popup as unknown as Window);
    const { openChat } = setup();
    openChat();
    fireEvent.change(await screen.findByLabelText('Provider'), {
      target: { value: 'openrouter' },
    });
    const connectButton = screen.getByRole('button', {
      name: 'Connect OpenRouter',
    });
    await waitFor(() => expect(connectButton).toBeEnabled());

    jest.useFakeTimers();
    fireFullClick(connectButton);
    expect(screen.getByText(/Finish signing in/)).toBeInTheDocument();
    popup.closed = true;
    act(() => {
      jest.advanceTimersByTime(2000);
    });
    expect(
      screen.getByText(/window was closed before the sign-in finished/)
    ).toBeInTheDocument();
    jest.useRealTimers();
    openSpy.mockRestore();
  });

  it('says when the OpenRouter popup is blocked', async function () {
    window.fetchMock.get('https://openrouter.ai/api/v1/models', { data: [] });
    const openSpy = jest.spyOn(window, 'open').mockReturnValue(null);
    const { openChat } = setup();
    openChat();
    fireEvent.change(await screen.findByLabelText('Provider'), {
      target: { value: 'openrouter' },
    });
    const connectButton = screen.getByRole('button', {
      name: 'Connect OpenRouter',
    });
    await waitFor(() => expect(connectButton).toBeEnabled());
    fireFullClick(connectButton);
    expect(
      screen.getByText(/The OpenRouter window was blocked/)
    ).toBeInTheDocument();
    openSpy.mockRestore();
  });

  it('configures a local model, typing the name when the list fails', async function () {
    window.fetchMock.get('http://localhost:11434/v1/models', {
      throws: new TypeError('Failed to fetch'),
    });
    const { openChat, getStoredSettings } = setup();
    openChat();
    fireEvent.change(await screen.findByLabelText('Provider'), {
      target: { value: 'local' },
    });
    expect(screen.getByText(/stay on this computer/)).toBeInTheDocument();
    expect(screen.getByLabelText('Server URL')).toHaveValue(
      'http://localhost:11434/v1'
    );
    expect(screen.getByLabelText('API key (optional)')).toHaveValue('');

    expect(
      await screen.findByText(/Could not load the model list \(.*\)/)
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'qwen3:8b' },
    });
    fireFullClick(screen.getByRole('button', { name: 'Save' }));
    expect(getStoredSettings('local')).toEqual({
      baseURL: 'http://localhost:11434/v1',
      model: 'qwen3:8b',
    });
  });

  it('requires a URL for a custom server', async function () {
    const { openChat, getStoredSettings } = setup();
    openChat();
    fireEvent.change(await screen.findByLabelText('Provider'), {
      target: { value: 'custom' },
    });
    expect(
      screen.getByText(/sent to the server at this URL/)
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'gateway-model' },
    });
    const saveButton = screen.getByRole('button', { name: 'Save' });
    expect(saveButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'https://gateway.example.com/v1' },
    });
    fireEvent.change(screen.getByLabelText('API key (optional)'), {
      target: { value: 'gw-key' },
    });
    fireFullClick(saveButton);
    expect(getStoredSettings('custom')).toEqual({
      apiKey: 'gw-key',
      baseURL: 'https://gateway.example.com/v1',
      model: 'gateway-model',
    });
  });

  it('only fetches the model list from a URL that the user finished typing', async function () {
    window.fetchMock.get('https://gateway.example.com/v1/models', {
      object: 'list',
      data: [{ id: 'gateway-model' }],
    });
    const { openChat } = setup();
    openChat();
    fireEvent.change(await screen.findByLabelText('Provider'), {
      target: { value: 'custom' },
    });
    fireEvent.change(screen.getByLabelText('API key (optional)'), {
      target: { value: 'gw-key' },
    });

    const urlInput = screen.getByLabelText('Server URL');
    jest.useFakeTimers();
    fireEvent.change(urlInput, { target: { value: 'https://gateway.ex' } });
    act(() => jest.advanceTimersByTime(1000));
    fireEvent.change(urlInput, {
      target: { value: 'https://gateway.example.com/v1' },
    });
    act(() => jest.advanceTimersByTime(1000));
    expect(window.fetchMock.callHistory.called()).toBe(false);

    fireEvent.blur(urlInput);
    act(() => jest.advanceTimersByTime(1000));
    jest.useRealTimers();
    await waitFor(() => expect(getModelOptions()).toEqual(['gateway-model']));
    const call = ensureExists(
      window.fetchMock.callHistory.lastCall(
        'https://gateway.example.com/v1/models'
      )
    );
    expect((call.options.headers as Record<string, string>).authorization).toBe(
      'Bearer gw-key'
    );
  });

  it('runs a turn, showing the commands and the answer', async function () {
    const { store, openChat, send, getInput } = setup({
      apiKey: 'sk-ant-test',
    });
    mockMessagesApi([
      {
        content: [
          { type: 'text', text: 'Looking at the worker.' },
          { type: 'tool_use', id: 'toolu_1', args: 'thread select t-1' },
          { type: 'tool_use', id: 'toolu_2', args: 'thread select t-99' },
        ],
        stopReason: 'tool_use',
      },
      {
        content: [{ type: 'text', text: 'All samples are in **Ygc**.' }],
        stopReason: 'end_turn',
      },
    ]);
    openChat();
    await send('What is the worker doing?');

    const drawer = within(
      ensureExists(document.querySelector<HTMLElement>('.chatDrawer'))
    );
    const transcript = within(drawer.getByRole('log'));
    expect(await transcript.findByText('Ygc')).toBeInTheDocument();
    expect(transcript.getByText('Ygc').tagName).toBe('STRONG');
    expect(drawer.getByText('What is the worker doing?')).toBeInTheDocument();
    expect(drawer.getByText('Looking at the worker.')).toBeInTheDocument();
    expect(getInput()).toHaveValue('');
    expect(getInput()).toHaveAttribute(
      'placeholder',
      'Ask a follow-up question'
    );
    expect(getSelectedThreadIndexes(store.getState())).toEqual(new Set([1]));

    // Consecutive commands are collapsed to one line, which says that the
    // thread select changed the view.
    const groupSummary = drawer.getByText(
      /^Ran \W?2\W? profiler commands and changed the view$/
    );
    const group = ensureExists(groupSummary.closest('details'));
    expect(group.open).toBe(false);
    fireFullClick(groupSummary);
    expect(group.open).toBe(true);

    const chip = ensureExists(
      drawer.getByText('pq thread select t-1').closest('details')
    );
    expect(group).toContainElement(chip);
    expect(chip).not.toHaveClass('chatToolCallError');
    expect(chip.open).toBe(false);
    fireFullClick(drawer.getByText('pq thread select t-1'));
    expect(chip.open).toBe(true);
    expect(chip.querySelector('pre')).toHaveTextContent('DOM Worker');
    expect(chip).toHaveTextContent('Changed the view: pq thread select t-1');

    const failedChip = drawer
      .getByText('pq thread select t-99')
      .closest('details');
    expect(failedChip).toHaveClass('chatToolCallError');
    // Not only shown with colors.
    expect(failedChip).toHaveTextContent('Failed: pq thread select t-99');
    expect(failedChip).not.toHaveTextContent('Changed the view');
    // A long command is cut off, so the full one is in the tooltip.
    expect(chip.querySelector('summary')).toHaveAttribute(
      'title',
      'pq thread select t-1'
    );

    expect(document.querySelector('.chatDrawer')).toMatchSnapshot();

    // The model's thread select changed the view, which can be restored.
    fireFullClick(screen.getByRole('button', { name: 'Restore my view' }));
    expect(getSelectedThreadIndexes(store.getState())).toEqual(new Set([0]));
    expect(
      screen.queryByRole('button', { name: 'Restore my view' })
    ).not.toBeInTheDocument();
  });

  it('says when commands are running, and shows a single command as is', function () {
    const { store, openChat } = setup({ apiKey: 'sk-ant-test' });
    openChat();
    const conversationId = store.getState().chat.conversationId;
    const toolUse = (id: string, args: string) => ({
      type: 'tool_use' as const,
      id,
      name: 'run_profiler_cli',
      input: { args },
    });
    act(() => {
      store.dispatch({
        type: 'CHAT_MESSAGE_SENT',
        conversationId,
        viewBeforeTurn: store.getState().urlState,
      });
      store.dispatch({
        type: 'CHAT_MESSAGES_APPENDED',
        conversationId,
        isRunningTools: true,
        messages: {
          format: 'anthropic',
          messages: [
            {
              role: 'assistant',
              content: [
                toolUse('toolu_1', 'profile info'),
                toolUse('toolu_2', 'thread list'),
              ],
            },
          ],
        },
      });
    });
    const drawer = getDrawer();
    expect(drawer.getByText('Running profiler commands…')).toBeInTheDocument();

    act(() => {
      store.dispatch({
        type: 'CHAT_MESSAGES_APPENDED',
        conversationId,
        isRunningTools: true,
        messages: {
          format: 'anthropic',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'tool_result', tool_use_id: 'toolu_1', content: 'a' },
                { type: 'tool_result', tool_use_id: 'toolu_2', content: 'b' },
              ],
            },
            {
              role: 'assistant',
              content: [
                { type: 'text', text: 'Now the markers.' },
                toolUse('toolu_3', 'thread markers'),
              ],
            },
          ],
        },
      });
    });
    expect(
      drawer.getByText(/^Ran \W?2\W? profiler commands$/)
    ).toBeInTheDocument();
    const loneChip = ensureExists(
      drawer.getByText('pq thread markers').closest('details')
    );
    expect(loneChip.parentElement).toHaveClass('chatTranscript');
  });

  it('shows what each question tells the model about the view', async function () {
    const { store, openChat } = setup({ apiKey: 'sk-ant-test' });
    openChat();
    const list = await screen.findByRole('list', {
      name: 'Sent with your question',
    });
    // Without Fluent's bidi isolation marks.
    const getItems = () =>
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent.replace(/[\u2068\u2069]/g, ''));
    // The call tree selects its heaviest call node by itself.
    expect(getItems()).toEqual(['Thread Parent Process', 'Function B']);

    act(() => {
      store.dispatch(commitRange(1, 3));
      store.dispatch(
        updatePreviewSelection({
          isModifying: false,
          selectionStart: 1.5,
          selectionEnd: 2.25,
        })
      );
    });
    expect(getItems()).toEqual([
      'Thread Parent Process',
      'Zoomed in 1ms–3ms',
      'Selection 1.5ms–2.3ms',
      'Function B',
    ]);

    // The call node selection isn't shown in the marker table.
    act(() => {
      store.dispatch(changeSelectedTab('marker-table'));
    });
    expect(getItems()).toEqual([
      'Thread Parent Process',
      'Zoomed in 1ms–3ms',
      'Selection 1.5ms–2.3ms',
    ]);
  });

  it('offers starter questions in the empty chat, and sends the one clicked', async function () {
    const { store, openChat } = setup({ apiKey: 'sk-ant-test' });
    mockMessagesApi([
      {
        content: [{ type: 'text', text: 'Nothing stands out.' }],
        stopReason: 'end_turn',
      },
    ]);
    openChat();
    const drawer = getDrawer();
    // The call tree selects its heaviest call node by itself.
    expect(
      await drawer.findByRole('button', {
        name: /^What does \W?B\W? do, and what calls it\?$/,
      })
    ).toBeInTheDocument();
    expect(
      drawer.queryByRole('button', { name: 'Why is the selected range slow?' })
    ).not.toBeInTheDocument();

    act(() => {
      store.dispatch(
        updatePreviewSelection({
          isModifying: false,
          selectionStart: 0,
          selectionEnd: 1,
        })
      );
    });
    expect(
      drawer.getByRole('button', { name: 'Why is the selected range slow?' })
    ).toBeInTheDocument();

    // The call node selection isn't shown in the marker table.
    act(() => {
      store.dispatch(changeSelectedTab('marker-table'));
    });
    expect(
      drawer.queryByRole('button', { name: /^What does/ })
    ).not.toBeInTheDocument();
    expect(
      drawer.getByRole('button', { name: 'Which markers take the longest?' })
    ).toBeInTheDocument();

    const question = 'What are the main performance problems in this profile?';
    fireFullClick(drawer.getByRole('button', { name: question }));
    expect(await drawer.findByText('Nothing stands out.')).toBeInTheDocument();
    expect(
      drawer.queryByRole('button', { name: question })
    ).not.toBeInTheDocument();
    expect(drawer.getByText(question)).toBeInTheDocument();
  });

  it('names the message box for screen readers', async function () {
    const { openChat } = setup({ apiKey: 'sk-ant-test' });
    openChat();
    expect(
      await screen.findByRole('textbox', { name: 'Your question' })
    ).toHaveAttribute('placeholder', 'Ask about this profile');
  });

  it('moves the focus to the message box when Send turns into Stop', async function () {
    const { openChat, getInput } = setup({ apiKey: 'sk-ant-test' });
    mockMessagesApi([() => new Promise(() => {})]);
    openChat();
    fireEvent.change(
      await screen.findByPlaceholderText('Ask about this profile'),
      { target: { value: 'Hi' } }
    );
    const sendButton = screen.getByRole('button', { name: 'Send' });
    sendButton.focus();
    fireFullClick(sendButton);

    const stopButton = screen.getByRole('button', { name: 'Stop' });
    expect(stopButton).not.toBe(sendButton);
    expect(getInput()).toHaveFocus();
    fireFullClick(stopButton);
    expect(getInput()).toHaveFocus();
  });

  it("doesn't send with the Enter that ends an IME composition", async function () {
    const { openChat, getInput } = setup({ apiKey: 'sk-ant-test' });
    openChat();
    const input = await screen.findByPlaceholderText('Ask about this profile');
    fireEvent.change(input, { target: { value: 'にほんご' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    // Safari ends the composition with this.
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });

    expect(window.fetchMock.callHistory.called()).toBe(false);
    expect(getInput()).toHaveValue('にほんご');
  });

  it('keeps the typed message when the settings changed in another tab', async function () {
    const { openChat, send, getInput } = setup({ apiKey: 'sk-ant-test' });
    openChat();
    window.localStorage.setItem('profiler.chat.provider', 'openai');
    window.localStorage.setItem(
      'profiler.chat.settings.openai',
      JSON.stringify({ apiKey: 'sk-test', model: 'gpt-test' })
    );
    await send('What is the worker doing?');

    // The message isn't sent to a provider the user didn't see.
    expect(window.fetchMock.callHistory.called()).toBe(false);
    expect(getInput()).toHaveValue('What is the worker doing?');
  });

  it('offers to open the settings for a rejected key outside of them', async function () {
    const { openChat, send } = setup({ apiKey: 'sk-ant-test' });
    window.fetchMock.post('https://api.anthropic.com/v1/messages', {
      status: 401,
      body: {
        type: 'error',
        error: { type: 'authentication_error', message: 'invalid x-api-key' },
      },
    });
    openChat();
    await send('Hi');

    expect(await screen.findByText(/rejected the API key/)).toBeInTheDocument();
    // Sending the same key again wouldn't help.
    expect(
      screen.queryByRole('button', { name: 'Retry' })
    ).not.toBeInTheDocument();
    fireFullClick(screen.getByRole('button', { name: 'Open settings' }));
    expect(screen.getByLabelText('Provider')).toHaveFocus();
    expect(screen.getByText(/rejected the API key/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Open settings' })
    ).not.toBeInTheDocument();
  });

  it('retries a turn that failed', async function () {
    const { openChat, send } = setup({ apiKey: 'sk-ant-test' });
    mockMessagesApi([
      () =>
        new Response(
          JSON.stringify({
            type: 'error',
            error: { type: 'api_error', message: 'Internal error' },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        ),
      { content: [{ type: 'text', text: 'Hello' }], stopReason: 'end_turn' },
    ]);
    openChat();
    await send('Hi');

    fireFullClick(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Hello')).toBeInTheDocument();
    expect(screen.queryByText(/Something went wrong/)).not.toBeInTheDocument();
    expect(screen.getAllByText('Hi')).toHaveLength(1);
  });

  it('lets an answer that was cut off continue', async function () {
    const { openChat, send } = setup({ apiKey: 'sk-ant-test' });
    const requests = mockMessagesApi([
      {
        content: [{ type: 'text', text: 'The first part' }],
        stopReason: 'max_tokens',
      },
      {
        content: [{ type: 'text', text: 'The second part' }],
        stopReason: 'end_turn',
      },
    ]);
    openChat();
    await send('Hi');

    expect(await screen.findByText(/was cut off/)).toBeInTheDocument();
    fireFullClick(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('The second part')).toBeInTheDocument();
    expect(requests[1].messages.at(-1).content[0].text).toBe('Continue');
    expect(screen.queryByText(/was cut off/)).not.toBeInTheDocument();
  });

  it('offers a new chat when the conversation is too long', async function () {
    const { store, openChat, send } = setup({ apiKey: 'sk-ant-test' });
    mockMessagesApi([
      { content: [{ type: 'text', text: 'Hello' }], stopReason: 'end_turn' },
    ]);
    openChat();
    await send('Hi');
    await screen.findByText('Hello');
    act(() => {
      store.dispatch({
        type: 'CHAT_TURN_FINISHED',
        conversationId: store.getState().chat.conversationId,
        outcome: { type: 'context-full' },
        viewAfterTurn: store.getState().urlState,
      });
    });

    fireFullClick(
      within(screen.getByRole('log')).getByRole('button', { name: 'New chat' })
    );
    expect(screen.queryByText('Hello')).not.toBeInTheDocument();
    expect(
      screen.getByText(/Ask a question about this profile/)
    ).toBeInTheDocument();
  });

  it('copies the text of an answer', async function () {
    const { openChat, send } = setup({ apiKey: 'sk-ant-test' });
    mockMessagesApi([
      {
        content: [
          { type: 'text', text: 'Looking at the worker.' },
          { type: 'tool_use', id: 'toolu_1', args: 'thread select t-1' },
        ],
        stopReason: 'tool_use',
      },
      {
        content: [{ type: 'text', text: 'All samples are in **Ygc**.' }],
        stopReason: 'end_turn',
      },
    ]);
    openChat();
    await send('What is the worker doing?');
    await within(await screen.findByRole('log')).findByText('Ygc');

    // A single button for the turn, after its last text.
    const copyButton = screen.getByRole('button', { name: 'Copy' });
    fireFullClick(copyButton);
    expect(copy).toHaveBeenLastCalledWith(
      'Looking at the worker.\n\nAll samples are in **Ygc**.'
    );
    expect(copyButton).toHaveTextContent('Copied');
  });

  it('renders tables in the answer', async function () {
    const { openChat, send } = setup({ apiKey: 'sk-ant-test' });
    mockMessagesApi([
      {
        content: [
          {
            type: 'text',
            text: '| Function | Samples |\n| --- | --- |\n| A | 3 |',
          },
        ],
        stopReason: 'end_turn',
      },
    ]);
    openChat();
    await send('Which function is hot?');

    const table = await screen.findByRole('table');
    expect(
      within(table).getByRole('columnheader', { name: 'Samples' })
    ).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '3' })).toBeInTheDocument();
  });

  it('shows the threads, functions and markers that an answer mentions by handle', async function () {
    const { store, openChat, send } = setup({
      apiKey: 'sk-ant-test',
      workerMarkers: [
        { name: 'DOMEvent', startTime: 0, endTime: 1, phase: INTERVAL },
      ],
    });
    mockMessagesApi([
      {
        content: [
          {
            type: 'text',
            text: 'The worker (t-1) runs `f-0` a lot, during DOMEvent (m-1-0). See [t-0](https://example.com), not t-99, f-99999 or m-1-9.\n\n```\nt-0\n```',
          },
        ],
        stopReason: 'end_turn',
      },
    ]);
    openChat();
    await send('What is the worker doing?');

    const transcript = within(await screen.findByRole('log'));
    const getButton = (text: string) =>
      ensureExists(transcript.getByText(text).closest('button'));
    await transcript.findByText('t-1');
    const threadButton = getButton('t-1');
    expect(threadButton).toHaveAttribute('title', 'Select this thread');
    fireFullClick(threadButton);
    expect(getSelectedThreadIndexes(store.getState())).toEqual(new Set([1]));

    fireFullClick(getButton('f-0'));
    expect(getSelectedTab(store.getState())).toBe('function-list');
    expect(
      selectedThreadSelectors.getSelectedFunctionIndex(store.getState())
    ).toBe(0);

    act(() => {
      store.dispatch(changeSelectedThreads(new Set([0])));
    });
    const markerButton = getButton('m-1-0');
    expect(markerButton).toHaveAttribute('title', 'Select this marker');
    fireFullClick(markerButton);
    expect(getSelectedThreadIndexes(store.getState())).toEqual(new Set([1]));
    expect(getSelectedTab(store.getState())).toBe('marker-chart');
    expect(
      selectedThreadSelectors.getSelectedMarkerIndex(store.getState())
    ).toBe(0);

    // Handles that don't exist in the profile, and the ones in links and code
    // blocks, stay as they are.
    expect(
      Array.from(
        document.querySelectorAll('.chatHandle'),
        (button) => button.textContent
      )
    ).toEqual(['t-1', 'f-0', 'm-1-0']);
    expect(
      transcript.getByText(/not t-99, f-99999 or m-1-9/)
    ).toBeInTheDocument();
  });

  it('keeps the footnotes heading for screen readers', async function () {
    const { openChat, send } = setup({ apiKey: 'sk-ant-test' });
    mockMessagesApi([
      {
        content: [{ type: 'text', text: 'GC is slow[^1].\n\n[^1]: Mostly.' }],
        stopReason: 'end_turn',
      },
    ]);
    openChat();
    await send('Why?');

    const heading = await screen.findByRole('heading', { name: 'Footnotes' });
    expect(heading).toHaveClass('sr-only');
    expect(screen.getByText('Mostly.')).toBeInTheDocument();
  });

  it("doesn't load images from the answer", async function () {
    const { openChat, send } = setup({ apiKey: 'sk-ant-test' });
    mockMessagesApi([
      {
        content: [
          {
            type: 'text',
            text: 'See ![chart](https://example.com/leak?data=secret) here.',
          },
        ],
        stopReason: 'end_turn',
      },
    ]);
    openChat();
    await send('Show me a chart');

    const drawer = ensureExists(
      document.querySelector<HTMLElement>('.chatDrawer')
    );
    expect(await within(drawer).findByText(/here\./)).toBeInTheDocument();
    expect(drawer.querySelector('img')).toBeNull();
  });

  it('shows where the links of the answer go', async function () {
    const { openChat, send } = setup({ apiKey: 'sk-ant-test' });
    mockMessagesApi([
      {
        content: [
          {
            type: 'text',
            text: [
              'See [the docs](https://example.com/docs?d=secret),',
              'https://example.org/page,',
              '[a script](javascript:alert(1)) and',
              '[no scheme](//example.net/x).',
            ].join(' '),
          },
        ],
        stopReason: 'end_turn',
      },
    ]);
    openChat();
    await send('Where can I read more?');

    const drawer = within(
      ensureExists(document.querySelector<HTMLElement>('.chatDrawer'))
    );
    const docsLink = (await drawer.findByText('the docs')).closest('a');
    expect(docsLink).toHaveAttribute(
      'href',
      'https://example.com/docs?d=secret'
    );
    expect(drawer.getByText('(example.com)')).toBeInTheDocument();
    expect(
      drawer.getByText('https://example.org/page').closest('a')
    ).toHaveAttribute('href', 'https://example.org/page');
    expect(drawer.queryByText('(example.org)')).not.toBeInTheDocument();
    expect(drawer.getAllByRole('link')).toHaveLength(2);
    expect(drawer.getByText(/a script/)).toBeInTheDocument();
  });

  it('shows an error that can be closed when the drawer fails', async function () {
    const { openChat, store } = setup({ apiKey: 'sk-ant-test' });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(chatSelectors, 'getChatTranscript').mockImplementation(() => {
      throw new Error('Broken transcript');
    });
    openChat();

    const errorBox = ensureExists(
      (
        await screen.findByText(/some unknown error happened in the chat/)
      ).closest<HTMLElement>('.appErrorBoundary')
    );
    expect(errorBox).toHaveClass('profileViewerChatErrorBoundary');
    expect(document.querySelector('.profileViewer')).toBeInTheDocument();
    fireFullClick(within(errorBox).getByRole('button', { name: 'Close' }));
    expect(getIsChatOpen(store.getState())).toBe(false);
    expect(document.querySelector('.appErrorBoundary')).toBeNull();
  });

  it('keeps working when closed, and says so on the menu button', async function () {
    const { openChat, send } = setup({ apiKey: 'sk-ant-test' });
    let respond: (() => void) | null = null;
    mockMessagesApi([
      () =>
        new Promise<Response>((resolve) => {
          respond = () =>
            resolve(
              makeSseResponse({
                content: [{ type: 'text', text: 'All done.' }],
                stopReason: 'end_turn',
              })
            );
        }),
    ]);
    openChat();
    await send('Hello');
    await screen.findByRole('button', { name: 'Stop' });

    fireFullClick(screen.getByRole('button', { name: 'Close' }));
    const menuButton = screen.getByTitle(
      'The chat is still working on an answer.'
    );
    expect(menuButton).toHaveTextContent('Ask about this profile');

    await act(async () => {
      respond?.();
    });
    await waitFor(() =>
      expect(menuButton).toHaveAttribute('title', 'Ask about this profile')
    );
    openChat();
    expect(await screen.findByText('All done.')).toBeInTheDocument();
  });

  it('keeps the draft when closed', async function () {
    const { openChat } = setup({ apiKey: 'sk-ant-test' });
    openChat();
    fireEvent.change(
      await screen.findByPlaceholderText('Ask about this profile'),
      { target: { value: 'Why is the GC' } }
    );
    fireFullClick(screen.getByRole('button', { name: 'Close' }));
    expect(
      screen.queryByPlaceholderText('Ask about this profile')
    ).not.toBeInTheDocument();

    openChat();
    expect(
      await screen.findByPlaceholderText('Ask about this profile')
    ).toHaveValue('Why is the GC');
  });

  it('moves the focus in on open, and back to the menu button on close', async function () {
    const { openChat } = setup({ apiKey: 'sk-ant-test' });
    openChat();
    const input = await screen.findByPlaceholderText('Ask about this profile');
    expect(input).toHaveFocus();
    expect(
      screen.getByRole('complementary', { name: 'Ask about this profile' })
    ).toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Ask about this profile' })
    ).toHaveFocus();
  });

  it('can be stopped', async function () {
    const { openChat, send } = setup({ apiKey: 'sk-ant-test' });
    let respond: (() => void) | null = null;
    mockMessagesApi([
      () =>
        new Promise<Response>((_resolve, reject) => {
          respond = () => reject(new DOMException('Aborted', 'AbortError'));
        }),
    ]);
    openChat();
    await send('Hello');

    const stopButton = await screen.findByRole('button', { name: 'Stop' });
    fireFullClick(stopButton);
    await act(async () => {
      respond?.();
    });
    expect(await screen.findByText('Stopped.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
  });
});
