/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  fireEvent,
  screen,
  waitFor,
  waitForElementToBeRemoved,
  act,
} from '@testing-library/react';
import { Provider } from 'react-redux';

import { render } from 'firefox-profiler/test/fixtures/testing-library';
import { MenuButtons } from 'firefox-profiler/components/app/MenuButtons';
import { CurrentProfileUploadedInformationLoader } from 'firefox-profiler/components/app/CurrentProfileUploadedInformationLoader';

import { stateFromLocation } from 'firefox-profiler/app-logic/url-handling';
import {
  processGeckoProfile,
  unserializeProfileOfArbitraryFormat,
} from 'firefox-profiler/profile-logic/process-profile';
import {
  persistUploadedProfileInformationToDb,
  retrieveUploadedProfileInformationFromDb,
} from 'firefox-profiler/app-logic/uploaded-profiles-db';
import {
  updateUrlState,
  updateBrowserConnectionStatus,
} from 'firefox-profiler/actions/app';
import type { BrowserConnection } from 'firefox-profiler/app-logic/browser-connection';
import {
  changeSelectedThreads,
  updateBottomBoxContentsAndMaybeOpen,
} from 'firefox-profiler/actions/profile-view';
import { loadProfile } from 'firefox-profiler/actions/receive-profile';

import { getHash, getDataSource } from 'firefox-profiler/selectors/url-state';
import { getProfile } from 'firefox-profiler/selectors/profile';
import { getSanitizedProfileEncodingState } from 'firefox-profiler/selectors/publish';

import { ensureExists } from '../../utils/types';
import {
  getProfileFromTextSamples,
  getProfileWithMarkers,
  addTabInformationToProfile,
  markTabIdsAsPrivateBrowsing,
} from '../fixtures/profiles/processed-profile';
import { createGeckoProfile } from '../fixtures/profiles/gecko-profile';
import { finishLoadingSourceCode } from '../../actions/code';
import { getSourceCodeCacheGeneration } from 'firefox-profiler/selectors/code';
import { fireFullClick } from '../fixtures/utils';
import { storeWithProfile, blankStore } from '../fixtures/stores';

import type {
  Profile,
  Store,
  UploadedProfileInformation,
} from 'firefox-profiler/types';

// We need IndexedDB to get a SymbolStore that's necessary for symbolication
// to even start, in some of the tests for this file.
import { autoMockIndexedDB } from 'firefox-profiler/test/fixtures/mocks/indexeddb';
autoMockIndexedDB();

// We mock profile-store but we want the real error, so that we can simulate it.
import {
  uploadBinaryProfileData,
  deleteProfileOnServer,
} from 'firefox-profiler/profile-logic/profile-store';
jest.mock('firefox-profiler/profile-logic/profile-store');
const { UploadAbortedError } = jest.requireActual(
  '../../profile-logic/profile-store'
);

// Mocking sha1
import sha1 from '../../utils/sha1';
jest.mock('../../utils/sha1');

// We want this module to have mocks so that we can change the return values in
// tests. But in beforeEach below, we return the real implementation by default.
// Note that we can't do it using the factory function because of this Jest issue:
// https://github.com/facebook/jest/issues/14080
jest.mock('firefox-profiler/utils/gz');

beforeEach(() => {
  const realModule = jest.requireActual('firefox-profiler/utils/gz');
  const { compress, decompress } = require('firefox-profiler/utils/gz');
  compress.mockImplementation(realModule.compress);
  decompress.mockImplementation(realModule.decompress);
});

// Mocking shortenUrl
import { shortenUrl } from '../../utils/shorten-url';
jest.mock('../../utils/shorten-url');

import { compress } from 'firefox-profiler/utils/gz';
import { symbolicateProfile } from 'firefox-profiler/profile-logic/symbolication';
jest.mock('firefox-profiler/profile-logic/symbolication');

// Mock hash
const hash = 'c5e53f9ab6aecef926d4be68c84f2de550e2ac2f';

describe('app/MenuButtons', function () {
  function createSimpleProfile(updateChannel = 'release') {
    const { profile } = getProfileFromTextSamples('A');
    profile.meta.updateChannel = updateChannel;
    return { profile };
  }

  function createArgumentValuesProfile(updateChannel = 'release') {
    const { profile } = getProfileFromTextSamples('A  B');
    profile.meta.updateChannel = updateChannel;
    const [thread] = profile.threads;
    thread.samples.argumentValues = [null, 6];
    // A real values buffer recorded by the JS execution tracer.
    thread.tracedValuesBuffer = 'AgAAABIAAQAAAAwHAAAAAAYAAAABAAcAAQAAABE=';
    thread.tracedObjectShapes = [['MouseEvent']];
    return { profile };
  }

  // Paths on the machine that recorded the profile: there's no way to download
  // these files after the profile has been shared, so they're worth embedding.
  const LOCAL_SOURCE_FILE = '/home/user/moz/dom/base/nsDocument.cpp';
  const OTHER_SOURCE_FILE = '/home/user/moz/gfx/nsFoo.cpp';

  function createSourceCodeProfile(updateChannel = 'release') {
    const { profile } = getProfileFromTextSamples(`
      A[file:${LOCAL_SOURCE_FILE}]  A[file:${LOCAL_SOURCE_FILE}]
      B[file:${OTHER_SOURCE_FILE}]
    `);
    profile.meta.updateChannel = updateChannel;
    profile.shared.sources.content[0] = 'void nsDocument::Foo() {}';
    profile.shared.sources.content[1] = 'void nsFoo::Bar() {}';
    return { profile };
  }

  // Same files, but only the first one has been downloaded. Two more files in
  // another directory take most of the samples and aren't downloaded either.
  function createPartlyDownloadedSourceCodeProfile() {
    const { profile } = getProfileFromTextSamples(`
      A[file:${LOCAL_SOURCE_FILE}]  B[file:${OTHER_SOURCE_FILE}]  C[file:/opt/lib/c.cpp]  D[file:/opt/lib/d.cpp]  C[file:/opt/lib/c.cpp]
    `);
    profile.meta.updateChannel = 'release';
    profile.shared.sources.content[0] = 'void nsDocument::Foo() {}';
    return { profile };
  }

  // Two threads, where the second one only runs code from the second file, so
  // that scoping the shared files to the selected threads is a real narrowing
  // and the publish panel offers that preset.
  function createTwoThreadSourceCodeProfile() {
    const { profile } = getProfileFromTextSamples(
      `
        A[file:${LOCAL_SOURCE_FILE}]
        B[file:${OTHER_SOURCE_FILE}]
      `,
      `B[file:${OTHER_SOURCE_FILE}]`
    );
    profile.meta.updateChannel = 'release';
    profile.shared.sources.content[0] = 'void nsDocument::Foo() {}';
    profile.shared.sources.content[1] = 'void nsFoo::Bar() {}';
    return { profile };
  }

  // Gecko emits the `argumentValues` column even when the JS execution tracer
  // wasn't running, so most profiles carry an all-null column and no buffer.
  function createEmptyArgumentValuesProfile(updateChannel = 'release') {
    const { profile } = getProfileFromTextSamples('A  B');
    profile.meta.updateChannel = updateChannel;
    profile.threads[0].samples.argumentValues = [null, null];
    return { profile };
  }

  function createPreferenceReadProfile(updateChannel = 'release') {
    const profile = getProfileWithMarkers([
      [
        'PreferenceRead',
        0,
        1,
        {
          type: 'PreferenceRead',
          prefAccessTime: 0,
          prefName: 'testing',
          prefKind: 'testing',
          prefType: 'testing',
          prefValue: 'testing',
        },
      ],
    ]);
    profile.meta.updateChannel = updateChannel;
    return { profile };
  }

  function setup(store: Store) {
    // We need a sensible data source for this component.
    store.dispatch(
      updateUrlState(
        stateFromLocation({
          pathname: '/from-browser',
          search: '',
          hash: '',
        })
      )
    );
    // Replacing the UrlState above drops the thread selection, which the real
    // app always has once a profile is being viewed.
    store.dispatch(changeSelectedThreads(new Set([0])));

    const renderResult = render(
      <Provider store={store}>
        <>
          <CurrentProfileUploadedInformationLoader />
          <MenuButtons />
        </>
      </Provider>
    );

    const navigateToHash = (hash: string) => {
      const newUrlState = stateFromLocation({
        pathname: `/public/${hash}/calltree`,
        search: '',
        hash: '',
      });
      act(() => {
        store.dispatch(updateUrlState(newUrlState));
      });
    };

    async function waitForPanelToBeRemoved() {
      await waitForElementToBeRemoved(
        ensureExists(document.querySelector('.arrowPanelContent'))
      );
    }

    return {
      ...store,
      ...renderResult,
      navigateToHash,
      waitForPanelToBeRemoved,
    };
  }

  describe('<Publish>', function () {
    const FIXED_GZIP_BYTES = 1580;

    beforeEach(() => {
      (compress as any).mockResolvedValue(new Uint8Array(FIXED_GZIP_BYTES));
    });

    function mockUpload() {
      // Create a promise with the resolve function outside of it.
      // const { promise, resolve: resolveUpload, reject: rejectUpload } = Promise.withResolvers();
      let resolveUpload: (param: any) => void,
        rejectUpload: (reason?: any) => void;
      const promise = new Promise((resolve, reject) => {
        resolveUpload = resolve;
        rejectUpload = reject;
      });

      promise.catch(() => {
        // Node complains if we don't handle a promise/catch, and this one may reject
        // before it's properly handled. Catch it here so that Node doesn't complain.
        // This won't hide problems in our code because the app code "awaits" the
        // result of startUpload, so any rejection will be handled there.
      });

      // TypeScript doesn't know uploadBinaryProfileData is a jest mock.
      (uploadBinaryProfileData as any).mockImplementation(() => ({
        abortUpload: () => {
          // In the real implementation, we call xhr.abort, which in turn
          // triggers an "abort" event on the XHR object, which in turn rejects
          // the promise with the error UploadAbortedError. So we do just that
          // here directly, to simulate this.
          rejectUpload(new UploadAbortedError());
        },
        startUpload: () => promise,
      }));

      // @ts-expect-error - TS2454: Variable 'resolveUpload' is used before being assigned.
      // This is incorrect; new Promise runs its callback synchronously so these variables
      // are already assigned. Anyway, once we can use Promise.withResolvers, that'll be
      // the more straightforward solution.
      return { resolveUpload, rejectUpload };
    }

    function setupForPublish(profile = createSimpleProfile().profile) {
      const { resolveUpload, rejectUpload } = mockUpload();

      const setupResult = setup(storeWithProfile(profile));

      const getPublishButton = () =>
        screen.getByText(/^(Share…|Re-share…|Error uploading)$/);
      const findPublishButton = () =>
        screen.findByText(/^(Share…|Re-share…|Error uploading)$/);
      const getCancelButton = () => screen.getByText('Cancel Upload');
      const getPanelForm = () =>
        ensureExists(
          document.querySelector('form'),
          'Could not find the form in the panel'
        );
      const queryPreferenceCheckbox = () =>
        screen.queryByText('Include preference values');
      const queryPrivateBrowsingCheckbox = () =>
        screen.queryByRole('checkbox', {
          name: /Include the data from private browsing windows/,
        });
      const getPrivateBrowsingCheckbox = () =>
        screen.getByRole('checkbox', {
          name: /Include the data from private browsing windows/,
        });
      const getRemoveOtherTabsCheckbox = () =>
        screen.getByRole('checkbox', {
          name: /Include the data from other tabs/,
        });
      const queryArgumentValuesCheckbox = () =>
        screen.queryByRole('checkbox', {
          name: /Include JavaScript execution tracing function argument values/,
        });
      const querySourceCodeCheckbox = () =>
        screen.queryByRole('checkbox', {
          name: /Include source code/,
        });
      const getSourceTreeCheckbox = (path: string) =>
        screen.getByRole('checkbox', { name: path });
      const getSourceFileTreeLabels = () =>
        Array.from(
          document.querySelectorAll('.sourceFileTreeName'),
          (element) => element.textContent
        );
      const getSourceCodeSummary = () =>
        ensureExists(
          document.querySelector('.publishPanelSourceCodeSummary')
        ).textContent?.replace(/[\u2068\u2069]/g, '');
      const getSourceCodeSummaryLines = () =>
        Array.from(
          document.querySelectorAll('.publishPanelSourceCodeSummary'),
          (element) => element.textContent?.replace(/[\u2068\u2069]/g, '')
        );
      const getSourceCodeLeftOutInfo = () =>
        document
          .querySelector('.publishPanelSourceCodeInfoIcon')
          ?.getAttribute('title')
          ?.replace(/[\u2068\u2069]/g, '')
          .trim();
      const querySourcePresets = () =>
        document.querySelector('.publishPanelSourceCodePresets');
      const getSourcePresetSelect = () =>
        ensureExists(
          document.querySelector<HTMLSelectElement>(
            '.publishPanelSourceCodePresetSelect'
          )
        );
      const getSourcePresetLabels = () =>
        Array.from(getSourcePresetSelect().options, (option) => option.text);
      const getCheckedSourcePreset = () =>
        getSourcePresetSelect().selectedOptions[0]?.text ?? null;
      const getSourcePresetOption = (label: string) =>
        ensureExists(
          Array.from(getSourcePresetSelect().options).find(
            (option) => option.text === label
          )
        );
      const selectSourcePreset = (label: string) => {
        fireEvent.change(getSourcePresetSelect(), {
          target: { value: getSourcePresetOption(label).value },
        });
      };
      const getSourceFileSizes = () =>
        Array.from(
          document.querySelectorAll('.sourceFileTreeSize'),
          (element) => element.textContent?.replace(/[\u2068\u2069]/g, '')
        );
      const enableSourceCode = () => {
        fireFullClick(ensureExists(querySourceCodeCheckbox()));
      };
      const openSourceView = (sourceIndex: number) => {
        act(() => {
          setupResult.dispatch(
            updateBottomBoxContentsAndMaybeOpen('calltree', {
              sourceIndex,
              nativeSymbols: [],
              initialNativeSymbol: null,
              highlightedLineNumber: null,
              highlightedInstructionAddress: null,
            })
          );
        });
      };
      const selectThread = (threadIndex: number) => {
        act(() => {
          setupResult.dispatch(changeSelectedThreads(new Set([threadIndex])));
        });
      };
      // Changing a sharing option encodes the profile again in the background.
      // Tests that end right after such a change need to wait for it, so that
      // its store update doesn't happen outside of act().
      const waitForEncoding = async () => {
        for (const mode of ['download', 'upload'] as const) {
          for (const format of ['jslb-gz', 'json-gz'] as const) {
            const encodingState = getSanitizedProfileEncodingState(
              setupResult.getState(),
              mode,
              format
            );
            if (encodingState.phase === 'ENCODING') {
              await act(async () => {
                await encodingState.encodingPromise;
              });
            }
          }
        }
      };
      const getPanel = () => screen.getByTestId('PublishPanel-container');
      // The Share button opens the panel with the Upload CTA and the submit form.
      const openPublishPanel = async () => {
        fireFullClick(getPublishButton());
        await screen.findByText(/^(Share|Re-share) Performance Profile$/);
      };
      // The Save button opens the same panel but with the Save CTA.
      const openDownloadPanel = async () => {
        fireFullClick(screen.getByText('Save…'));
        await screen.findByText('Save Performance Profile');
      };

      return {
        ...setupResult,
        getPanel,
        findPublishButton,
        getPublishButton,
        getCancelButton,
        getPanelForm,
        queryPreferenceCheckbox,
        queryPrivateBrowsingCheckbox,
        getPrivateBrowsingCheckbox,
        getRemoveOtherTabsCheckbox,
        queryArgumentValuesCheckbox,
        querySourceCodeCheckbox,
        getSourceTreeCheckbox,
        getSourceFileTreeLabels,
        getSourceCodeSummary,
        getSourceCodeSummaryLines,
        getSourceCodeLeftOutInfo,
        querySourcePresets,
        getSourcePresetLabels,
        getCheckedSourcePreset,
        getSourcePresetOption,
        selectSourcePreset,
        getSourceFileSizes,
        enableSourceCode,
        selectThread,
        openSourceView,
        waitForEncoding,
        openPublishPanel,
        openDownloadPanel,
        resolveUpload,
        rejectUpload,
      };
    }

    afterAll(async function () {
      // @ts-expect-error "property must be optional"
      delete URL.createObjectURL;
      // @ts-expect-error "property must be optional"
      delete URL.revokeObjectURL;
    });

    beforeEach(function () {
      // Flow doesn't know sha1 is a jest mock.
      (sha1 as any).mockImplementation((_data: Uint8Array) =>
        Promise.resolve(hash)
      );
      // Flow doesn't know shortenUrl is a jest mock.
      (shortenUrl as any).mockImplementation(() =>
        Promise.resolve('https://profiler.firefox.com/')
      );
      // jsdom does not have URL.createObjectURL.
      // See https://github.com/jsdom/jsdom/issues/1721
      (URL as any).createObjectURL = () => 'mockCreateObjectUrl';
      (URL as any).revokeObjectURL = () => {};
    });

    it('matches the snapshot for the closed state', () => {
      const { profile } = createSimpleProfile();
      const { container } = setupForPublish(profile);
      expect(container).toMatchSnapshot();
    });

    it('matches the snapshot for the opened panel for a nightly profile', async () => {
      const { profile } = createSimpleProfile('nightly');
      const { getPanel, openDownloadPanel } = setupForPublish(profile);
      await openDownloadPanel();
      await screen.findByRole('link', { name: /Save/ });
      expect(getPanel()).toMatchSnapshot();
    });

    it('matches the snapshot for the opened panel for a release profile', async () => {
      const { profile } = createSimpleProfile('release');
      const { getPanel, openDownloadPanel } = setupForPublish(profile);
      await openDownloadPanel();
      await screen.findByRole('link', { name: /Save/ });
      expect(getPanel()).toMatchSnapshot();
    });

    it('matches the snapshot for the opened share panel', async () => {
      const { profile } = createSimpleProfile('release');
      const { getPanel, openPublishPanel } = setupForPublish(profile);
      await openPublishPanel();
      expect(getPanel()).toMatchSnapshot();
    });

    it('matches the snapshot for the menu buttons and the opened panel for an already uploaded profile', async () => {
      const { profile } = createSimpleProfile();
      const { getPanel, container, navigateToHash, openDownloadPanel } =
        setupForPublish(profile);
      navigateToHash('VALID_HASH');
      expect(container).toMatchSnapshot();
      await openDownloadPanel();
      await screen.findByRole('link', { name: /Save/ });
      expect(getPanel()).toMatchSnapshot();
    });

    describe.each(['save', 'share'] as const)('%s panel', (panel) => {
      it.each([
        ['/from-browser', true],
        ['/from-post-message', true],
        ['/unpublished', true],
        ['/from-file', false],
        ['/from-url/https%3A%2F%2Fexample.com%2Fprofile.json', false],
        ['/from-url/http%3A%2F%2Flocalhost%2Fprofile.json', false],
        ['/public/VALID_HASH', false],
      ] as const)(
        'shows the in-memory notice for %s: %s',
        async (pathname, shouldShowNotice) => {
          const { dispatch, openDownloadPanel, openPublishPanel } =
            setupForPublish();
          act(() => {
            dispatch(
              updateUrlState(
                stateFromLocation({ pathname, search: '', hash: '' })
              )
            );
          });
          await (panel === 'save' ? openDownloadPanel() : openPublishPanel());
          const notice = screen.queryByText(
            /This profile hasn’t been uploaded and will be lost when you close this tab/
          );
          expect(notice !== null).toBe(shouldShowNotice);
        }
      );
    });

    it('shows the Include preference values checkbox when a PreferenceRead marker is in the profile', async () => {
      const { profile } = createPreferenceReadProfile('release');
      const { queryPreferenceCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();
      expect(queryPreferenceCheckbox()).toBeTruthy();
    });

    it('does not show the Include preference values checkbox when a PreferenceRead marker is in the profile', async () => {
      const { profile } = createSimpleProfile('release');
      const { queryPreferenceCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();
      expect(queryPreferenceCheckbox()).toBeFalsy();
    });

    it('Unchecks the Include Browsing Data checkbox in nightly when some private browsing data is in the profile', async () => {
      const { profile } = createSimpleProfile();
      const { firstTabTabID } = addTabInformationToProfile(profile);
      markTabIdsAsPrivateBrowsing(profile, [firstTabTabID]);

      const { getPrivateBrowsingCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();

      const privateBrowsingCheckbox = getPrivateBrowsingCheckbox();
      expect(privateBrowsingCheckbox).toBeInTheDocument();
      expect(privateBrowsingCheckbox).not.toBeChecked();
    });

    it('Unchecks the Include Browsing Data checkbox in release when some private browsing data is in the profile', async () => {
      const { profile } = createSimpleProfile('release');
      const { firstTabTabID } = addTabInformationToProfile(profile);
      markTabIdsAsPrivateBrowsing(profile, [firstTabTabID]);

      const { getPrivateBrowsingCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();

      const privateBrowsingCheckbox = getPrivateBrowsingCheckbox();
      expect(privateBrowsingCheckbox).toBeInTheDocument();
      expect(privateBrowsingCheckbox).not.toBeChecked();
    });

    it('does not show the Include Browsing Data checkbox when no private browsing data is in the profile', async () => {
      const { profile } = createSimpleProfile();
      const { queryPrivateBrowsingCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();
      expect(queryPrivateBrowsingCheckbox()).not.toBeInTheDocument();
    });

    it('shows the argument values checkbox when the JS tracer recorded them', async () => {
      const { profile } = createArgumentValuesProfile();
      const { queryArgumentValuesCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();

      const argumentValuesCheckbox = queryArgumentValuesCheckbox();
      expect(argumentValuesCheckbox).toBeInTheDocument();
      // The values may contain PII, so sharing them has to be opt-in, and the
      // checkbox carries a warning icon saying why.
      expect(argumentValuesCheckbox).not.toBeChecked();
      expect(
        screen.getByTitle(/may include personal data/)
      ).toBeInTheDocument();
    });

    it('does not show the argument values checkbox when the profile has none', async () => {
      const { profile } = createSimpleProfile();
      const { queryArgumentValuesCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();
      expect(queryArgumentValuesCheckbox()).not.toBeInTheDocument();
    });

    it('does not show the argument values checkbox for an empty argumentValues column', async () => {
      const { profile } = createEmptyArgumentValuesProfile();
      const { queryArgumentValuesCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();
      expect(queryArgumentValuesCheckbox()).not.toBeInTheDocument();
    });

    it('does not show the argument values checkbox in nightly either', async () => {
      // Nightly starts from the mostly-non-sanitizing defaults, so this guards
      // against the checkbox appearing through that path.
      const { profile } = createEmptyArgumentValuesProfile('nightly');
      const { queryArgumentValuesCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();
      expect(queryArgumentValuesCheckbox()).not.toBeInTheDocument();
    });

    it('keeps the file picker collapsed until something is picked', async () => {
      const { profile } = createSourceCodeProfile();
      const {
        querySourceCodeCheckbox,
        getSourceFileTreeLabels,
        querySourcePresets,
        openPublishPanel,
      } = setupForPublish(profile);
      await openPublishPanel();

      const sourceCodeCheckbox = querySourceCodeCheckbox();
      expect(sourceCodeCheckbox).toBeInTheDocument();
      // Nothing is open in the source view, so the option starts unchecked.
      expect(sourceCodeCheckbox).not.toBeChecked();

      // Nothing is picked, so the section starts collapsed.
      expect(getSourceFileTreeLabels()).toEqual([]);
      expect(querySourcePresets()).not.toBeInTheDocument();

      // It can be opened without picking anything. jsdom doesn't toggle a
      // <details> on clicks on its <summary>, so open it directly.
      act(() => {
        ensureExists(
          document.querySelector<HTMLDetailsElement>(
            '.publishPanelSourceCodeDetails'
          )
        ).open = true;
      });
      await waitFor(() => expect(getSourceFileTreeLabels()).not.toEqual([]));
      expect(sourceCodeCheckbox).not.toBeChecked();
    });

    it('shows the file tree once the option is on', async () => {
      const { profile } = createSourceCodeProfile();
      const {
        waitForEncoding,
        getSourceFileTreeLabels,
        getSourceCodeSummary,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      await openPublishPanel();
      enableSourceCode();

      // The two files branch off at moz/, and the single-child chains above and
      // below that are collapsed into one row each.
      expect(getSourceFileTreeLabels()).toEqual([
        'home/user/moz',
        'dom/base/nsDocument.cpp',
        'gfx/nsFoo.cpp',
      ]);
      // Only one thread and no source view, so the narrowest thing on offer is
      // every file.
      expect(getSourceCodeSummary()).toBe('2 files, 45 B uncompressed.');
      await waitForEncoding();
    });

    it('turns the option back off by unpicking every file', async () => {
      const { profile } = createSourceCodeProfile();
      const {
        waitForEncoding,
        querySourceCodeCheckbox,
        getSourceTreeCheckbox,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      await openPublishPanel();

      enableSourceCode();
      expect(querySourceCodeCheckbox()).toBeChecked();
      expect(getSourceTreeCheckbox(LOCAL_SOURCE_FILE)).toBeChecked();

      enableSourceCode();
      expect(querySourceCodeCheckbox()).not.toBeChecked();
      expect(getSourceTreeCheckbox(LOCAL_SOURCE_FILE)).not.toBeChecked();
      await waitForEncoding();
    });

    it('says how to include the web code that the sharing options leave out', async () => {
      const { profile } = getProfileFromTextSamples(`
        A[file:https://example.com/app.js]
        B[file:${LOCAL_SOURCE_FILE}]
      `);
      profile.meta.updateChannel = 'release';
      profile.shared.sources.content[0] = 'function app() {}';
      profile.shared.sources.content[1] = 'void nsDocument::Foo() {}';
      const {
        waitForEncoding,
        querySourceCodeCheckbox,
        getSourceTreeCheckbox,
        getSourceFileSizes,
        getSourceCodeSummaryLines,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      await openPublishPanel();

      // The web page's code is left out without URLs, so turning the option on
      // picks nothing, rather than only the browser's own code, and says why.
      enableSourceCode();
      expect(querySourceCodeCheckbox()).not.toBeChecked();
      expect(
        getSourceTreeCheckbox('https://example.com/app.js')
      ).toBeDisabled();
      expect(getSourceFileSizes()).toEqual(['Needs resource URLs', '25 B']);
      expect(getSourceCodeSummaryLines()[0]).toBe(
        '1 file from web pages or extensions is left out, since resource URLs aren’t included.'
      );

      fireFullClick(
        screen.getByRole('button', { name: 'Include resource URLs' })
      );
      expect(
        screen.getByRole('checkbox', {
          name: 'Include resource URLs and paths',
        })
      ).toBeChecked();
      expect(querySourceCodeCheckbox()).toBeChecked();
      expect(getSourceTreeCheckbox('https://example.com/app.js')).toBeChecked();
      expect(getSourceTreeCheckbox(LOCAL_SOURCE_FILE)).not.toBeChecked();
      expect(
        screen.queryByRole('button', { name: 'Include resource URLs' })
      ).not.toBeInTheDocument();
      await waitForEncoding();
    });

    it('does not show the source code checkbox when there is no source code', async () => {
      const { profile } = createSimpleProfile();
      const { querySourceCodeCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();
      expect(querySourceCodeCheckbox()).not.toBeInTheDocument();
    });

    it('does not check the source code checkbox in nightly either', async () => {
      // Nightly starts from the mostly-non-sanitizing defaults, so this guards
      // against the source code being shared without the user asking for it.
      const { profile } = createSourceCodeProfile('nightly');
      const { querySourceCodeCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();
      expect(querySourceCodeCheckbox()).not.toBeChecked();
    });

    it('lets the user pick single files or whole directories', async () => {
      const { profile } = createSourceCodeProfile();
      const {
        waitForEncoding,
        getSourceTreeCheckbox,
        getSourceCodeSummary,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      await openPublishPanel();
      enableSourceCode();

      fireFullClick(getSourceTreeCheckbox(LOCAL_SOURCE_FILE));
      expect(getSourceCodeSummary()).toBe('1 file, 20 B uncompressed.');
      // One of the directory's two files is picked, so its row is in between.
      const directoryCheckbox = getSourceTreeCheckbox(
        'home/user/moz'
      ) as HTMLInputElement;
      expect(directoryCheckbox).not.toBeChecked();
      expect(directoryCheckbox.indeterminate).toBe(true);

      // Clicking the half-picked directory row takes everything below it.
      fireFullClick(directoryCheckbox);
      expect(getSourceCodeSummary()).toBe('2 files, 45 B uncompressed.');
      expect(getSourceTreeCheckbox(LOCAL_SOURCE_FILE)).toBeChecked();
      await waitForEncoding();
    });

    it('lists files that have not been downloaded, without letting the user pick them', async () => {
      const { profile } = createPartlyDownloadedSourceCodeProfile();
      const {
        waitForEncoding,
        dispatch,
        getState,
        getSourceTreeCheckbox,
        getSourceFileTreeLabels,
        getSourceFileSizes,
        getSourceCodeSummaryLines,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      await openPublishPanel();
      enableSourceCode();

      // opt/lib has more samples, so it comes first. It has nothing to pick, so
      // it stays folded and its files aren't rendered, unlike the directory
      // with the downloaded file.
      expect(getSourceFileTreeLabels()).toEqual([
        'opt/lib',
        'home/user/moz',
        'dom/base/nsDocument.cpp',
        'gfx/nsFoo.cpp',
      ]);
      // Without a browser connection nothing can fetch these files.
      const missingCheckbox = getSourceTreeCheckbox(OTHER_SOURCE_FILE);
      expect(missingCheckbox).toBeDisabled();
      expect(getSourceTreeCheckbox('opt/lib')).toBeDisabled();
      expect(getSourceFileSizes()).toEqual([
        'Unavailable',
        '25 B',
        '25 B',
        'Unavailable',
      ]);
      expect(getSourceCodeSummaryLines()).toEqual([
        '1 file, 25 B uncompressed.',
      ]);

      // Opening the file in the source view downloads it.
      act(() => {
        dispatch(
          finishLoadingSourceCode(
            1,
            'void nsFoo::Bar() {}',
            getSourceCodeCacheGeneration(getState())
          )
        );
      });
      expect(missingCheckbox).toBeEnabled();
      // The rows stay where they were.
      expect(getSourceFileSizes()).toEqual([
        'Unavailable',
        '45 B',
        '25 B',
        '20 B',
      ]);
      expect(getSourceCodeSummaryLines()).toEqual([
        '1 file, 25 B uncompressed.',
      ]);
      await waitForEncoding();
    });

    it('downloads picked files from the browser on request', async () => {
      const { profile } = createPartlyDownloadedSourceCodeProfile();
      // The browser knows the second file as a JS source.
      profile.shared.sources.id[1] = 'ff6d24c3-b8f5-45cd-a7d3-b643b3292e41';
      const getJSSource = jest.fn(async () => 'void nsFoo::Bar() {}');
      const browserConnection = {
        getJSSource,
        querySymbolicationApi: async () => {
          throw new Error('No source for this address');
        },
      } as unknown as BrowserConnection;
      const {
        dispatch,
        getSourceTreeCheckbox,
        getSourceFileSizes,
        getSourceCodeSummaryLines,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      act(() => {
        dispatch(
          updateBrowserConnectionStatus({
            status: 'ESTABLISHED',
            browserConnection,
          })
        );
      });
      await openPublishPanel();
      enableSourceCode();

      // Only the file the browser can serve is shareable.
      const fetchableCheckbox = getSourceTreeCheckbox(OTHER_SOURCE_FILE);
      expect(fetchableCheckbox).toBeEnabled();
      expect(getSourceTreeCheckbox('opt/lib')).toBeDisabled();
      expect(getSourceFileSizes()).toEqual([
        'Unavailable',
        '25 B',
        '25 B',
        'From Firefox',
      ]);

      // Turning sharing on picked it along with the fetched file.
      expect(fetchableCheckbox).toBeChecked();
      expect(getSourceCodeSummaryLines()).toEqual([
        '2 files, at least 25 B uncompressed.',
        '1 file will be loaded when you upload.',
      ]);

      fireFullClick(screen.getByText('Load now'));
      await screen.findByText('20 B');
      expect(getJSSource).toHaveBeenCalledWith(
        'ff6d24c3-b8f5-45cd-a7d3-b643b3292e41'
      );
      expect(getSourceFileSizes()).toEqual([
        'Unavailable',
        '45 B',
        '25 B',
        '20 B',
      ]);
      expect(getSourceCodeSummaryLines()).toEqual([
        '2 files, 45 B uncompressed.',
      ]);
    });

    it('can leave out the picked files that are not loaded yet', async () => {
      const { profile } = createPartlyDownloadedSourceCodeProfile();
      profile.shared.sources.id[1] = 'ff6d24c3-b8f5-45cd-a7d3-b643b3292e41';
      const getJSSource = jest.fn(async () => 'void nsFoo::Bar() {}');
      const browserConnection = {
        getJSSource,
        querySymbolicationApi: async () => {
          throw new Error('No source for this address');
        },
      } as unknown as BrowserConnection;
      const {
        dispatch,
        getSourceTreeCheckbox,
        getSourceCodeSummaryLines,
        getCheckedSourcePreset,
        getPanelForm,
        resolveUpload,
        enableSourceCode,
        openPublishPanel,
        waitForEncoding,
      } = setupForPublish(profile);
      act(() => {
        dispatch(
          updateBrowserConnectionStatus({
            status: 'ESTABLISHED',
            browserConnection,
          })
        );
      });
      await openPublishPanel();
      enableSourceCode();
      expect(getSourceTreeCheckbox(OTHER_SOURCE_FILE)).toBeChecked();

      fireFullClick(screen.getByRole('button', { name: 'Leave out' }));
      expect(getSourceTreeCheckbox(LOCAL_SOURCE_FILE)).toBeChecked();
      expect(getSourceTreeCheckbox(OTHER_SOURCE_FILE)).not.toBeChecked();
      expect(getCheckedSourcePreset()).toBe('Custom');
      expect(getSourceCodeSummaryLines()).toEqual([
        '1 file, 25 B uncompressed.',
      ]);

      // Uploading doesn't load the file that was left out.
      await waitForEncoding();
      fireEvent.submit(getPanelForm());
      resolveUpload('SOME_HASH');
      await screen.findByText(/revert/i);
      expect(getJSSource).not.toHaveBeenCalled();
    });

    describe('saving with source files that are not loaded yet', function () {
      let clickDownloadLink: jest.SpyInstance | null = null;

      async function setupForSaving(getJSSource: () => Promise<string>) {
        const { profile } = createPartlyDownloadedSourceCodeProfile();
        profile.shared.sources.id[1] = 'ff6d24c3-b8f5-45cd-a7d3-b643b3292e41';
        const browserConnection = {
          getJSSource,
          querySymbolicationApi: async () => {
            throw new Error('No source for this address');
          },
        } as unknown as BrowserConnection;
        const setupResult = setupForPublish(profile);
        act(() => {
          setupResult.dispatch(
            updateBrowserConnectionStatus({
              status: 'ESTABLISHED',
              browserConnection,
            })
          );
        });
        await setupResult.openDownloadPanel();
        setupResult.enableSourceCode();
        await setupResult.waitForEncoding();
        // jsdom doesn't do downloads, so catch the click on the download link.
        clickDownloadLink = jest
          .spyOn(HTMLAnchorElement.prototype, 'click')
          .mockImplementation(() => {});
        return { ...setupResult, clickDownloadLink };
      }

      afterEach(function () {
        clickDownloadLink?.mockRestore();
        clickDownloadLink = null;
      });

      it('loads the picked files, then saves', async () => {
        const getJSSource = jest.fn(async () => 'void nsFoo::Bar() {}');
        const { getSourceCodeSummaryLines, clickDownloadLink } =
          await setupForSaving(getJSSource);
        expect(getSourceCodeSummaryLines()).toEqual([
          '2 files, at least 25 B uncompressed.',
          '1 file will be loaded when you save.',
        ]);

        fireFullClick(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(clickDownloadLink).toHaveBeenCalledTimes(1));
        expect(getJSSource).toHaveBeenCalledTimes(1);
        const downloadLink = clickDownloadLink.mock
          .contexts[0] as HTMLAnchorElement;
        expect(downloadLink.download).toMatch(/\.gz$/);
        expect(getSourceCodeSummaryLines()).toEqual([
          '2 files, 45 B uncompressed.',
        ]);
      });

      it('saves a picked file that finished loading in the source view', async () => {
        const source = 'void nsFoo::Bar() {}';
        const getJSSource = jest.fn(async () => source);
        const { dispatch, getState, waitForEncoding } =
          await setupForSaving(getJSSource);

        act(() => {
          dispatch(
            finishLoadingSourceCode(
              1,
              source,
              getSourceCodeCacheGeneration(getState())
            )
          );
        });
        await waitForEncoding();

        const encodingState = getSanitizedProfileEncodingState(
          getState(),
          'download',
          'jslb-gz'
        );
        if (encodingState.phase !== 'DONE') {
          throw new Error('Expected the profile to be encoded.');
        }
        // The Save link carries the blob encoded from this profile.
        expect(encodingState.sanitizedProfile.shared.sources.content).toContain(
          source
        );
        expect(getJSSource).not.toHaveBeenCalled();
      });

      it('loads the picked files, then saves as JSON', async () => {
        const getJSSource = jest.fn(async () => 'void nsFoo::Bar() {}');
        const { clickDownloadLink } = await setupForSaving(getJSSource);

        fireFullClick(
          screen.getByRole('button', { name: 'Save in another format' })
        );
        fireFullClick(
          await screen.findByRole('menuitem', { name: 'Save as JSON' })
        );
        await waitFor(() => expect(clickDownloadLink).toHaveBeenCalledTimes(1));
        expect(getJSSource).toHaveBeenCalledTimes(1);
        const downloadLink = clickDownloadLink.mock
          .contexts[0] as HTMLAnchorElement;
        expect(downloadLink.download).toMatch(/\.json\.gz$/);
      });

      it('starts the JSON encoding when files finish loading while the menu is open', async () => {
        let resolveSource: (source: string) => void = () => {};
        const getJSSource = jest.fn(
          () => new Promise<string>((resolve) => (resolveSource = resolve))
        );
        const { clickDownloadLink } = await setupForSaving(getJSSource);

        fireFullClick(screen.getByText('Load now'));
        fireFullClick(
          screen.getByRole('button', { name: 'Save in another format' })
        );
        // Let the menu run its delayed onShow before the files finish loading.
        await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
        act(() => resolveSource('void nsFoo::Bar() {}'));

        fireFullClick(
          await screen.findByRole('menuitem', { name: /^Save as JSON \(.+\)$/ })
        );
        expect(clickDownloadLink).toHaveBeenCalledTimes(1);
        expect(getJSSource).toHaveBeenCalledTimes(1);
      });

      it('saves the rest when a picked file cannot be loaded', async () => {
        const { getSourceCodeSummaryLines, clickDownloadLink } =
          await setupForSaving(async () => {
            throw new Error('No such source');
          });

        fireFullClick(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(clickDownloadLink).toHaveBeenCalledTimes(1));
        // The file that couldn't be loaded dropped out of the selection.
        expect(getSourceCodeSummaryLines()).toEqual([
          '1 file, 25 B uncompressed.',
        ]);
      });
    });

    it('waits for a running download before uploading', async () => {
      const { profile } = createPartlyDownloadedSourceCodeProfile();
      profile.shared.sources.id[1] = 'ff6d24c3-b8f5-45cd-a7d3-b643b3292e41';
      let resolveSource: (source: string) => void = () => {};
      const getJSSource = jest.fn(
        () => new Promise<string>((resolve) => (resolveSource = resolve))
      );
      const browserConnection = {
        getJSSource,
        querySymbolicationApi: async () => {
          throw new Error('No source for this address');
        },
      } as unknown as BrowserConnection;
      const {
        dispatch,
        getPanelForm,
        resolveUpload,
        enableSourceCode,
        openPublishPanel,
        waitForEncoding,
      } = setupForPublish(profile);
      act(() => {
        dispatch(
          updateBrowserConnectionStatus({
            status: 'ESTABLISHED',
            browserConnection,
          })
        );
      });
      await openPublishPanel();
      enableSourceCode();

      const uploadButton = screen.getByRole('button', { name: /Upload/ });
      fireFullClick(screen.getByText('Load now'));
      expect(uploadButton).toBeDisabled();

      act(() => resolveSource('void nsFoo::Bar() {}'));
      await screen.findByText('20 B');
      await waitForEncoding();
      expect(uploadButton).toBeEnabled();

      fireEvent.submit(getPanelForm());
      resolveUpload('SOME_HASH');
      await screen.findByText(/revert/i);
      // The upload found the file in hand and didn't ask for it again.
      expect(getJSSource).toHaveBeenCalledTimes(1);
    });

    it('disables the option until at least one file has been downloaded', async () => {
      const { profile } = createSourceCodeProfile();
      profile.shared.sources.content[0] = null;
      profile.shared.sources.content[1] = null;
      const { querySourceCodeCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();

      expect(querySourceCodeCheckbox()).toBeDisabled();
      expect(
        screen.getByTitle(
          /None of the source files in this profile can be included/
        )
      ).toBeInTheDocument();
    });

    it('warns about the distribution rights when uploading', async () => {
      const { profile } = createSourceCodeProfile();
      const { waitForEncoding, enableSourceCode, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();
      enableSourceCode();
      expect(
        screen.getByText(/Only include code you have the right to share/)
      ).toBeInTheDocument();
      await waitForEncoding();
    });

    it('does not bring up the distribution rights when saving to disk', async () => {
      const { profile } = createSourceCodeProfile();
      const { waitForEncoding, enableSourceCode, openDownloadPanel } =
        setupForPublish(profile);
      await openDownloadPanel();
      enableSourceCode();
      expect(
        screen.queryByText(/Only include code you have the right to share/)
      ).not.toBeInTheDocument();
      await waitForEncoding();
    });

    it('shows the size of every row in the file tree', async () => {
      const { profile } = createSourceCodeProfile();
      const {
        waitForEncoding,
        getSourceFileSizes,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      await openPublishPanel();
      enableSourceCode();

      // The directory row adds up its two files, 25 B and 20 B.
      expect(getSourceFileSizes()).toEqual(['45 B', '25 B', '20 B']);
      await waitForEncoding();
    });

    it('keeps the file tree open when every file is unchecked', async () => {
      const { profile } = createSourceCodeProfile();
      const {
        waitForEncoding,
        querySourceCodeCheckbox,
        getSourceTreeCheckbox,
        getSourceFileTreeLabels,
        getSourceCodeSummaryLines,
        getPublishButton,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      await openPublishPanel();
      enableSourceCode();

      // The option says whether anything is picked, and the tree stays open.
      fireFullClick(getSourceTreeCheckbox(LOCAL_SOURCE_FILE));
      fireFullClick(getSourceTreeCheckbox(OTHER_SOURCE_FILE));
      expect(querySourceCodeCheckbox()).not.toBeChecked();
      expect(getSourceFileTreeLabels()).not.toEqual([]);
      expect(getSourceCodeSummaryLines()).toEqual(['0 files.']);
      fireFullClick(getSourceTreeCheckbox(LOCAL_SOURCE_FILE));
      expect(querySourceCodeCheckbox()).toBeChecked();
      fireFullClick(getSourceTreeCheckbox(LOCAL_SOURCE_FILE));

      // With nothing picked, the section starts collapsed the next time.
      fireFullClick(getPublishButton());
      await waitForElementToBeRemoved(querySourceCodeCheckbox);
      await openPublishPanel();
      expect(querySourceCodeCheckbox()).not.toBeChecked();
      expect(getSourceFileTreeLabels()).toEqual([]);
      await waitForEncoding();
    });

    it('keeps the picked preset checked when another one selects the same files', async () => {
      // One thread, source view closed: "current file" picks nothing and
      // "selected threads" picks the same files as "all files".
      const { profile } = createSourceCodeProfile();
      const {
        waitForEncoding,
        getSourcePresetLabels,
        getCheckedSourcePreset,
        getSourcePresetOption,
        selectSourcePreset,
        getSourceTreeCheckbox,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      await openPublishPanel();
      enableSourceCode();
      expect(getSourcePresetLabels()).toEqual([
        'Current file',
        'Web code from the selected threads',
        'Files from the selected threads',
        'All files',
      ]);
      expect(getSourcePresetOption('Current file')).toBeDisabled();
      // The profile only has native files, so there's no web code either.
      expect(
        getSourcePresetOption('Web code from the selected threads')
      ).toBeDisabled();
      // Turning the option on starts from the narrowest preset.
      expect(getCheckedSourcePreset()).toBe('Files from the selected threads');

      selectSourcePreset('All files');
      expect(getCheckedSourcePreset()).toBe('All files');

      // Leaving out a file still offers a way back to all of them. "Custom"
      // is only listed while it applies.
      fireFullClick(getSourceTreeCheckbox(LOCAL_SOURCE_FILE));
      expect(getCheckedSourcePreset()).toBe('Custom');
      expect(getSourcePresetOption('Custom')).toBeDisabled();

      selectSourcePreset('All files');
      expect(getCheckedSourcePreset()).toBe('All files');
      await waitForEncoding();
    });

    it('offers a preset for the selected threads when it narrows things down', async () => {
      const { profile } = createTwoThreadSourceCodeProfile();
      const {
        waitForEncoding,
        getCheckedSourcePreset,
        getSourceCodeSummary,
        selectThread,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      // Thread 1 only runs code from one of the two files, so scoping to it is
      // a real narrowing. Thread 0 runs code from both, which would make the
      // preset the same as "All available files".
      selectThread(1);
      await openPublishPanel();
      enableSourceCode();

      // Turning the option on starts from the narrowest thing on offer, which
      // here is the selected thread's one file rather than both files.
      expect(getCheckedSourcePreset()).toBe('Files from the selected threads');
      expect(getSourceCodeSummary()).toBe('1 file, 20 B uncompressed.');
      await waitForEncoding();
    });

    it('starts from the file the source view is showing when there is one', async () => {
      const { profile } = createTwoThreadSourceCodeProfile();
      const {
        openSourceView,
        querySourceCodeCheckbox,
        getSourcePresetLabels,
        getCheckedSourcePreset,
        getSourceCodeSummary,
        selectThread,
        openPublishPanel,
      } = setupForPublish(profile);
      selectThread(1);
      openSourceView(0);
      await openPublishPanel();

      // Having a file open in the source view is enough to start out sharing
      // it, so the option is already on.
      expect(querySourceCodeCheckbox()).toBeChecked();
      expect(getSourcePresetLabels()).toEqual([
        'Current file',
        'Web code from the selected threads',
        'Files from the selected threads',
        'All files',
      ]);
      // The current file wins over the selected thread's files, which is the
      // narrower of the two.
      expect(getCheckedSourcePreset()).toBe('Current file');
      expect(getSourceCodeSummary()).toBe('1 file, 25 B uncompressed.');
    });

    it('keeps a late source download out of an unchecked upload', async () => {
      const { profile } = createPartlyDownloadedSourceCodeProfile();
      const source = 'void nsFoo::Bar() {}';
      const {
        dispatch,
        getState,
        openSourceView,
        openPublishPanel,
        querySourceCodeCheckbox,
        getPanelForm,
        resolveUpload,
      } = setupForPublish(profile);
      openSourceView(1);
      await openPublishPanel();
      expect(querySourceCodeCheckbox()).not.toBeChecked();

      act(() => {
        dispatch(
          finishLoadingSourceCode(
            1,
            source,
            getSourceCodeCacheGeneration(getState())
          )
        );
      });
      expect(querySourceCodeCheckbox()).not.toBeChecked();
      fireEvent.submit(getPanelForm());
      resolveUpload('SOME_HASH');
      await screen.findByText(/revert/i);
      expect(getProfile(getState()).shared.sources.content).not.toContain(
        source
      );
    });

    it('falls back to Custom once the tree no longer matches a preset', async () => {
      const { profile } = createTwoThreadSourceCodeProfile();
      const {
        waitForEncoding,
        selectSourcePreset,
        getCheckedSourcePreset,
        getSourceTreeCheckbox,
        selectThread,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      selectThread(1);
      await openPublishPanel();
      enableSourceCode();

      selectSourcePreset('All files');
      expect(getCheckedSourcePreset()).toBe('All files');

      // Dropping thread 1's file leaves a selection that no preset stands for.
      // Dropping the other one would land back on "Selected threads".
      fireFullClick(getSourceTreeCheckbox(OTHER_SOURCE_FILE));
      expect(getCheckedSourcePreset()).toBe('Custom');

      // Picking a preset again gets back out of the custom state.
      selectSourcePreset('All files');
      expect(getCheckedSourcePreset()).toBe('All files');
      await waitForEncoding();
    });

    it('does not list files that anyone can download', async () => {
      const PUBLIC_FILE =
        'hg:hg.mozilla.org/mozilla-central:widget/cocoa/nsAppShell.mm:997f00815e6bc28806b75448c8829f0259d2cb28';
      const { profile } = getProfileFromTextSamples(`
        A[file:${LOCAL_SOURCE_FILE}]
        B[file:${PUBLIC_FILE}]
      `);
      profile.shared.sources.content[0] = 'void nsDocument::Foo() {}';

      const {
        waitForEncoding,
        getSourceFileTreeLabels,
        enableSourceCode,
        openPublishPanel,
      } = setupForPublish(profile);
      await openPublishPanel();
      enableSourceCode();

      // Anyone who opens the profile can load nsAppShell.mm from
      // hg.mozilla.org, so it isn't offered.
      expect(getSourceFileTreeLabels()).toEqual([
        'home/user/moz/dom/base/nsDocument.cpp',
      ]);
      await waitForEncoding();
    });

    it('does not offer the option when every file can be downloaded by anyone', async () => {
      const { profile } = getProfileFromTextSamples(
        'A[file:hg:hg.mozilla.org/mozilla-central:widget/cocoa/nsAppShell.mm:997f00815e6bc28806b75448c8829f0259d2cb28]'
      );
      const { querySourceCodeCheckbox, openPublishPanel } =
        setupForPublish(profile);
      await openPublishPanel();
      expect(querySourceCodeCheckbox()).not.toBeInTheDocument();
    });

    it('can publish and revert', async () => {
      const { openPublishPanel, getPanelForm, resolveUpload, getState } =
        setupForPublish();
      await openPublishPanel();
      fireEvent.submit(getPanelForm());
      resolveUpload('SOME_HASH');

      const revertButton = await screen.findByText(/revert/i);
      expect(getDataSource(getState())).toBe('public');
      expect(getHash(getState())).toBe('SOME_HASH');
      expect(document.body).toMatchSnapshot();

      fireFullClick(revertButton);
      await waitForElementToBeRemoved(revertButton);

      expect(getDataSource(getState())).toBe('from-browser');
      expect(getHash(getState())).toBe('');
    });

    it('can publish, cancel, and then publish again', async () => {
      const {
        getPanel,
        getPublishButton,
        findPublishButton,
        getCancelButton,
        getPanelForm,
        openPublishPanel,
      } = setupForPublish();
      await openPublishPanel();
      fireEvent.submit(getPanelForm());

      // These shouldn't exist anymore.
      expect(() => getPanel()).toThrow();
      expect(() => getPublishButton()).toThrow();

      fireFullClick(getCancelButton());

      // This might be asynchronous, depending on the underlying code.
      expect(await findPublishButton()).toBeTruthy();
    });

    it('matches the snapshot for an upload error', async () => {
      const { getPanel, getPanelForm, rejectUpload, openPublishPanel } =
        setupForPublish();

      await openPublishPanel();
      fireEvent.submit(getPanelForm());
      rejectUpload('This is a mock error');

      // Wait until the error button is visible.
      const errorButton = await screen.findByText('Error uploading');

      // Now click the error button, and get a snapshot of the panel.
      fireFullClick(errorButton);
      await screen.findByText(/something went wrong/);
      expect(getPanel()).toMatchSnapshot();
    });

    it('matches the snapshot for a compression error', async () => {
      const { compress } = require('firefox-profiler/utils/gz');
      compress.mockRejectedValue(new Error('Compression error'));
      jest.spyOn(console, 'error').mockImplementation(() => {});
      const { getPanel, openPublishPanel } = setupForPublish();

      await openPublishPanel();
      expect(
        await screen.findByText(/Error while compressing/)
      ).toBeInTheDocument();
      expect(console.error).toHaveBeenCalledWith(
        'Error while compressing the profile data',
        expect.any(Error)
      );
      expect(getPanel()).toMatchSnapshot();
    });

    it('saves the profile as JSON from the menu next to Save', async () => {
      const { openDownloadPanel, waitForEncoding, getState } =
        setupForPublish();
      await openDownloadPanel();
      await waitForEncoding();
      const clickDownloadLink = jest
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => {});

      // The JSON encoding only starts once the menu is open.
      expect(
        getSanitizedProfileEncodingState(getState(), 'download', 'json-gz')
          .phase
      ).toBe('INITIAL');
      fireFullClick(
        screen.getByRole('button', { name: 'Save in another format' })
      );
      fireFullClick(
        await screen.findByRole('menuitem', { name: /^Save as JSON \(.+\)$/ })
      );

      expect(clickDownloadLink).toHaveBeenCalledTimes(1);
      const downloadLink = clickDownloadLink.mock
        .contexts[0] as HTMLAnchorElement;
      expect(downloadLink.download).toMatch(/ profile\.json\.gz$/);
      clickDownloadLink.mockRestore();
    });

    it('only encodes JSON again once the menu reopens', async () => {
      const { openDownloadPanel, waitForEncoding, getState } =
        setupForPublish();
      await openDownloadPanel();
      await waitForEncoding();
      const arrowButton = screen.getByRole('button', {
        name: 'Save in another format',
      });
      const getJsonState = () =>
        getSanitizedProfileEncodingState(getState(), 'download', 'json-gz');

      fireFullClick(arrowButton);
      await screen.findByRole('menuitem', { name: /^Save as JSON \(.+\)$/ });
      fireFullClick(arrowButton);
      const firstJsonState = getJsonState();

      fireFullClick(
        screen.getByRole('checkbox', { name: /Include hidden threads/ })
      );
      await waitForEncoding();
      expect(getJsonState()).toBe(firstJsonState);

      fireFullClick(arrowButton);
      await screen.findByRole('menuitem', { name: /^Save as JSON \(.+\)$/ });
      expect(getJsonState()).not.toBe(firstJsonState);
    });

    it('reopens the save formats menu from the keyboard after closing it with the mouse', async () => {
      const { openDownloadPanel, waitForEncoding } = setupForPublish();
      await openDownloadPanel();
      await waitForEncoding();
      const arrowButton = screen.getByRole('button', {
        name: 'Save in another format',
      });

      fireFullClick(arrowButton);
      expect(arrowButton).toHaveAttribute('aria-expanded', 'true');
      fireFullClick(arrowButton);
      expect(arrowButton).toHaveAttribute('aria-expanded', 'false');

      // Enter and Space click the button without a mousedown.
      fireEvent.click(arrowButton);
      expect(arrowButton).toHaveAttribute('aria-expanded', 'true');
    });

    it('keeps Save available and its options editable while uploading', async () => {
      const { openPublishPanel, getPanelForm, openDownloadPanel } =
        setupForPublish();
      await openPublishPanel();
      fireEvent.submit(getPanelForm());

      // The Save button stays in the toolbar while the upload is running, and
      // its options stay editable, because the upload doesn't use them.
      await openDownloadPanel();
      expect(
        screen.getByRole('checkbox', { name: /Include hidden threads/ })
      ).toBeEnabled();
    });
  });

  describe('<MetaInfoPanel>', function () {
    async function setupForMetaInfoPanel(profile: Profile) {
      jest.spyOn(Date.prototype, 'toLocaleString').mockImplementation(function (
        this: Date
      ) {
        return 'toLocaleString ' + this.toUTCString();
      });

      const store = blankStore();

      // Note that we dispatch this action directly instead of using viewProfile
      // or loadProfile because we want to control tightly how symbolication is
      // started in these tests.
      await store.dispatch(loadProfile(profile, { skipSymbolication: true }));

      const setupResult = setup(store);

      async function displayMetaInfoPanel() {
        fireFullClick(screen.getByText('Profile Info'));
        await screen.findByText('Profile Information');
      }

      function getMetaInfoPanel() {
        return document.querySelector('.metaInfoPanel');
      }

      return {
        ...setupResult,
        getMetaInfoPanel,
        displayMetaInfoPanel,
      };
    }

    it('matches the snapshot', async () => {
      // Using gecko profile because it has metadata and profilerOverhead data in it.
      const profile = processGeckoProfile(createGeckoProfile());
      profile.meta.configuration = {
        features: ['js', 'threads'],
        threads: ['GeckoMain', 'DOM Worker'],
        // The capacity is expressed in entries, where 1 entry == 8 bytes.
        // 128M entries is 1GB.
        capacity: 128 * 1024 * 1024,
        duration: 20,
      };

      const { displayMetaInfoPanel, getMetaInfoPanel } =
        await setupForMetaInfoPanel(profile);
      await displayMetaInfoPanel();
      const renderedCapacity = ensureExists(
        screen.getByText(/Buffer capacity/).nextSibling
      );

      /* `renderedCapacity` is a text code, so toHaveTextContent would hit
       * https://github.com/testing-library/jest-dom/issues/306 */
      // oxlint-disable-next-line jest-dom/prefer-to-have-text-content
      expect(renderedCapacity.textContent).toBe('1GB');
      expect(getMetaInfoPanel()).toMatchSnapshot();
    });

    it('matches the snapshot with device information', async () => {
      // Using gecko profile because it has metadata and profilerOverhead data in it.
      const profile = processGeckoProfile(createGeckoProfile());
      profile.meta.device = 'Android Device';

      const { displayMetaInfoPanel, getMetaInfoPanel } =
        await setupForMetaInfoPanel(profile);
      await displayMetaInfoPanel();

      const renderedDevice = ensureExists(
        screen.getByText(/Device:/).nextSibling
      );

      /* `renderedDevice` is a text code, so toHaveTextContent would hit
       * https://github.com/testing-library/jest-dom/issues/306 */
      // oxlint-disable-next-line jest-dom/prefer-to-have-text-content
      expect(renderedDevice.textContent).toBe('Android Device');
      expect(getMetaInfoPanel()).toMatchSnapshot();
    });

    it('matches the snapshot with uptime', async () => {
      // Using gecko profile because it has metadata and profilerOverhead data in it.
      const profile = processGeckoProfile(createGeckoProfile());
      // The profiler was started 500ms after the parent process.
      profile.meta.profilingStartTime = 500;

      const { displayMetaInfoPanel, getMetaInfoPanel } =
        await setupForMetaInfoPanel(profile);
      await displayMetaInfoPanel();

      const uptime = ensureExists(screen.getByText(/Uptime:/).nextSibling);
      expect(uptime).toHaveTextContent('500ms');
      expect(getMetaInfoPanel()).toMatchSnapshot();
    });

    it('with no statistics object should not make the app crash', async () => {
      // Using gecko profile because it has metadata and profilerOverhead data in it.
      const profile = processGeckoProfile(createGeckoProfile());
      // We are removing statistics objects from all overhead objects to test
      // the robustness of our handling code.
      if (profile.profilerOverhead) {
        for (const overhead of profile.profilerOverhead) {
          delete overhead.statistics;
        }
      }

      const { displayMetaInfoPanel, getMetaInfoPanel } =
        await setupForMetaInfoPanel(profile);
      await displayMetaInfoPanel();
      expect(getMetaInfoPanel()).toMatchSnapshot();
    });

    it('with no extra info there is no more info button', async () => {
      const { profile } = getProfileFromTextSamples('A');
      const { displayMetaInfoPanel } = await setupForMetaInfoPanel(profile);
      await displayMetaInfoPanel();

      expect(screen.queryByText('Show more')).not.toBeInTheDocument();
    });

    it('with more extra info, opens more info section if clicked', async () => {
      const { profile } = getProfileFromTextSamples('A');
      profile.meta.extra = [
        {
          label: 'CPU',
          entries: [
            {
              label: 'CPU 1',
              format: 'string',
              value: 'Intel(R) Core(TM) i7-7700HQ CPU @ 2.80GHz',
            },
          ],
        },
        {
          label: 'Memory',
          entries: [],
        },
        {
          label: 'Hard Drives',
          entries: [
            {
              label: 'SSD',
              format: 'string',
              value: 'Samsung SSD 850 EVO 500GB',
            },
            {
              label: 'HDD',
              format: 'string',
              value: 'Seagate ST1000LM035-1RK172',
            },
          ],
        },
      ];

      const { displayMetaInfoPanel } = await setupForMetaInfoPanel(profile);
      await displayMetaInfoPanel();

      const summary = screen.getByText('Show more');
      fireFullClick(summary);
      const moreInfoPart = document.querySelector('.moreInfoPart');
      expect(moreInfoPart).toMatchSnapshot();
    });

    it('Does display a link for the build if there is a URL', async () => {
      const { profile } = getProfileFromTextSamples('A');
      profile.meta.sourceURL =
        'https://hg.mozilla.org/mozilla-central/rev/6be6a06991d7a2123d4b51f4ce384c6bce92f859';
      const buildID = '20250402094810';
      profile.meta.appBuildID = buildID;

      const unserializedProfile =
        await unserializeProfileOfArbitraryFormat(profile);
      const { displayMetaInfoPanel } =
        await setupForMetaInfoPanel(unserializedProfile);
      await displayMetaInfoPanel();

      const buildIdElement = ensureExists(
        screen.getByText(/Build ID:/).nextSibling
      );
      expect(buildIdElement).toBeInstanceOf(HTMLAnchorElement);
      expect(buildIdElement).toHaveTextContent(buildID);
      expect((buildIdElement as any).href).toBe(profile.meta.sourceURL);
    });

    it('does not display a link for the build ID if there is no URL', async () => {
      const { profile } = getProfileFromTextSamples('A');
      profile.meta.sourceURL = 'unknown';
      const buildID = '20250402094810';
      profile.meta.appBuildID = buildID;
      const unserializedProfile =
        await unserializeProfileOfArbitraryFormat(profile);
      const { displayMetaInfoPanel } =
        await setupForMetaInfoPanel(unserializedProfile);
      await displayMetaInfoPanel();

      const buildIdElement = ensureExists(
        screen.getByText(/Build ID:/).nextSibling
      );
      expect(buildIdElement).toBeInstanceOf(Text);
      expect(buildIdElement).toHaveTextContent(buildID);
    });

    describe('deleting a profile', () => {
      const FAKE_HASH = 'FAKE_HASH';
      const FAKE_PROFILE_DATA = {
        profileToken: FAKE_HASH,
        jwtToken: null,
        publishedDate: new Date('4 Jul 2020 13:00 GMT'),
        name: 'PROFILE',
        preset: null,
        meta: {
          product: 'Firefox',
          platform: 'Macintosh',
          toolkit: 'cocoa',
          misc: 'rv:62.0',
          oscpu: 'Intel Mac OS X 10.12',
        },
        urlPath: '/public/MACOSX/marker-chart/',
        publishedRange: { start: 2000, end: 40000 },
      };

      async function addUploadedProfileInformation(
        uploadedProfileInformationOverrides: Partial<UploadedProfileInformation> = {}
      ) {
        const uploadedProfileInformation = {
          ...FAKE_PROFILE_DATA,
          ...uploadedProfileInformationOverrides,
        };
        await persistUploadedProfileInformationToDb(uploadedProfileInformation);
      }

      async function setupForDeletion() {
        const { profile } = createSimpleProfile();
        const setupResult = await setupForMetaInfoPanel(profile);
        const { navigateToHash, displayMetaInfoPanel } = setupResult;
        navigateToHash(FAKE_HASH);
        await displayMetaInfoPanel();

        return setupResult;
      }

      test('does not display the delete button if the profile is public but without uploaded data', async () => {
        const { getMetaInfoPanel } = await setupForDeletion();
        // We wait a bit using the "find" flavor of the queries because this is
        // reached asynchronously.
        await expect(screen.findByText('Uploaded:')).rejects.toThrow();
        expect(screen.queryByText('Delete')).not.toBeInTheDocument();
        expect(getMetaInfoPanel()).toMatchSnapshot();
      });

      test('displays the delete button if we have the uploaded data but no JWT token', async () => {
        await addUploadedProfileInformation();
        const { getMetaInfoPanel } = await setupForDeletion();
        expect(await screen.findByText('Uploaded:')).toBeInTheDocument();
        expect(screen.getByText('Delete')).toBeDisabled();
        expect(getMetaInfoPanel()).toMatchSnapshot();
      });

      test('displays the delete button if we have the uploaded data and some JWT token', async () => {
        await addUploadedProfileInformation({ jwtToken: 'FAKE_TOKEN' });
        const { getMetaInfoPanel } = await setupForDeletion();
        expect(await screen.findByText('Uploaded:')).toBeInTheDocument();
        expect(screen.getByText('Delete')).toBeEnabled();
        expect(getMetaInfoPanel()).toMatchSnapshot();
      });

      test('clicking on the button shows the confirmation', async () => {
        await addUploadedProfileInformation({ jwtToken: 'FAKE_TOKEN' });
        const { getMetaInfoPanel } = await setupForDeletion();
        fireFullClick(await screen.findByText('Delete'));
        expect(screen.getByText(/are you sure/i)).toBeEnabled();
        expect(screen.getByText('Cancel')).toBeInTheDocument();
        expect(screen.getByText('Delete')).toBeInTheDocument();
        expect(getMetaInfoPanel()).toMatchSnapshot();
      });

      test('clicking on the "cancel" button will move back to the profile information', async () => {
        await addUploadedProfileInformation({ jwtToken: 'FAKE_TOKEN' });
        await setupForDeletion();
        fireFullClick(await screen.findByText('Delete'));

        // Canceling should move back to the previous
        fireFullClick(screen.getByText('Cancel'));

        // We're back at the profile information panel.
        expect(screen.getByText('Profile Information')).toBeInTheDocument();
      });

      test('dismissing the panel will move back to the profile information when opened again', async () => {
        await addUploadedProfileInformation({ jwtToken: 'FAKE_TOKEN' });
        const { displayMetaInfoPanel, waitForPanelToBeRemoved } =
          await setupForDeletion();
        fireFullClick(await screen.findByText('Delete'));

        // Dismissing by clicking elsewhere
        fireFullClick(ensureExists(document.body));
        await waitForPanelToBeRemoved();

        // We're back at the profile information panel if we open the panel again.
        await displayMetaInfoPanel();
        expect(screen.getByText('Profile Information')).toBeInTheDocument();
      });

      test('confirming the delete should delete on the server and in the db', async () => {
        await addUploadedProfileInformation({ jwtToken: 'FAKE_TOKEN' });
        const {
          getMetaInfoPanel,
          displayMetaInfoPanel,
          waitForPanelToBeRemoved,
        } = await setupForDeletion();
        fireFullClick(await screen.findByText('Delete'));
        fireFullClick(screen.getByText('Delete'));
        await screen.findByText(/successfully/i);
        // This has been deleted from the server.
        expect(deleteProfileOnServer).toHaveBeenCalledWith({
          profileToken: FAKE_HASH,
          jwtToken: 'FAKE_TOKEN',
        });
        // This has been deleted from the DB.
        expect(await retrieveUploadedProfileInformationFromDb(FAKE_HASH)).toBe(
          null
        );
        expect(getMetaInfoPanel()).toMatchSnapshot();

        // Dismissing the metainfo panel and displaying it again should show the
        // initial panel now.
        fireFullClick(ensureExists(document.body));
        await waitForPanelToBeRemoved();
        await displayMetaInfoPanel();
        expect(screen.getByText('Profile Information')).toBeInTheDocument();
        expect(screen.queryByText('Uploaded:')).not.toBeInTheDocument();
      });
    });

    describe('symbolication', function () {
      type SymbolicationTestConfig = Readonly<{
        symbolicated: boolean;
      }>;

      async function setupSymbolicationTest(config: SymbolicationTestConfig) {
        const { profile } = getProfileFromTextSamples('A');
        profile.meta.symbolicated = config.symbolicated;

        const setupResult = await setupForMetaInfoPanel(profile);
        await setupResult.displayMetaInfoPanel();
        return setupResult;
      }

      it('handles successfully symbolicated profiles', async () => {
        await setupSymbolicationTest({ symbolicated: true });

        expect(screen.getByText('Profile is symbolicated')).toBeInTheDocument();
        fireFullClick(screen.getByText('Re-symbolicate profile'));

        expect(symbolicateProfile).toHaveBeenCalled();
        expect(
          screen.getByText('Attempting to re-symbolicate profile')
        ).toBeInTheDocument();
        // No symbolicate button is available.
        expect(
          screen.queryByText('Symbolicate profile')
        ).not.toBeInTheDocument();
        expect(
          screen.queryByText('Re-symbolicate profile')
        ).not.toBeInTheDocument();

        // After a while, we get a result
        expect(
          await screen.findByText('Profile is symbolicated')
        ).toBeInTheDocument();
        expect(screen.getByText('Re-symbolicate profile')).toBeInTheDocument();
      });

      it('handles the contradictory state of non-symbolicated profiles that are done', async () => {
        await setupSymbolicationTest({ symbolicated: false });

        expect(
          screen.getByText('Profile is not symbolicated')
        ).toBeInTheDocument();
        fireFullClick(screen.getByText('Symbolicate profile'));
        expect(symbolicateProfile).toHaveBeenCalled();

        expect(
          screen.getByText('Currently symbolicating profile')
        ).toBeInTheDocument();
        // No symbolicate button is available.
        expect(
          screen.queryByText('Symbolicate profile')
        ).not.toBeInTheDocument();
        expect(
          screen.queryByText('Re-symbolicate profile')
        ).not.toBeInTheDocument();

        // After a while, we get a result
        expect(
          await screen.findByText('Profile is symbolicated')
        ).toBeInTheDocument();
        expect(screen.getByText('Re-symbolicate profile')).toBeInTheDocument();
      });
    });
  });
});
