/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  cancelChatTurn,
  closeChat,
  forgetChatApiKey,
  openChat,
  resetChat,
  restoreChatView,
  retryChatTurn,
  saveChatProviderSettings,
  sendChatMessage,
  updateChatDraft,
} from 'firefox-profiler/actions/chat';
import * as pqBrowserExecutor from 'firefox-profiler/app-logic/profile-chat/pq-browser-executor';
import {
  getChatCanRestoreView,
  getChatConversation,
  getChatDraft,
  getChatError,
  getChatHasCredentials,
  getChatNotice,
  getChatProviderPreset,
  getChatStatus,
  getChatSuggestions,
  getChatTranscript,
  getChatViewContext,
  getIsChatOpen,
} from 'firefox-profiler/selectors/chat';
import {
  getSelectedThreadIndexes,
  getUrlState,
} from 'firefox-profiler/selectors/url-state';
import { getProfile } from 'firefox-profiler/selectors/profile';
import {
  changeInvertCallstack,
  changeSelectedCallNode,
  changeSelectedMarker,
  changeSelectedNetworkMarker,
  updatePreviewSelection,
} from 'firefox-profiler/actions/profile-view';
import {
  changeSelectedTab,
  updateUrlState,
} from 'firefox-profiler/actions/app';
import {
  getNetworkTrackProfile,
  getProfileFromTextSamples,
} from '../fixtures/profiles/processed-profile';
import { selectedThreadSelectors } from 'firefox-profiler/selectors/per-thread';
import { storeWithProfile } from '../fixtures/stores';
import {
  MESSAGES_API_URL,
  makeSseResponse,
  mockMessagesApi,
} from '../fixtures/anthropic-api';
import { viewProfile } from 'firefox-profiler/actions/receive-profile';
import { mockResponsesApi } from '../fixtures/openai-responses-api';
import {
  mockChatCompletionsApi,
  TEST_OPENAI_BASE_URL,
} from '../fixtures/openai-api';

describe('profile chat', function () {
  function setup() {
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
    const store = storeWithProfile(profile);
    store.dispatch(
      saveChatProviderSettings('anthropic', { apiKey: 'sk-test' })
    );
    return store;
  }

  afterEach(function () {
    window.localStorage.clear();
    jest.restoreAllMocks();
  });

  it('opens, closes and stores the settings', function () {
    const store = setup();
    expect(getIsChatOpen(store.getState())).toBe(false);
    store.dispatch(openChat());
    expect(getIsChatOpen(store.getState())).toBe(true);
    store.dispatch(closeChat());
    expect(getIsChatOpen(store.getState())).toBe(false);

    expect(getChatHasCredentials(store.getState())).toBe(true);
    expect(window.localStorage.getItem('profiler.chat.provider')).toBe(
      'anthropic'
    );
    expect(
      JSON.parse(
        window.localStorage.getItem('profiler.chat.settings.anthropic') ?? ''
      )
    ).toEqual({ apiKey: 'sk-test' });
    store.dispatch(forgetChatApiKey('anthropic'));
    expect(getChatHasCredentials(store.getState())).toBe(false);
    expect(
      JSON.parse(
        window.localStorage.getItem('profiler.chat.settings.anthropic') ?? ''
      )
    ).toEqual({});
  });

  it('runs a full turn against the live store', async function () {
    const store = setup();
    const requests = mockMessagesApi([
      {
        content: [
          { type: 'tool_use', id: 'toolu_1', args: 'thread select t-1' },
          { type: 'tool_use', id: 'toolu_2', args: 'thread functions' },
        ],
        stopReason: 'tool_use',
      },
      {
        content: [{ type: 'text', text: 'Ygc takes all the time.' }],
        stopReason: 'end_turn',
      },
    ]);

    await store.dispatch(sendChatMessage('What is the worker doing?'));

    expect(getChatStatus(store.getState())).toBe('idle');
    expect(getChatError(store.getState())).toBeNull();
    // The model's thread select changed the UI.
    expect(getSelectedThreadIndexes(store.getState())).toEqual(new Set([1]));

    const transcript = getChatTranscript(store.getState());
    expect(transcript).toEqual([
      { type: 'user', text: 'What is the worker doing?' },
      {
        type: 'tool-call',
        id: 'toolu_1',
        command: 'thread select t-1',
        result: { text: expect.stringContaining('t-1'), isError: false },
      },
      {
        type: 'tool-call',
        id: 'toolu_2',
        command: 'thread functions',
        result: { text: expect.stringContaining('Ygc'), isError: false },
      },
      { type: 'assistant', text: 'Ygc takes all the time.' },
    ]);

    // The user message carries the view context, which isn't rendered.
    const userText = requests[0].messages[0].content[1].text;
    expect(userText).toContain('<current_view>');
    expect(userText).toContain('Selected tab: calltree');
    expect(userText).toContain('GeckoMain');
    expect(requests[1].messages).toEqual(
      JSON.parse(
        JSON.stringify(
          getChatConversation(store.getState()).messages.slice(0, 3)
        )
      )
    );
  });

  it('tells the model about the selected range and call node', async function () {
    const store = setup();
    const { funcTable, stringArray } = getProfile(store.getState()).shared;
    const funcIndexByName = (name: string) =>
      funcTable.name.findIndex((nameIndex) => stringArray[nameIndex] === name);
    store.dispatch(
      updatePreviewSelection({
        isModifying: false,
        selectionStart: 0.5,
        selectionEnd: 1.25,
      })
    );
    store.dispatch(
      changeSelectedCallNode(0, [funcIndexByName('A'), funcIndexByName('B')])
    );
    const requests = mockMessagesApi([
      { content: [{ type: 'text', text: 'Hello' }], stopReason: 'end_turn' },
      { content: [{ type: 'text', text: 'Hello' }], stopReason: 'end_turn' },
    ]);

    await store.dispatch(sendChatMessage('Why is this slow?'));
    const userText = requests[0].messages[0].content[1].text;
    expect(userText).toContain('zoom push 0.5ms,1.25ms');
    expect(userText).toContain(
      `Selected call node: f-${funcIndexByName('B')} B`
    );

    // The call node selection isn't shown in the marker chart.
    store.dispatch(changeSelectedTab('marker-chart'));
    await store.dispatch(sendChatMessage('And here?'));
    expect(requests[1].messages[2].content[1].text).not.toContain(
      'Selected call node'
    );
  });

  it('tells the model about the selected marker and network request', async function () {
    const store = storeWithProfile(getNetworkTrackProfile());
    store.dispatch(
      saveChatProviderSettings('anthropic', { apiKey: 'sk-test' })
    );
    const markers = selectedThreadSelectors.getFullMarkerList(store.getState());
    const markerIndex = markers.findIndex(
      (marker) => marker.data?.type === 'Network'
    );
    const { name } = markers[markerIndex];
    const requests = mockMessagesApi([
      { content: [{ type: 'text', text: 'Hello' }], stopReason: 'end_turn' },
      { content: [{ type: 'text', text: 'Hello' }], stopReason: 'end_turn' },
    ]);

    store.dispatch(changeSelectedTab('network-chart'));
    store.dispatch(changeSelectedNetworkMarker(0, markerIndex));
    store.dispatch(changeSelectedMarker(0, markerIndex));
    await store.dispatch(sendChatMessage('Why is this slow?'));
    const userText = requests[0].messages[0].content[1].text;
    expect(userText).toContain(
      `Selected network request: m-0-${markerIndex} ${name}`
    );
    // From profiler-cli's status.
    expect(userText).toContain(`Selected marker: m-0-${markerIndex}`);

    // The network chart's selection isn't shown in the marker chart.
    store.dispatch(changeSelectedTab('marker-chart'));
    await store.dispatch(sendChatMessage('And here?'));
    expect(requests[1].messages[2].content[1].text).not.toContain(
      'Selected network request'
    );
  });

  it('suggests questions about the selected marker and network request', function () {
    const store = storeWithProfile(getNetworkTrackProfile());
    const markers = selectedThreadSelectors.getFullMarkerList(store.getState());
    const markerIndex = markers.findIndex(
      (marker) => marker.data?.type === 'Network'
    );
    const getSuggestionTypes = () =>
      getChatSuggestions(store.getState()).map((suggestion) => suggestion.type);

    store.dispatch(changeSelectedTab('network-chart'));
    store.dispatch(changeSelectedNetworkMarker(0, markerIndex));
    expect(getSuggestionTypes()[0]).toBe('selected-network-request');

    store.dispatch(changeSelectedTab('marker-chart'));
    store.dispatch(changeSelectedMarker(0, markerIndex));
    expect(getChatSuggestions(store.getState())[0]).toEqual({
      type: 'selected-marker',
      markerName: markers[markerIndex].name,
    });
    expect(getSuggestionTypes()).not.toContain('selected-network-request');
  });

  it('lists the selected marker and network request among the view context', function () {
    const store = storeWithProfile(getNetworkTrackProfile());
    const markers = selectedThreadSelectors.getFullMarkerList(store.getState());
    const markerIndex = markers.findIndex(
      (marker) => marker.data?.type === 'Network'
    );
    const { name } = markers[markerIndex];
    const getItems = () =>
      getChatViewContext(store.getState()).filter(
        (item) => item.type === 'marker' || item.type === 'network-request'
      );

    store.dispatch(changeSelectedTab('network-chart'));
    store.dispatch(changeSelectedNetworkMarker(0, markerIndex));
    expect(getItems()).toEqual([{ type: 'network-request', name }]);

    // Like profiler-cli's status, the selected marker is listed in any tab.
    store.dispatch(changeSelectedMarker(0, markerIndex));
    store.dispatch(changeSelectedTab('calltree'));
    expect(getItems()).toEqual([{ type: 'marker', name }]);
  });

  it("doesn't count the only root of the call tree as a selected function", function () {
    const store = setup();
    const { funcTable, stringArray } = getProfile(store.getState()).shared;
    const funcIndexByName = (name: string) =>
      funcTable.name.findIndex((nameIndex) => stringArray[nameIndex] === name);
    const getSelectedFunctionNames = () =>
      getChatViewContext(store.getState()).flatMap((item) =>
        item.type === 'function' ? [item.name] : []
      );

    // A is the only root, so selecting it selects the whole thread.
    store.dispatch(changeSelectedCallNode(0, [funcIndexByName('A')]));
    expect(getSelectedFunctionNames()).toEqual([]);
    expect(
      getChatSuggestions(store.getState()).map((suggestion) => suggestion.type)
    ).not.toContain('selected-function');

    // The roots of the inverted tree are the functions that ran.
    store.dispatch(changeInvertCallstack(true));
    store.dispatch(changeSelectedCallNode(0, [funcIndexByName('B')]));
    expect(getSelectedFunctionNames()).toEqual(['B']);
  });

  // The views are compared by their URLs, which a profile without a data
  // source doesn't have.
  function setupWithUrl() {
    const store = setup();
    store.dispatch(
      updateUrlState({
        ...getUrlState(store.getState()),
        dataSource: 'from-file',
      })
    );
    return store;
  }

  it('restores the view that the commands of a turn changed', async function () {
    const store = setupWithUrl();
    mockMessagesApi([
      {
        content: [
          { type: 'tool_use', id: 'toolu_1', args: 'thread select t-1' },
        ],
        stopReason: 'tool_use',
      },
      { content: [{ type: 'text', text: 'Done' }], stopReason: 'end_turn' },
      {
        content: [{ type: 'text', text: 'Nothing changed' }],
        stopReason: 'end_turn',
      },
    ]);
    expect(getChatCanRestoreView(store.getState())).toBe(false);

    await store.dispatch(sendChatMessage('Look at the worker'));
    expect(getSelectedThreadIndexes(store.getState())).toEqual(new Set([1]));
    expect(getChatCanRestoreView(store.getState())).toBe(true);

    store.dispatch(restoreChatView());
    expect(getSelectedThreadIndexes(store.getState())).toEqual(new Set([0]));
    expect(getChatCanRestoreView(store.getState())).toBe(false);

    // A turn that doesn't change the view has nothing to restore.
    await store.dispatch(sendChatMessage('And now?'));
    expect(getChatCanRestoreView(store.getState())).toBe(false);
  });

  it("doesn't offer to restore the view once the user changed it", async function () {
    const store = setupWithUrl();
    mockMessagesApi([
      {
        content: [
          { type: 'tool_use', id: 'toolu_1', args: 'thread select t-1' },
        ],
        stopReason: 'tool_use',
      },
      { content: [{ type: 'text', text: 'Done' }], stopReason: 'end_turn' },
    ]);
    await store.dispatch(sendChatMessage('Look at the worker'));
    expect(getChatCanRestoreView(store.getState())).toBe(true);

    store.dispatch(changeSelectedTab('marker-chart'));
    expect(getChatCanRestoreView(store.getState())).toBe(false);
  });

  it('accepts a message right away, ignoring a second send while the turn is prepared', async function () {
    const store = setup();
    const requests = mockMessagesApi([
      { content: [{ type: 'text', text: 'Hello' }], stopReason: 'end_turn' },
    ]);
    store.dispatch(updateChatDraft('Hi'));

    const firstSend = store.dispatch(sendChatMessage('Hi'));
    expect(getChatStatus(store.getState())).toBe('streaming');
    expect(getChatDraft(store.getState())).toBe('');
    await store.dispatch(sendChatMessage('Hi again'));
    await firstSend;

    expect(requests).toHaveLength(1);
    expect(getChatTranscript(store.getState())).toEqual([
      { type: 'user', text: 'Hi' },
      { type: 'assistant', text: 'Hello' },
    ]);
  });

  it('puts the message back when the turn fails before it starts', async function () {
    const store = setup();
    jest
      .spyOn(pqBrowserExecutor, 'getCurrentViewStatus')
      .mockRejectedValue(new Error('Loading failed'));
    store.dispatch(updateChatDraft('Hi'));

    await store.dispatch(sendChatMessage('Hi'));

    expect(getChatStatus(store.getState())).toBe('error');
    expect(getChatConversation(store.getState()).messages).toEqual([]);
    expect(getChatDraft(store.getState())).toBe('Hi');
  });

  it('retries a failed turn without sending its message again', async function () {
    const store = setup();
    const requests = mockMessagesApi([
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
    await store.dispatch(sendChatMessage('Hi'));
    expect(getChatStatus(store.getState())).toBe('error');
    store.dispatch(updateChatDraft('Something else'));

    await store.dispatch(retryChatTurn());
    expect(requests[1].messages).toEqual(requests[0].messages);
    expect(getChatError(store.getState())).toBeNull();
    expect(getChatTranscript(store.getState())).toEqual([
      { type: 'user', text: 'Hi' },
      { type: 'assistant', text: 'Hello' },
    ]);
    expect(getChatDraft(store.getState())).toBe('Something else');
  });

  it('retries a turn that failed before it started by sending its message', async function () {
    const store = setup();
    jest
      .spyOn(pqBrowserExecutor, 'getCurrentViewStatus')
      .mockRejectedValueOnce(new Error('Loading failed'));
    mockMessagesApi([
      { content: [{ type: 'text', text: 'Hello' }], stopReason: 'end_turn' },
    ]);
    await store.dispatch(sendChatMessage('Hi'));
    expect(getChatDraft(store.getState())).toBe('Hi');

    await store.dispatch(retryChatTurn());
    expect(getChatTranscript(store.getState())).toEqual([
      { type: 'user', text: 'Hi' },
      { type: 'assistant', text: 'Hello' },
    ]);
    expect(getChatDraft(store.getState())).toBe('');
  });

  it("doesn't stop the turn of another store", async function () {
    const store = setup();
    const otherStore = setup();
    mockMessagesApi([
      () => {
        otherStore.dispatch(cancelChatTurn());
        return makeSseResponse({
          content: [{ type: 'text', text: 'Hello' }],
          stopReason: 'end_turn',
        });
      },
    ]);

    await store.dispatch(sendChatMessage('Hi'));
    expect(getChatNotice(store.getState())).toBeNull();
    expect(getChatTranscript(store.getState())).toHaveLength(2);
  });

  it('shows a notice when stopped', async function () {
    const store = setup();
    mockMessagesApi([
      () => {
        store.dispatch(cancelChatTurn());
        return new Promise(() => {});
      },
    ]);
    await store.dispatch(sendChatMessage('Hi'));
    expect(getChatStatus(store.getState())).toBe('idle');
    expect(getChatNotice(store.getState())).toEqual({ type: 'cancelled' });
    // Only the user message, so the next message continues a valid history.
    expect(getChatConversation(store.getState()).messages).toHaveLength(1);
  });

  it('drops a running turn when the chat is reset', async function () {
    const store = setup();
    mockMessagesApi([
      () => {
        store.dispatch(resetChat());
        return new Promise(() => {});
      },
    ]);
    await store.dispatch(sendChatMessage('Hi'));
    expect(getChatConversation(store.getState()).messages).toEqual([]);
    expect(getChatNotice(store.getState())).toBeNull();
    expect(getChatStatus(store.getState())).toBe('idle');
  });

  it('stops a running turn when another profile is loaded', async function () {
    const store = setup();
    const { profile: otherProfile } = getProfileFromTextSamples('D', 'E');
    const requests = mockMessagesApi([
      async () => {
        await store.dispatch(
          viewProfile(otherProfile, { skipSymbolication: true })
        );
        return makeSseResponse({
          content: [
            { type: 'tool_use', id: 'toolu_1', args: 'thread select t-1' },
          ],
          stopReason: 'tool_use',
        });
      },
      { content: [{ type: 'text', text: 'Hi' }], stopReason: 'end_turn' },
    ]);

    await store.dispatch(sendChatMessage('What is the worker doing?'));

    // The old turn's command didn't run on the new profile.
    expect(requests).toHaveLength(1);
    expect(getSelectedThreadIndexes(store.getState())).toEqual(new Set([0]));
    expect(getChatConversation(store.getState()).messages).toEqual([]);
    expect(getChatStatus(store.getState())).toBe('idle');
  });

  it('stops a waiting request when another profile is loaded', async function () {
    const store = setup();
    const { profile: otherProfile } = getProfileFromTextSamples('D', 'E');
    let profileLoad: Promise<void> | null = null;
    mockMessagesApi([
      () => {
        profileLoad = store.dispatch(
          viewProfile(otherProfile, { skipSymbolication: true })
        );
        // Only an abort ends this request.
        return new Promise(() => {});
      },
    ]);

    await store.dispatch(sendChatMessage('What is the worker doing?'));
    await profileLoad;

    expect(getChatConversation(store.getState()).messages).toEqual([]);
    expect(getChatStatus(store.getState())).toBe('idle');
  });

  it('starts a new chat when going back to the profile from before publishing', async function () {
    const store = setup();
    mockMessagesApi([
      () => {
        // Saved while the turn runs, and brought back while it still does.
        const prePublishedState = store.getState();
        store.dispatch({
          type: 'REVERT_TO_PRE_PUBLISHED_STATE',
          prePublishedState,
        });
        return new Promise(() => {});
      },
    ]);
    store.dispatch(openChat());

    await store.dispatch(sendChatMessage('Hi'));

    expect(getChatConversation(store.getState()).messages).toEqual([]);
    expect(getChatStatus(store.getState())).toBe('idle');
    expect(getIsChatOpen(store.getState())).toBe(true);
  });

  it('keeps the settings in memory when localStorage is unusable', async function () {
    const throwSecurityError = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(throwSecurityError);
    jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(throwSecurityError);
    const store = setup();
    mockMessagesApi([
      { content: [{ type: 'text', text: 'Hello' }], stopReason: 'end_turn' },
    ]);

    await store.dispatch(sendChatMessage('Hi'));

    expect(getChatTranscript(store.getState())).toEqual([
      { type: 'user', text: 'Hi' },
      { type: 'assistant', text: 'Hello' },
    ]);
  });

  it('keeps the key when the API rejects it', async function () {
    const store = setup();
    window.fetchMock.post(MESSAGES_API_URL, {
      status: 401,
      body: {
        type: 'error',
        error: { type: 'authentication_error', message: 'invalid x-api-key' },
      },
    });
    await store.dispatch(sendChatMessage('Hi'));
    expect(getChatStatus(store.getState())).toBe('error');
    expect(getChatError(store.getState())).toEqual({
      type: 'auth',
      provider: 'Anthropic',
      message: 'invalid x-api-key',
    });
    // A 401 can be an organization policy rather than a bad key, so the user
    // decides whether to forget it.
    expect(getChatHasCredentials(store.getState())).toBe(true);
  });

  it('starts a new chat in the right format when switching provider', async function () {
    const store = setup();
    mockMessagesApi([
      { content: [{ type: 'text', text: 'Hi' }], stopReason: 'end_turn' },
    ]);
    await store.dispatch(sendChatMessage('Hi'));
    expect(getChatTranscript(store.getState())).toHaveLength(2);

    // Saving the same provider keeps the conversation.
    store.dispatch(
      saveChatProviderSettings('anthropic', { apiKey: 'sk-other' })
    );
    expect(getChatTranscript(store.getState())).toHaveLength(2);

    store.dispatch(
      saveChatProviderSettings('custom', {
        baseURL: TEST_OPENAI_BASE_URL,
      })
    );
    expect(getChatProviderPreset(store.getState())).toBe('custom');
    expect(getChatConversation(store.getState())).toEqual({
      format: 'openai-chat',
      messages: [],
    });
    // A model is required.
    expect(getChatHasCredentials(store.getState())).toBe(false);

    store.dispatch(
      saveChatProviderSettings('custom', {
        baseURL: TEST_OPENAI_BASE_URL,
        model: 'test-model',
      })
    );
    expect(getChatHasCredentials(store.getState())).toBe(true);
  });

  it('starts a new chat when the model or the server changes', async function () {
    const store = setup();
    const settings = {
      apiKey: 'sk-test',
      baseURL: TEST_OPENAI_BASE_URL,
      model: 'test-model',
    };
    store.dispatch(saveChatProviderSettings('custom', settings));
    const sendHi = async () => {
      mockChatCompletionsApi([{ text: 'Hi', finishReason: 'stop' }]);
      await store.dispatch(sendChatMessage('Hi'));
      window.fetchMock.removeRoutes();
      expect(getChatTranscript(store.getState())).toHaveLength(2);
    };

    await sendHi();
    store.dispatch(
      saveChatProviderSettings('custom', { ...settings, apiKey: 'sk-other' })
    );
    expect(getChatTranscript(store.getState())).toHaveLength(2);

    store.dispatch(
      saveChatProviderSettings('custom', { ...settings, model: 'other-model' })
    );
    expect(getChatTranscript(store.getState())).toEqual([]);

    await sendHi();
    store.dispatch(
      saveChatProviderSettings('custom', {
        ...settings,
        baseURL: 'https://other.test/v1',
      })
    );
    expect(getChatTranscript(store.getState())).toEqual([]);
  });

  it('starts a new chat when the model was changed in another tab', async function () {
    const store = setup();
    const settings = {
      apiKey: 'sk-test',
      baseURL: TEST_OPENAI_BASE_URL,
      model: 'test-model',
    };
    store.dispatch(saveChatProviderSettings('custom', settings));
    const requests = mockChatCompletionsApi([
      { text: 'Hi', finishReason: 'stop' },
      { text: 'Hi again', finishReason: 'stop' },
    ]);
    await store.dispatch(sendChatMessage('Hi'));

    window.localStorage.setItem(
      'profiler.chat.settings.custom',
      JSON.stringify({ ...settings, model: 'other-model' })
    );
    await store.dispatch(sendChatMessage('Hi'));
    // Not sent: the user sees that a new chat started, and sends again.
    expect(requests).toHaveLength(1);
    expect(getChatTranscript(store.getState())).toEqual([]);

    await store.dispatch(sendChatMessage('Hi'));
    expect(requests).toHaveLength(2);
    expect(requests[1].model).toBe('other-model');
    expect(requests[1].messages).toHaveLength(2);
  });

  it('runs a full turn through an OpenAI-compatible server', async function () {
    const store = setup();
    store.dispatch(
      saveChatProviderSettings('local', {
        baseURL: TEST_OPENAI_BASE_URL,
        model: 'qwen3',
      })
    );
    const requests = mockChatCompletionsApi([
      {
        toolCalls: [
          { id: 'call_1', args: 'thread select t-1' },
          { id: 'call_2', args: 'thread select t-99' },
        ],
        finishReason: 'tool_calls',
      },
      { text: 'Ygc takes all the time.', finishReason: 'stop' },
    ]);

    await store.dispatch(sendChatMessage('What is the worker doing?'));

    expect(getChatError(store.getState())).toBeNull();
    expect(getSelectedThreadIndexes(store.getState())).toEqual(new Set([1]));
    expect(getChatTranscript(store.getState())).toEqual([
      { type: 'user', text: 'What is the worker doing?' },
      {
        type: 'tool-call',
        id: 'call_1',
        command: 'thread select t-1',
        result: { text: expect.stringContaining('t-1'), isError: false },
      },
      {
        type: 'tool-call',
        id: 'call_2',
        command: 'thread select t-99',
        result: { text: expect.stringContaining('t-99'), isError: true },
      },
      { type: 'assistant', text: 'Ygc takes all the time.' },
    ]);

    const [request] = requests;
    expect(request.model).toBe('qwen3');
    expect(request.messages[1].content).toContain('<current_view>');
    expect(request.tools[0].function.strict).toBeUndefined();
    expect(requests[1].messages.slice(1)).toEqual(
      getChatConversation(store.getState()).messages.slice(0, 4)
    );
  });

  it('uses the Responses API for OpenAI', async function () {
    const store = setup();
    store.dispatch(
      saveChatProviderSettings('openai', {
        apiKey: 'sk-openai',
        model: 'gpt-6-luna',
      })
    );
    expect(getChatConversation(store.getState()).format).toBe(
      'openai-responses'
    );
    const requests = mockResponsesApi(
      [
        {
          reasoning: { id: 'rs_1', encryptedContent: 'secret' },
          toolCalls: [{ id: 'call_1', args: 'thread select t-1' }],
          status: 'completed',
        },
        { text: 'The worker runs Ygc.', status: 'completed' },
      ],
      'https://api.openai.com/v1/responses'
    );

    await store.dispatch(sendChatMessage('What is the worker doing?'));

    expect(getChatError(store.getState())).toBeNull();
    expect(getSelectedThreadIndexes(store.getState())).toEqual(new Set([1]));
    expect(getChatTranscript(store.getState())).toEqual([
      { type: 'user', text: 'What is the worker doing?' },
      {
        type: 'tool-call',
        id: 'call_1',
        command: 'thread select t-1',
        result: { text: expect.stringContaining('t-1'), isError: false },
      },
      { type: 'assistant', text: 'The worker runs Ygc.' },
    ]);
    expect(requests[0].model).toBe('gpt-6-luna');
    expect(requests[0].input[0].content[1].text).toContain('<current_view>');
  });

  it('names the local server in connection errors', async function () {
    const store = setup();
    store.dispatch(saveChatProviderSettings('local', { model: 'qwen3' }));
    window.fetchMock.post('http://localhost:11434/v1/chat/completions', {
      throws: new TypeError('Failed to fetch'),
    });
    await store.dispatch(sendChatMessage('Hi'));
    expect(getChatError(store.getState())).toEqual({
      type: 'connection',
      provider: 'localhost:11434',
      message: expect.any(String),
    });
  });
});
