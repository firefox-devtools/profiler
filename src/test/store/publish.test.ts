/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  attemptToPublish,
  publishPanelOpened,
  encodeSanitizedProfile,
  resetUploadState,
  updateSharingOption,
  updateSourceFilesToShare,
  fetchSourceFilesToShare,
  cancelSourceCodeFetch,
  turnOnSourceCodeSharing,
  includeExcludedSourceCode,
  revertToPrePublishedState,
} from '../../actions/publish';
import {
  changeSelectedTab,
  updateBrowserConnectionStatus,
  updateUrlState,
} from '../../actions/app';
import type { BrowserConnection } from 'firefox-profiler/app-logic/browser-connection';
import { finishLoadingSourceCode } from '../../actions/code';
import {
  viewProfileFromPathInZipFile,
  returnToZipFileList,
} from '../../actions/zipped-profiles';
import {
  getAbortFunction,
  getCheckedSharingOptions,
  getRemoveProfileInformation,
  getSanitizedProfile,
  getSanitizedProfileEncodingState,
  getCurrentSanitizedProfileEncodingState,
  getSourceFilesToShare,
  getSourceFilesToFetch,
  getSourceCodeSharingFiles,
  getHasSourceCodeToShare,
  getSourceCodeSharingStats,
  getSourceCodeFetchState,
  getActiveSourceSharingPreset,
  getSourceFilesForSelectedThreads,
  getSourceFilesForPresets,
  getUploadPhase,
  getUploadError,
  getUploadProgress,
  getUploadProgressString,
  getUploadGeneration,
} from '../../selectors/publish';
import { OFFERED_SOURCE_SHARING_PRESETS } from 'firefox-profiler/profile-logic/source-sharing';
import {
  getUrlState,
  getAllCommittedRanges,
  getSelectedTab,
  getDataSource,
  getProfileNameWithDefault,
  getPathInZipFileFromUrl,
  getHash,
  getTransformStack,
  getHiddenGlobalTracks,
  getSourceViewSourceIndex,
} from '../../selectors/url-state';
import {
  getSourceCodeCache,
  getSourceCodeCacheGeneration,
  getSourceViewCode,
} from '../../selectors/code';
import {
  getHasPreferenceMarkers,
  getHasJSTracingArgumentValues,
  getGlobalTracks,
  getProfile,
} from '../../selectors/profile';
import { urlFromState } from '../../app-logic/url-handling';
import { getHasZipFile } from '../../selectors/zipped-profiles';
import {
  getProfileFromTextSamples,
  addCompositorScreenshotSchemaIfNeeded,
  addRawMarkersToThread,
  makeCompositorScreenshot,
} from '../fixtures/profiles/processed-profile';
import {
  getProfileWithFakeGlobalTrack,
  getHumanReadableTracks,
} from '../fixtures/profiles/tracks';
import { storeWithProfile } from '../fixtures/stores';
import { ensureExists } from '../../utils/types';
import { waitUntilData, waitUntilState, formatTree } from '../fixtures/utils';
import { storeWithZipFile } from '../fixtures/profiles/zip-file';
import { selectedThreadSelectors } from '../../selectors/per-thread';
import {
  addTransformToStack,
  hideGlobalTrack,
  commitRange,
  updateBottomBoxContentsAndMaybeOpen,
  closeBottomBox,
  changeSelectedThreads,
} from '../../actions/profile-view';
import { changeTabFilter, loadProfile } from '../../actions/receive-profile';

import {
  retrieveUploadedProfileInformationFromDb,
  listAllUploadedProfileInformationFromDb,
} from 'firefox-profiler/app-logic/uploaded-profiles-db';

import type {
  IndexIntoSourceTable,
  Profile,
  SharingMode,
  State,
  Store,
  UploadPhase,
} from 'firefox-profiler/types';

import { unserializeProfileOfArbitraryFormat } from 'firefox-profiler/profile-logic/process-profile';
import { decompress } from 'firefox-profiler/utils/gz';

// jsdom's Blob has no arrayBuffer(), so go through a FileReader.
function readBlob(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

import { autoMockIndexedDB } from 'firefox-profiler/test/fixtures/mocks/indexeddb';
autoMockIndexedDB();

// We mock profile-store but we want the real error, so that we can simulate it.
import { uploadBinaryProfileData } from '../../profile-logic/profile-store';
jest.mock('../../profile-logic/profile-store');
const { UploadAbortedError } = jest.requireActual(
  '../../profile-logic/profile-store'
);

function offeredPresets(state: State) {
  const filesForPresets = getSourceFilesForPresets(state, 'upload');
  return OFFERED_SOURCE_SHARING_PRESETS.filter(
    (preset) => filesForPresets[preset].size > 0
  );
}

function openSourceView(sourceIndex: IndexIntoSourceTable) {
  return updateBottomBoxContentsAndMaybeOpen('calltree', {
    sourceIndex,
    nativeSymbols: [],
    initialNativeSymbol: null,
    highlightedLineNumber: null,
    highlightedInstructionAddress: null,
  });
}

describe('getCheckedSharingOptions', function () {
  describe('default filtering by channel', function () {
    const isFiltering = {
      includeExtension: false,
      includeArgumentValues: false,
      includeFullTimeRange: false,
      includeHiddenThreads: false,
      includeAllTabs: false,
      includeScreenshots: false,
      includeUrls: false,
      includePreferenceValues: false,
      includePrivateBrowsingData: false,
    };
    const isNotFiltering = {
      includeExtension: true,
      includeArgumentValues: false,
      includeFullTimeRange: true,
      includeHiddenThreads: true,
      includeAllTabs: true,
      includeScreenshots: true,
      includeUrls: true,
      includePreferenceValues: true,
      includePrivateBrowsingData: false,
    };
    function getDefaultsWith(updateChannel: string) {
      const { profile } = getProfileFromTextSamples('A');
      profile.meta.updateChannel = updateChannel;
      const { getState } = storeWithProfile(profile);
      return getCheckedSharingOptions(getState(), 'upload');
    }

    it('does not filter with nightly', function () {
      expect(getDefaultsWith('nightly')).toEqual(isNotFiltering);
    });

    it('does not filter with nightly-try', function () {
      expect(getDefaultsWith('nightly-try')).toEqual(isNotFiltering);
    });

    it('does not filter with default', function () {
      expect(getDefaultsWith('default')).toEqual(isNotFiltering);
    });

    it('does not filter local builds', function () {
      expect(getDefaultsWith('nightly-autoland')).toEqual(isNotFiltering);
    });

    it('does filter with beta', function () {
      expect(getDefaultsWith('beta')).toEqual(isFiltering);
    });

    it('does filter with release', function () {
      expect(getDefaultsWith('release')).toEqual(isFiltering);
    });

    it('does filter with esr', function () {
      expect(getDefaultsWith('esr')).toEqual(isFiltering);
    });
  });

  describe('updateSharingOption', function () {
    it('can update options', function () {
      const { profile } = getProfileFromTextSamples('A');
      // This will cause the profile to be sanitized by default when uploading.
      profile.meta.updateChannel = 'release';

      const { getState, dispatch } = storeWithProfile(profile);
      expect(getCheckedSharingOptions(getState(), 'upload')).toMatchObject({
        includeHiddenThreads: false,
      });

      dispatch(updateSharingOption('upload', 'includeHiddenThreads', true));

      expect(getCheckedSharingOptions(getState(), 'upload')).toMatchObject({
        includeHiddenThreads: true,
      });

      dispatch(updateSharingOption('upload', 'includeHiddenThreads', false));

      expect(getCheckedSharingOptions(getState(), 'upload')).toMatchObject({
        includeHiddenThreads: false,
      });
    });

    it('keeps the download and upload options independent', function () {
      const { profile } = getProfileFromTextSamples('A');
      profile.meta.updateChannel = 'nightly';
      const { getState, dispatch } = storeWithProfile(profile);

      dispatch(updateSharingOption('download', 'includeHiddenThreads', false));

      expect(
        getCheckedSharingOptions(getState(), 'download').includeHiddenThreads
      ).toBe(false);
      expect(
        getCheckedSharingOptions(getState(), 'upload').includeHiddenThreads
      ).toBe(true);
    });
  });
});

describe('encodeSanitizedProfile', function () {
  it('reuses the in-flight encoding instead of compressing the same profile twice', async function () {
    const { profile } = getProfileFromTextSamples('A');
    const { dispatch } = storeWithProfile(profile);

    const first = dispatch(encodeSanitizedProfile('upload', 'jslb-gz'));
    const second = dispatch(encodeSanitizedProfile('upload', 'jslb-gz'));

    expect(second).toBe(first);
    await first;
  });

  it('keeps a separate encoding per sharing mode', async function () {
    const { profile } = getProfileFromTextSamples('A');
    const { dispatch } = storeWithProfile(profile);

    const download = dispatch(encodeSanitizedProfile('download', 'jslb-gz'));
    const upload = dispatch(encodeSanitizedProfile('upload', 'jslb-gz'));
    expect(upload).not.toBe(download);

    // Reopening a panel reuses its own encoding instead of starting another.
    expect(dispatch(encodeSanitizedProfile('download', 'jslb-gz'))).toBe(
      download
    );
    expect(dispatch(encodeSanitizedProfile('upload', 'jslb-gz'))).toBe(upload);

    await Promise.all([download, upload]);
  });

  it("never gives a sharing mode the other mode's encoded profile", async function () {
    const { profile } = getProfileFromTextSamples('A');
    profile.pages = [
      {
        tabID: 1,
        innerWindowID: 1,
        url: 'https://example.com/private-page',
        embedderInnerWindowID: 0,
      },
    ];
    const { dispatch, getState } = storeWithProfile(profile);

    dispatch(updateSharingOption('upload', 'includeUrls', true));
    await dispatch(encodeSanitizedProfile('upload', 'jslb-gz'));
    expect(
      getSanitizedProfileEncodingState(getState(), 'upload', 'jslb-gz').phase
    ).toBe('DONE');
    expect(
      getSanitizedProfileEncodingState(getState(), 'download', 'jslb-gz').phase
    ).toBe('INITIAL');

    await dispatch(encodeSanitizedProfile('download', 'jslb-gz'));
    const getEncodedBlob = (mode: SharingMode) => {
      const encodingState = getSanitizedProfileEncodingState(
        getState(),
        mode,
        'jslb-gz'
      );
      if (encodingState.phase !== 'DONE') {
        throw new Error(`Expected the ${mode} encoding to be DONE.`);
      }
      return encodingState.profileData;
    };
    expect(getEncodedBlob('download')).not.toBe(getEncodedBlob('upload'));
  });

  it('encodes the json format as gzipped JSON', async function () {
    const { profile } = getProfileFromTextSamples('A');
    const { dispatch } = storeWithProfile(profile);

    const result = await dispatch(
      encodeSanitizedProfile('download', 'json-gz')
    );
    if (result.type !== 'SUCCESS') {
      throw new Error('Expected the encoding to succeed.');
    }
    const bytes = await decompress(
      new Uint8Array(await readBlob(result.profileData))
    );
    const json = JSON.parse(new TextDecoder().decode(bytes));
    expect(json.meta.version).toBe(profile.meta.version);
  });

  it('treats a JSON encoding of an earlier sanitized profile as not started', async function () {
    const { profile } = getProfileFromTextSamples('A');
    profile.pages = [
      {
        tabID: 1,
        innerWindowID: 1,
        url: 'https://example.com/private-page',
        embedderInnerWindowID: 0,
      },
    ];
    const { dispatch, getState } = storeWithProfile(profile);
    const getJsonState = () =>
      getCurrentSanitizedProfileEncodingState(
        getState(),
        'download',
        'json-gz'
      );

    await dispatch(encodeSanitizedProfile('download', 'json-gz'));
    expect(getJsonState().phase).toBe('DONE');

    const { includeUrls } = getCheckedSharingOptions(getState(), 'download');
    dispatch(updateSharingOption('download', 'includeUrls', !includeUrls));
    expect(getJsonState().phase).toBe('INITIAL');
    expect(
      getSanitizedProfileEncodingState(getState(), 'download', 'json-gz').phase
    ).toBe('DONE');
  });
});

describe('getRemoveProfileInformation', function () {
  it('should bail out early when there is no preference marker in the profile', function () {
    const { getState, dispatch } = storeWithProfile();
    // Checking to see that we don't have Preference markers.
    expect(getHasPreferenceMarkers(getState())).toEqual(false);

    // Setting includePreferenceValues option to false
    dispatch(updateSharingOption('upload', 'includePreferenceValues', false));
    expect(
      getCheckedSharingOptions(getState(), 'upload').includePreferenceValues
    ).toEqual(false);

    const removeProfileInformation = getRemoveProfileInformation(
      getState(),
      'upload'
    );
    // It should return early with null value.
    expect(removeProfileInformation).toEqual(null);
  });

  it('should remove child threads of fake main threads', function () {
    const profile = getProfileWithFakeGlobalTrack();
    const { getState, dispatch } = storeWithProfile(profile);

    // Check the initial state
    expect(getHumanReadableTracks(getState())).toEqual([
      'show [process]',
      '  - show [thread Thread <0>] SELECTED',
      '  - show [thread Thread <1>]',
      'show [process]',
      '  - show [thread Thread <2>]',
      '  - show [thread Thread <3>]',
    ]);

    expect(getRemoveProfileInformation(getState(), 'upload')).toBe(null);

    // Hide the second process
    dispatch(hideGlobalTrack(1));

    // Is it the right state?
    // The second global track is hidden but not its children -- note that
    // they're still hidden in the UI but not in the state: they still need to
    // be sanitized out!
    expect(getHumanReadableTracks(getState())).toEqual([
      'show [process]',
      '  - show [thread Thread <0>] SELECTED',
      '  - show [thread Thread <1>]',
      'hide [process]',
      '  - show [thread Thread <2>]',
      '  - show [thread Thread <3>]',
    ]);

    // Change the preference to remove hidden tracks
    dispatch(updateSharingOption('upload', 'includeHiddenThreads', false));
    // Note: Jest doesn't check Set values with toMatchObject, so we're checking the
    // properties individually. See https://github.com/facebook/jest/issues/11250
    expect(
      ensureExists(getRemoveProfileInformation(getState(), 'upload'))
        .shouldRemoveThreads
    ).toEqual(new Set([2, 3]));
  });

  describe('traced argument values', function () {
    function getStoreWithArgumentValues() {
      const { profile } = getProfileFromTextSamples('A  B');
      const [thread] = profile.threads;
      thread.samples.argumentValues = [null, 6];
      // A real values buffer recorded by the JS execution tracer.
      thread.tracedValuesBuffer = 'AgAAABIAAQAAAAwHAAAAAAYAAAABAAcAAQAAABE=';
      thread.tracedObjectShapes = [['MouseEvent']];
      return storeWithProfile(profile);
    }

    it('should bail out early when the profile has no traced argument values', function () {
      const { getState, dispatch } = storeWithProfile();
      expect(getHasJSTracingArgumentValues(getState())).toEqual(false);

      // The checkbox is hidden for these profiles, so leaving it unchecked must
      // not drag the profile into the sanitization path.
      dispatch(updateSharingOption('upload', 'includeArgumentValues', false));
      expect(getRemoveProfileInformation(getState(), 'upload')).toEqual(null);
    });

    it('should ignore an argumentValues column with no values buffer', function () {
      // Gecko emits the column even when the JS execution tracer wasn't
      // running, so the column alone must not count as having any data.
      const { profile } = getProfileFromTextSamples('A  B');
      profile.threads[0].samples.argumentValues = [null, null];
      const { getState } = storeWithProfile(profile);

      expect(getHasJSTracingArgumentValues(getState())).toEqual(false);
      expect(getRemoveProfileInformation(getState(), 'upload')).toEqual(null);
    });

    it('should remove the traced argument values by default', function () {
      const { getState } = getStoreWithArgumentValues();
      expect(getHasJSTracingArgumentValues(getState())).toEqual(true);

      // The option starts out unchecked, because the values may contain PII.
      expect(
        getCheckedSharingOptions(getState(), 'upload').includeArgumentValues
      ).toEqual(false);
      expect(
        ensureExists(getRemoveProfileInformation(getState(), 'upload'))
          .shouldRemoveArgumentValues
      ).toEqual(true);
    });

    it('should keep the traced argument values once the user opts in', function () {
      const { getState, dispatch } = getStoreWithArgumentValues();
      dispatch(updateSharingOption('upload', 'includeArgumentValues', true));
      expect(getRemoveProfileInformation(getState(), 'upload')).toEqual(null);
    });
  });

  describe('source code', function () {
    // A path on the machine that recorded the profile: nobody who opens the
    // shared profile can download this file, so it's worth embedding.
    const LOCAL_FILE = '/home/user/moz/mozilla-central/dom/base/nsDocument.cpp';
    const SOURCE = 'void nsDocument::Foo() {}';

    function getStoreWithEmbeddedSource() {
      const { profile } = getProfileFromTextSamples(`A[file:${LOCAL_FILE}]`);
      profile.shared.sources.content[0] = SOURCE;
      return storeWithProfile(profile);
    }

    it('should select the file the source view is showing', function () {
      const { getState, dispatch } = getStoreWithEmbeddedSource();
      dispatch(openSourceView(0));
      dispatch(publishPanelOpened('upload'));

      expect(getSourceFilesToShare(getState(), 'upload')).toEqual(new Set([0]));
      expect(
        getSanitizedProfile(getState(), 'upload').profile.shared.sources.content
      ).toEqual([SOURCE]);
    });

    it('refreshes the default selection when the publish panel reopens', function () {
      const { getState, dispatch } = getStoreWithEmbeddedSource();
      dispatch(openSourceView(0));
      dispatch(publishPanelOpened('upload'));
      dispatch(closeBottomBox());
      expect(getSourceFilesToShare(getState(), 'upload')).toEqual(new Set([0]));

      dispatch(publishPanelOpened('upload'));
      expect(getSourceFilesToShare(getState(), 'upload')).toEqual(new Set());
      expect(
        getSanitizedProfile(getState(), 'upload').profile.shared.sources.content
      ).toEqual([null]);
    });

    it('should list a sampled file before its contents are downloaded', function () {
      const { profile } = getProfileFromTextSamples(`A[file:${LOCAL_FILE}]`);
      const { getState, dispatch } = storeWithProfile(profile);

      expect(getHasSourceCodeToShare(getState(), 'upload')).toBe(true);
      expect(getSourceCodeSharingFiles(getState(), 'upload')).toMatchObject([
        { path: LOCAL_FILE, uncompressedSize: null },
      ]);
      expect(getSourceCodeSharingStats(getState(), 'upload')).toMatchObject({
        shareableFileCount: 0,
      });
      // There's nothing to pick yet, so nothing to offer either.
      expect(offeredPresets(getState())).toEqual([]);
      // Picking the file anyway changes nothing, since we have no contents.
      dispatch(updateSourceFilesToShare('upload', new Set([0])));
      expect(getSourceFilesToShare(getState(), 'upload')).toEqual(new Set());
      expect(
        getSanitizedProfile(getState(), 'upload').profile.shared.sources.content
      ).toEqual([null]);

      dispatch(
        finishLoadingSourceCode(
          0,
          SOURCE,
          getSourceCodeCacheGeneration(getState())
        )
      );
      expect(getSourceCodeSharingFiles(getState(), 'upload')).toMatchObject([
        { path: LOCAL_FILE, uncompressedSize: SOURCE.length },
      ]);
      expect(getSourceCodeSharingStats(getState(), 'upload')).toMatchObject({
        shareableFileCount: 1,
      });
      expect(offeredPresets(getState())).toEqual([
        'selected-threads',
        'all-files',
      ]);
      // The earlier pick now has contents to go with it.
      expect(getSourceFilesToShare(getState(), 'upload')).toEqual(new Set([0]));
    });

    it('should keep the picked files apart for downloading and uploading', function () {
      const { getState, dispatch } = getStoreWithEmbeddedSource();
      dispatch(updateSourceFilesToShare('download', new Set([0])));

      expect(getSourceFilesToShare(getState(), 'download')).toEqual(
        new Set([0])
      );
      expect(getSourceFilesToShare(getState(), 'upload')).toEqual(new Set());
      expect(
        getSanitizedProfile(getState(), 'download').profile.shared.sources
          .content
      ).toEqual([SOURCE]);
      expect(
        getSanitizedProfile(getState(), 'upload').profile.shared.sources.content
      ).toEqual([null]);
    });

    it('keeps the code of web pages out of a profile shared without URLs', function () {
      const { profile } = getProfileFromTextSamples(`
        A[file:https://example.com/app.js]
        B[file:${LOCAL_FILE}]
      `);
      profile.shared.sources.content[0] = 'function app() {}';
      profile.shared.sources.content[1] = SOURCE;
      const { getState, dispatch } = storeWithProfile(profile);
      dispatch(updateSharingOption('upload', 'includeUrls', true));
      dispatch(updateSourceFilesToShare('upload', new Set([0, 1])));

      dispatch(updateSharingOption('upload', 'includeUrls', false));
      expect(
        getSourceCodeSharingFiles(getState(), 'upload').map(
          ({ path, excludedBy }) => [path, excludedBy]
        )
      ).toEqual([
        ['https://example.com/app.js', 'URLS'],
        [LOCAL_FILE, null],
      ]);
      expect(getSourceFilesToShare(getState(), 'upload')).toEqual(new Set([1]));
      expect(
        getSanitizedProfile(getState(), 'upload').profile.shared.sources.content
      ).toEqual([null, SOURCE]);

      // The web page's file is still picked once URLs are back.
      dispatch(updateSharingOption('upload', 'includeUrls', true));
      expect(getSourceFilesToShare(getState(), 'upload')).toEqual(
        new Set([0, 1])
      );
    });

    it('offers the web code of the selected threads, and starts from it', function () {
      const { profile } = getProfileFromTextSamples(
        `
          page[file:https://example.com/app.js]
          addon[file:moz-extension://8e5a1b2c/content.js]
          internal[file:resource://gre/modules/Foo.sys.mjs]
          native[file:${LOCAL_FILE}]
        `,
        `other[file:https://example.org/other.js]`
      );
      profile.shared.sources.content.fill(SOURCE);
      const { getState, dispatch } = storeWithProfile(profile);
      dispatch(changeSelectedThreads(new Set([0])));
      const pathsOf = (sourceIndexes: ReadonlySet<IndexIntoSourceTable>) =>
        getSourceCodeSharingFiles(getState(), 'upload')
          .filter(({ sourceIndex }) => sourceIndexes.has(sourceIndex))
          .map(({ path }) => path);

      // The browser's own code, native code and the other thread stay out.
      expect(
        pathsOf(getSourceFilesForPresets(getState(), 'upload')['web-code'])
      ).toEqual([
        'https://example.com/app.js',
        'moz-extension://8e5a1b2c/content.js',
      ]);

      // Nothing is open in the source view, so turning the option on starts
      // from the web code.
      dispatch(turnOnSourceCodeSharing('upload'));
      expect(getActiveSourceSharingPreset(getState(), 'upload')).toBe(
        'web-code'
      );
    });

    describe('in a profile that is sanitized by default', function () {
      function setupReleaseProfile(...textSamples: string[]) {
        const { profile } = getProfileFromTextSamples(...textSamples);
        profile.meta.updateChannel = 'release';
        profile.shared.sources.content.fill(SOURCE);
        const store = storeWithProfile(profile);
        store.dispatch(changeSelectedThreads(new Set([0])));
        const pathsOf = (sourceIndexes: ReadonlySet<IndexIntoSourceTable>) =>
          getSourceCodeSharingFiles(store.getState(), 'upload')
            .filter(({ sourceIndex }) => sourceIndexes.has(sourceIndex))
            .map(({ path }) => path);
        return { ...store, pathsOf };
      }

      it('does not pick the browser’s own code when the web code is left out', function () {
        const { getState, dispatch } = setupReleaseProfile(`
          page[file:https://example.com/app.js]
          internal[file:resource://gre/modules/Foo.sys.mjs]
          native[file:${LOCAL_FILE}]
        `);
        expect(
          getSourceCodeSharingStats(getState(), 'upload').excludedFileCounts
        ).toEqual({ URLS: 1, EXTENSION: 0 });

        expect(dispatch(turnOnSourceCodeSharing('upload'))).toBe(false);
        expect(getSourceFilesToShare(getState(), 'upload')).toEqual(new Set());
      });

      it('picks the web code once URLs are included from the source code section', function () {
        const { getState, dispatch, pathsOf } = setupReleaseProfile(`
          page[file:https://example.com/app.js]
          internal[file:resource://gre/modules/Foo.sys.mjs]
        `);
        dispatch(includeExcludedSourceCode('upload', 'URLS'));

        expect(getCheckedSharingOptions(getState(), 'upload').includeUrls).toBe(
          true
        );
        expect(getActiveSourceSharingPreset(getState(), 'upload')).toBe(
          'web-code'
        );
        expect(pathsOf(getSourceFilesToShare(getState(), 'upload'))).toEqual([
          'https://example.com/app.js',
        ]);
      });

      it('picks the web code once URLs are included while the source view shows browser code', function () {
        const { getState, dispatch, pathsOf } = setupReleaseProfile(`
          page[file:https://example.com/app.js]
          internal[file:resource://gre/modules/Foo.sys.mjs]
        `);
        const internalFile = ensureExists(
          getSourceCodeSharingFiles(getState(), 'upload').find(
            (file) => file.path === 'resource://gre/modules/Foo.sys.mjs'
          )
        );
        // The source view keeps its file once the bottom box is closed, so the
        // "Current file" preset still picks it, but nothing is picked by default.
        dispatch(openSourceView(internalFile.sourceIndex));
        dispatch(closeBottomBox());
        dispatch(includeExcludedSourceCode('upload', 'URLS'));

        expect(getActiveSourceSharingPreset(getState(), 'upload')).toBe(
          'web-code'
        );
        expect(pathsOf(getSourceFilesToShare(getState(), 'upload'))).toEqual([
          'https://example.com/app.js',
        ]);
      });

      it('picks the files that the preset covers once URLs are included', function () {
        const { getState, dispatch, pathsOf } = setupReleaseProfile(`
          page[file:https://example.com/app.js]
          native[file:${LOCAL_FILE}]
        `);
        dispatch(
          updateSourceFilesToShare(
            'upload',
            getSourceFilesForSelectedThreads(getState(), 'upload'),
            'selected-threads'
          )
        );
        dispatch(includeExcludedSourceCode('upload', 'URLS'));
        expect(getActiveSourceSharingPreset(getState(), 'upload')).toBe(
          'selected-threads'
        );
        expect(pathsOf(getSourceFilesToShare(getState(), 'upload'))).toEqual([
          'https://example.com/app.js',
          LOCAL_FILE,
        ]);
      });

      it('keeps the files picked in the tree when URLs are included', function () {
        const { getState, dispatch, pathsOf } = setupReleaseProfile(`
          a[file:https://example.com/a.js]
          b[file:https://example.com/b.js]
          native[file:${LOCAL_FILE}]
        `);
        dispatch(updateSharingOption('upload', 'includeUrls', true));
        const sourceIndexOf = (path: string) =>
          ensureExists(
            getSourceCodeSharingFiles(getState(), 'upload').find(
              (file) => file.path === path
            )
          ).sourceIndex;
        dispatch(
          updateSourceFilesToShare(
            'upload',
            new Set([
              sourceIndexOf('https://example.com/a.js'),
              sourceIndexOf(LOCAL_FILE),
            ])
          )
        );
        // Without URLs, what's left of the selection matches the selected
        // threads preset, which the user didn't pick.
        dispatch(updateSharingOption('upload', 'includeUrls', false));
        dispatch(includeExcludedSourceCode('upload', 'URLS'));
        expect(pathsOf(getSourceFilesToShare(getState(), 'upload'))).toEqual([
          'https://example.com/a.js',
          LOCAL_FILE,
        ]);
      });

      it('does not start sharing unrelated files when URLs are included', function () {
        const { getState, dispatch } = setupReleaseProfile(
          `native[file:${LOCAL_FILE}]`,
          `page[file:https://example.com/app.js]`
        );
        expect(
          getSourceCodeSharingStats(getState(), 'upload').excludedFileCounts
            .URLS
        ).toBe(1);
        // The web file is on a thread that isn't selected, so the presets
        // would only pick the local file.
        dispatch(includeExcludedSourceCode('upload', 'URLS'));
        expect(getSourceFilesToShare(getState(), 'upload')).toEqual(new Set());
      });

      it('picks the browser’s own code when the threads ran no web code', function () {
        const { getState, dispatch, pathsOf } = setupReleaseProfile(`
          internal[file:resource://gre/modules/Foo.sys.mjs]
          native[file:${LOCAL_FILE}]
        `);
        expect(dispatch(turnOnSourceCodeSharing('upload'))).toBe(true);
        expect(getActiveSourceSharingPreset(getState(), 'upload')).toBe(
          'selected-threads'
        );
        expect(pathsOf(getSourceFilesToShare(getState(), 'upload'))).toEqual([
          'resource://gre/modules/Foo.sys.mjs',
          LOCAL_FILE,
        ]);
      });
    });
  });
});

describe('attemptToPublish', function () {
  // This token was built from jwt.io by setting a payload:
  // { "profileToken": "FAKEHASH" }.
  const JWT_TOKEN = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJwcm9maWxlVG9rZW4iOiJGQUtFSEFTSCJ9.lrpqj6L1qu-vlV48Xp-3om2Lf3M7eztXuC8UlkePnKg`;
  const BARE_PROFILE_TOKEN = 'FAKEHASH';

  function setupFakeUpload() {
    let updateUploadProgress: ((progress: number) => void) | undefined;
    let uploadedData: unknown;

    // Create a promise with the resolve function outside of it.
    // const { promise, resolve: resolveUpload, reject: rejectUpload } = Promise.withResolvers();
    let resolveUpload: (param: any) => void,
      rejectUpload: (reason?: any) => void;
    const promise = new Promise<string>((resolve, reject) => {
      resolveUpload = resolve;
      rejectUpload = reject;
    });

    promise.catch(() => {
      // Node complains if we don't handle a promise/catch, and this one rejects
      // before it's properly handled. Catch it here so that Node doesn't complain.
      // This won't hide problems in our code because the app code "awaits" the
      // result of startUpload, so any rejection will be handled there.
    });

    const abortFunction = jest.fn();
    const initUploadProcess: typeof uploadBinaryProfileData = () => ({
      abortUpload() {
        // In the real implementation, we call xhr.abort, hwich in turn
        // triggers an "abort" event on the XHR object, which in turn rejects
        // the promise with the error UploadAbortedError. So we do just that
        // here directly, to simulate this.
        rejectUpload(new UploadAbortedError());
        abortFunction();
      },
      startUpload: (data, callback) => {
        uploadedData = data;
        updateUploadProgress = callback;
        return promise;
      },
    });
    (uploadBinaryProfileData as any).mockImplementationOnce(initUploadProcess);

    function getUpdateUploadProgress() {
      return ensureExists(
        updateUploadProgress,
        'Expected to get a reference to the callback to update the upload progress.'
      );
    }

    // Inflate and parse the bytes that were handed to the upload, so that tests
    // can assert on what actually left the browser.
    async function getUploadedProfile(): Promise<Profile> {
      const blob = ensureExists(
        uploadedData,
        'Expected the upload to have been started.'
      ) as Blob;
      return unserializeProfileOfArbitraryFormat(await readBlob(blob));
    }

    return {
      getUploadedProfile,
      // @ts-expect-error - TS2454: Variable 'resolveUpload' is used before being assigned.
      // This is incorrect; new Promise runs its callback synchronously so these variables
      // are already assigned. Anyway, once we can use Promise.withResolvers, that'll be
      // the more straightforward solution.
      resolveUpload,
      // @ts-expect-error - same as above
      rejectUpload,
      abortFunction,
      getUpdateUploadProgress,
    };
  }

  function setupFakeUploadsWithStore(store: Store) {
    jest.spyOn(window, 'open').mockImplementation(() => null);
    const fakeUploadResult = setupFakeUpload();

    function waitUntilPhase(phase: UploadPhase) {
      return waitUntilState(store, (state) => getUploadPhase(state) === phase);
    }

    async function assertUploadSuccess(publishAttempt: Promise<boolean>) {
      const publishResult = await publishAttempt;
      // To find stupid mistakes more easily, check that we didn't get an upload
      // error here. If we got one, let's rethrow the error.
      const error = getUploadError(store.getState());
      if (error) {
        throw error;
      }
      expect(publishResult).toBe(true);
    }

    return {
      ...store,
      ...fakeUploadResult,
      waitUntilPhase,
      assertUploadSuccess,
    };
  }

  function setup() {
    const { profile } = getProfileFromTextSamples('A');
    const store = storeWithProfile(profile);
    return setupFakeUploadsWithStore(store);
  }

  it('cycles through the upload phases on a successful upload', async function () {
    const { dispatch, getState, resolveUpload, assertUploadSuccess } = setup();
    expect(getUploadPhase(getState())).toEqual('local');
    const publishAttempt = dispatch(attemptToPublish());
    expect(getUploadPhase(getState())).toEqual('compressing');
    resolveUpload(JWT_TOKEN);

    await assertUploadSuccess(publishAttempt);

    expect(getUploadPhase(getState())).toEqual('uploaded');
    expect(getHash(getState())).toEqual(BARE_PROFILE_TOKEN);
    expect(getDataSource(getState())).toEqual('public');

    const storedUploadedProfileInformation =
      await retrieveUploadedProfileInformationFromDb(BARE_PROFILE_TOKEN);
    expect(storedUploadedProfileInformation).toMatchObject({
      jwtToken: JWT_TOKEN,
      profileToken: BARE_PROFILE_TOKEN,
      publishedRange: { start: 0, end: 1 },
      urlPath: urlFromState(getUrlState(getState())),
    });
  });

  describe('sharing source code', function () {
    // A path on the machine that recorded the profile, so there's no way to
    // download this file after the profile has been shared.
    const LOCAL_FILE = '/home/user/moz/mozilla-central/dom/base/nsDocument.cpp';
    const SOURCE = 'void nsDocument::Foo() {}';

    function setupWithSourceCode() {
      const { profile } = getProfileFromTextSamples(`A[file:${LOCAL_FILE}]`);
      const store = storeWithProfile(profile);
      // Pretend the user opened this file in the source view.
      store.dispatch(
        finishLoadingSourceCode(
          0,
          SOURCE,
          getSourceCodeCacheGeneration(store.getState())
        )
      );
      return setupFakeUploadsWithStore(store);
    }

    async function getSourceContentsOfUploadedProfile(
      setupResult: ReturnType<typeof setupWithSourceCode>
    ) {
      const {
        dispatch,
        resolveUpload,
        assertUploadSuccess,
        getUploadedProfile,
      } = setupResult;
      const publishAttempt = dispatch(attemptToPublish());
      resolveUpload(JWT_TOKEN);
      await assertUploadSuccess(publishAttempt);

      const uploadedProfile = await getUploadedProfile();
      const { sources, stringArray } = uploadedProfile.shared;
      return new Map(
        Array.from(sources.content.entries()).map(([sourceIndex, content]) => [
          stringArray[sources.filename[sourceIndex]],
          content,
        ])
      );
    }

    it('uploads the source code when the user opted in', async function () {
      const setupResult = setupWithSourceCode();
      setupResult.dispatch(updateSourceFilesToShare('upload', new Set([0])));

      expect(await getSourceContentsOfUploadedProfile(setupResult)).toEqual(
        new Map([[LOCAL_FILE, SOURCE]])
      );
    });

    it('does not upload the source code by default', async function () {
      const setupResult = setupWithSourceCode();

      expect(await getSourceContentsOfUploadedProfile(setupResult)).toEqual(
        new Map([[LOCAL_FILE, null]])
      );
    });

    // Two main threads with a file each, the first one hidden. Sanitizing drops
    // the hidden thread along with its source file, so LOCAL_FILE moves from
    // index 1 to index 0.
    function setupWithHiddenThread() {
      const OTHER_FILE = '/home/user/moz/mozilla-central/dom/base/nsNode.cpp';
      const { profile } = getProfileFromTextSamples(
        `A[file:${OTHER_FILE}]`,
        `B[file:${LOCAL_FILE}]`
      );
      profile.meta.updateChannel = 'release';
      profile.threads[0].name = 'GeckoMain';
      profile.threads[0].isMainThread = true;
      profile.threads[1].name = 'GeckoMain';
      profile.threads[1].isMainThread = true;
      profile.threads[1].pid = '1';
      const store = storeWithProfile(profile);
      const generation = getSourceCodeCacheGeneration(store.getState());
      store.dispatch(
        finishLoadingSourceCode(0, 'void nsNode::Foo() {}', generation)
      );
      store.dispatch(finishLoadingSourceCode(1, SOURCE, generation));
      store.dispatch(hideGlobalTrack(0));
      return setupFakeUploadsWithStore(store);
    }

    describe('fetching picked files', function () {
      const NATIVE_SOURCE = 'void nsDocument::Native() {}';

      // Connect a fake browser whose symbolication API serves one file.
      function connectFakeBrowser(
        store: ReturnType<typeof storeWithProfile>,
        serve: (requestJson: string) => Promise<string> = async () =>
          NATIVE_SOURCE
      ) {
        const querySymbolicationApi = jest.fn(
          async (path: string, requestJson: string) => {
            if (path !== '/source/v1') {
              throw new Error(`Unexpected API path ${path}`);
            }
            const source = await serve(requestJson);
            return JSON.stringify({
              symbolsLastModified: null,
              sourceLastModified: null,
              file: JSON.parse(requestJson).file,
              source,
            });
          }
        );
        const browserConnection = {
          querySymbolicationApi,
          getJSSource: async () => {
            throw new Error('Not a JS source');
          },
        } as unknown as BrowserConnection;
        store.dispatch(
          updateBrowserConnectionStatus({
            status: 'ESTABLISHED',
            browserConnection,
          })
        );
        return querySymbolicationApi;
      }

      function setupWithBrowserConnection(
        serve: (requestJson: string) => Promise<string> = async () =>
          NATIVE_SOURCE
      ) {
        // A native frame with an address, which is what the symbolication
        // API needs to find the file.
        const { profile } = getProfileFromTextSamples(
          `A[file:${LOCAL_FILE}][lib:xul][address:1234]`
        );
        const store = storeWithProfile(profile);
        const querySymbolicationApi = connectFakeBrowser(store, serve);
        return { ...setupFakeUploadsWithStore(store), querySymbolicationApi };
      }

      it('offers a native file for fetching once the browser connection is there', function () {
        const { getState } = setupWithBrowserConnection();
        expect(getSourceCodeSharingFiles(getState(), 'upload')).toMatchObject([
          {
            path: LOCAL_FILE,
            availability: 'FETCHABLE',
            uncompressedSize: null,
          },
        ]);
        expect(offeredPresets(getState())).toEqual([
          'selected-threads',
          'all-files',
        ]);
      });

      it('only offers JS files from the browser in the tab that captured the profile', function () {
        const { profile } = getProfileFromTextSamples(
          'A[file:https://example.com/app.js]'
        );
        profile.shared.sources.id[0] = 'ff6d24c3-b8f5-45cd-a7d3-b643b3292e41';
        const store = storeWithProfile(profile);
        connectFakeBrowser(store, async () => '');
        const { dispatch, getState } = store;
        const setDataSource = (dataSource: 'from-browser' | 'from-file') =>
          dispatch(updateUrlState({ ...getUrlState(getState()), dataSource }));

        setDataSource('from-browser');
        expect(getSourceCodeSharingFiles(getState(), 'upload')).toMatchObject([
          { availability: 'FETCHABLE' },
        ]);

        // The browser keeps the JS sources of a capture for the tab it opened,
        // so a profile loaded from a file can't get them.
        setDataSource('from-file');
        expect(getSourceCodeSharingFiles(getState(), 'upload')).toMatchObject([
          { availability: 'UNAVAILABLE' },
        ]);
      });

      it('downloads the picked files on request', async function () {
        const { dispatch, getState, querySymbolicationApi } =
          setupWithBrowserConnection();
        dispatch(updateSourceFilesToShare('download', new Set([0])));

        const result = await dispatch(fetchSourceFilesToShare('download'));
        expect(result).toEqual({ wasCancelled: false });
        expect(querySymbolicationApi).toHaveBeenCalledTimes(1);
        expect(JSON.parse(querySymbolicationApi.mock.calls[0][1])).toEqual({
          debugName: 'xul',
          debugId: expect.any(String),
          moduleOffset: '0x1234',
          file: LOCAL_FILE,
        });
        expect(getSourceCodeSharingFiles(getState(), 'upload')).toMatchObject([
          {
            availability: 'DOWNLOADED',
            uncompressedSize: NATIVE_SOURCE.length,
          },
        ]);
        expect(getSourceCodeFetchState(getState(), 'download')).toMatchObject({
          isFetching: false,
          totalCount: 1,
          completedCount: 1,
        });
        expect(
          getSanitizedProfile(getState(), 'download').profile.shared.sources
            .content
        ).toEqual([NATIVE_SOURCE]);
      });

      it('records the downloaded files together rather than one by one', async function () {
        const FILE_COUNT = 20;
        const samples = Array.from(
          { length: FILE_COUNT },
          (_, i) =>
            `F${i}[file:/home/user/moz/mozilla-central/dom/base/File${i}.cpp][lib:xul][address:${1000 + i}]`
        ).join('  ');
        const store = storeWithProfile(
          getProfileFromTextSamples(samples).profile
        );
        connectFakeBrowser(store, async () => NATIVE_SOURCE);
        const { dispatch, getState, subscribe } = store;
        dispatch(turnOnSourceCodeSharing('download'));
        expect(getSourceFilesToFetch(getState(), 'download').size).toBe(
          FILE_COUNT
        );

        // Every update of the cache rebuilds the panel's file tree.
        let cacheUpdateCount = 0;
        let previousCache = getSourceCodeCache(getState());
        const unsubscribe = subscribe(() => {
          const cache = getSourceCodeCache(getState());
          if (cache !== previousCache) {
            cacheUpdateCount++;
            previousCache = cache;
          }
        });
        await dispatch(fetchSourceFilesToShare('download'));
        unsubscribe();

        expect(cacheUpdateCount).toBe(1);
        expect(getSourceFilesToFetch(getState(), 'download').size).toBe(0);
        expect(getSourceCodeFetchState(getState(), 'download')).toMatchObject({
          totalCount: FILE_COUNT,
          completedCount: FILE_COUNT,
        });
        await waitForEncodings(getState());
      });

      it('also downloads the files picked while downloading', async function () {
        const OTHER_FILE = '/home/user/moz/mozilla-central/dom/base/Other.cpp';
        const resolvers = new Map<string, (source: string) => void>();
        const { profile } = getProfileFromTextSamples(
          `A[file:${LOCAL_FILE}][lib:xul][address:1234]  B[file:${OTHER_FILE}][lib:xul][address:5678]`
        );
        const { sources, stringArray } = profile.shared;
        const sourceIndexFor = (file: string) =>
          sources.filename.findIndex((index) => stringArray[index] === file);
        const store = storeWithProfile(profile);
        connectFakeBrowser(
          store,
          (requestJson) =>
            new Promise((resolve) =>
              resolvers.set(JSON.parse(requestJson).file, resolve)
            )
        );
        // Resolves once the browser got asked for the file.
        const waitForRequest = async (file: string) => {
          while (!resolvers.has(file)) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          return ensureExists(resolvers.get(file));
        };
        const { dispatch, getState } = store;
        const localSourceIndex = sourceIndexFor(LOCAL_FILE);
        const otherSourceIndex = sourceIndexFor(OTHER_FILE);

        dispatch(
          updateSourceFilesToShare('download', new Set([localSourceIndex]))
        );
        const fetchResult = dispatch(fetchSourceFilesToShare('download'));
        const resolveLocalFetch = await waitForRequest(LOCAL_FILE);
        dispatch(
          updateSourceFilesToShare(
            'download',
            new Set([localSourceIndex, otherSourceIndex])
          )
        );
        resolveLocalFetch('void Local() {}');
        (await waitForRequest(OTHER_FILE))('void Other() {}');

        expect(await fetchResult).toEqual({ wasCancelled: false });
        expect(getSourceFilesToFetch(getState(), 'download').size).toBe(0);
        expect(
          getSanitizedProfile(getState(), 'download').profile.shared.sources
            .content
        ).toEqual(['void Local() {}', 'void Other() {}']);
        await waitForEncodings(getState());
      });

      it('downloads the picked files before uploading', async function () {
        const setupResult = setupWithBrowserConnection();
        setupResult.dispatch(updateSourceFilesToShare('upload', new Set([0])));

        expect(await getSourceContentsOfUploadedProfile(setupResult)).toEqual(
          new Map([[LOCAL_FILE, NATIVE_SOURCE]])
        );
      });

      it('uploads without the picked files that cannot be downloaded', async function () {
        const setupResult = setupWithBrowserConnection(async () => {
          throw new Error('No such file');
        });
        const { dispatch, getState } = setupResult;
        dispatch(updateSourceFilesToShare('upload', new Set([0])));

        expect(await getSourceContentsOfUploadedProfile(setupResult)).toEqual(
          new Map([[LOCAL_FILE, null]])
        );
        expect(getSourceCodeSharingFiles(getState(), 'upload')).toMatchObject([
          { availability: 'FAILED' },
        ]);
      });

      it('starts from the narrowest preset, even when its files have to be fetched', function () {
        const { dispatch, getState } = setupWithBrowserConnection();
        dispatch(turnOnSourceCodeSharing('upload'));
        expect(getSourceFilesToShare(getState(), 'upload')).toEqual(
          new Set([0])
        );
        expect(getActiveSourceSharingPreset(getState(), 'upload')).toBe(
          'selected-threads'
        );
      });

      it('can be cancelled', async function () {
        let resolveFetch: (source: string) => void = () => {};
        const { dispatch, getState } = setupWithBrowserConnection(
          () => new Promise((resolve) => (resolveFetch = resolve))
        );
        dispatch(updateSourceFilesToShare('download', new Set([0])));

        const fetchPromise = dispatch(fetchSourceFilesToShare('download'));
        expect(getSourceCodeFetchState(getState(), 'download').isFetching).toBe(
          true
        );
        dispatch(cancelSourceCodeFetch('download'));
        expect(getSourceCodeFetchState(getState(), 'download').isFetching).toBe(
          false
        );

        // The late result still lands in the cache, so the file doesn't get
        // fetched again, but the fetch reports the cancellation.
        resolveFetch(NATIVE_SOURCE);
        expect(await fetchPromise).toEqual({ wasCancelled: true });
        expect(getSourceCodeSharingFiles(getState(), 'upload')).toMatchObject([
          { availability: 'DOWNLOADED' },
        ]);
        // The saved file has to pick up the late result too.
        const sanitizedProfile = getSanitizedProfile(
          getState(),
          'download'
        ).profile;
        expect(sanitizedProfile.shared.sources.content).toEqual([
          NATIVE_SOURCE,
        ]);
        const encodingState = getSanitizedProfileEncodingState(
          getState(),
          'download',
          'jslb-gz'
        );
        expect(encodingState).toMatchObject({
          phase: 'ENCODING',
          sanitizedProfile,
        });
        if (encodingState.phase === 'ENCODING') {
          await encodingState.encodingPromise;
        }
      });

      async function waitForEncodings(state: State) {
        for (const mode of ['download', 'upload'] as const) {
          const encodingState = getSanitizedProfileEncodingState(
            state,
            mode,
            'jslb-gz'
          );
          if (encodingState.phase === 'ENCODING') {
            await encodingState.encodingPromise;
          }
        }
      }

      it("doesn't upload another profile that got loaded while fetching", async function () {
        let resolveFetch: (source: string) => void = () => {};
        const { dispatch, getState, getUploadedProfile } =
          setupWithBrowserConnection(
            () => new Promise((resolve) => (resolveFetch = resolve))
          );
        dispatch(updateSourceFilesToShare('upload', new Set([0])));

        const publishAttempt = dispatch(attemptToPublish());
        expect(getSourceCodeFetchState(getState(), 'upload').isFetching).toBe(
          true
        );
        const { profile: otherProfile } = getProfileFromTextSamples('B');
        await dispatch(loadProfile(otherProfile, { skipSymbolication: true }));
        resolveFetch(NATIVE_SOURCE);

        expect(await publishAttempt).toBe(false);
        expect(getUploadPhase(getState())).toBe('local');
        await expect(getUploadedProfile()).rejects.toThrow();
        await waitForEncodings(getState());
      });

      it("doesn't replace what the other sharing mode would save", async function () {
        let resolveFetch: (source: string) => void = () => {};
        const { dispatch, getState } = setupWithBrowserConnection(
          () => new Promise((resolve) => (resolveFetch = resolve))
        );
        dispatch(updateSourceFilesToShare('upload', new Set([0])));
        dispatch(updateSourceFilesToShare('download', new Set()));

        const fetchPromise = dispatch(fetchSourceFilesToShare('upload'));
        // The Save panel gets opened while the Share panel's fetch runs.
        dispatch(encodeSanitizedProfile('download', 'jslb-gz'));
        resolveFetch(NATIVE_SOURCE);
        await fetchPromise;

        const downloadProfile = getSanitizedProfile(
          getState(),
          'download'
        ).profile;
        expect(downloadProfile.shared.sources.content ?? []).not.toContain(
          NATIVE_SOURCE
        );
        expect(
          getSanitizedProfileEncodingState(getState(), 'download', 'jslb-gz')
        ).toMatchObject({ sanitizedProfile: downloadProfile });
        await waitForEncodings(getState());
      });

      it("isn't cancelled from the other sharing mode", async function () {
        let resolveFetch: (source: string) => void = () => {};
        const { dispatch, getState } = setupWithBrowserConnection(
          () => new Promise((resolve) => (resolveFetch = resolve))
        );
        dispatch(updateSourceFilesToShare('upload', new Set([0])));

        const fetchPromise = dispatch(fetchSourceFilesToShare('upload'));
        expect(getSourceCodeFetchState(getState(), 'download').isFetching).toBe(
          false
        );
        dispatch(cancelSourceCodeFetch('download'));
        resolveFetch(NATIVE_SOURCE);

        expect(await fetchPromise).toEqual({ wasCancelled: false });
        await waitForEncodings(getState());
      });

      it('uploads the files picked when the upload started', async function () {
        const OTHER_FILE = '/home/user/moz/mozilla-central/dom/base/Other.cpp';
        const OTHER_SOURCE = 'void Other() {}';
        let resolveFetch: (source: string) => void = () => {};
        const { profile } = getProfileFromTextSamples(
          `A[file:${LOCAL_FILE}][lib:xul][address:1234]  B[file:${OTHER_FILE}][lib:xul][address:5678]`
        );
        const { sources, stringArray } = profile.shared;
        const sourceIndexFor = (file: string) =>
          sources.filename.findIndex((index) => stringArray[index] === file);
        const store = storeWithProfile(profile);
        connectFakeBrowser(
          store,
          () => new Promise((resolve) => (resolveFetch = resolve))
        );
        store.dispatch(
          finishLoadingSourceCode(
            sourceIndexFor(OTHER_FILE),
            OTHER_SOURCE,
            getSourceCodeCacheGeneration(store.getState())
          )
        );
        const setupResult = setupFakeUploadsWithStore(store);
        const { dispatch, getState, resolveUpload, assertUploadSuccess } =
          setupResult;

        dispatch(openSourceView(sourceIndexFor(LOCAL_FILE)));
        dispatch(publishPanelOpened('upload'));
        const publishAttempt = dispatch(attemptToPublish());
        expect(getSourceCodeFetchState(getState(), 'upload').isFetching).toBe(
          true
        );
        dispatch(openSourceView(sourceIndexFor(OTHER_FILE)));
        resolveFetch(NATIVE_SOURCE);
        resolveUpload(JWT_TOKEN);
        await assertUploadSuccess(publishAttempt);

        const uploadedProfile = await setupResult.getUploadedProfile();
        const uploadedSources = uploadedProfile.shared.sources;
        expect(
          new Map(
            uploadedSources.content.map((content, sourceIndex) => [
              uploadedProfile.shared.stringArray[
                uploadedSources.filename[sourceIndex]
              ],
              content,
            ])
          )
        ).toEqual(
          new Map([
            [LOCAL_FILE, NATIVE_SOURCE],
            [OTHER_FILE, null],
          ])
        );
        await waitForEncodings(getState());
      });
    });

    it('forgets the picked files once the sources are reindexed', async function () {
      const { dispatch, getState, resolveUpload, assertUploadSuccess } =
        setupWithHiddenThread();

      dispatch(updateSourceFilesToShare('upload', new Set([1])));
      const publishAttempt = dispatch(attemptToPublish());
      resolveUpload(JWT_TOKEN);
      await assertUploadSuccess(publishAttempt);

      const { sources, stringArray } = getProfile(getState()).shared;
      expect(sources.length).toBe(1);
      expect(stringArray[sources.filename[0]]).toBe(LOCAL_FILE);
      // The old index 1 would now be out of bounds, or point at another file.
      expect(getSourceFilesToShare(getState(), 'upload')).toEqual(new Set());
    });

    it('keeps showing a shared file in the source view after a sanitized publish', async function () {
      const { dispatch, getState, resolveUpload, assertUploadSuccess } =
        setupWithHiddenThread();

      dispatch(openSourceView(1));
      dispatch(updateSourceFilesToShare('upload', new Set([1])));
      const publishAttempt = dispatch(attemptToPublish());
      resolveUpload(JWT_TOKEN);
      await assertUploadSuccess(publishAttempt);

      // The fetched contents were indexed for the old profile, so they are
      // gone, and the source view reads the file from the profile instead.
      expect(getSourceCodeCache(getState()).size).toBe(0);
      expect(getSourceViewSourceIndex(getState())).toBe(0);
      expect(getSourceViewCode(getState())).toEqual({
        type: 'AVAILABLE',
        code: SOURCE,
      });
    });

    it('only lists the files of the threads that are shared', function () {
      const { dispatch, getState } = setupWithHiddenThread();
      const listedPaths = () =>
        getSourceCodeSharingFiles(getState(), 'upload').map(({ path }) => path);

      // The hidden thread's file would be dropped along with the thread.
      expect(listedPaths()).toEqual([LOCAL_FILE]);
      expect(
        getSourceFilesForPresets(getState(), 'upload')['all-files']
      ).toEqual(new Set([1]));

      dispatch(updateSharingOption('upload', 'includeHiddenThreads', true));
      expect(listedPaths()).toEqual([
        '/home/user/moz/mozilla-central/dom/base/nsNode.cpp',
        LOCAL_FILE,
      ]);
    });
  });

  it('works when the server returns a bare hash instead of a JWT token', async function () {
    const { dispatch, getState, resolveUpload, assertUploadSuccess } = setup();
    expect(getUploadPhase(getState())).toEqual('local');
    const publishAttempt = dispatch(attemptToPublish());
    expect(getUploadPhase(getState())).toEqual('compressing');
    resolveUpload(BARE_PROFILE_TOKEN);

    await assertUploadSuccess(publishAttempt);

    expect(getUploadPhase(getState())).toEqual('uploaded');
    expect(getHash(getState())).toEqual(BARE_PROFILE_TOKEN);
    expect(getDataSource(getState())).toEqual('public');

    const storedUploadedProfileInformation =
      await retrieveUploadedProfileInformationFromDb(BARE_PROFILE_TOKEN);
    expect(storedUploadedProfileInformation).toMatchObject({
      jwtToken: null,
      profileToken: BARE_PROFILE_TOKEN,
    });
  });

  it('can handle upload errors', async function () {
    const { dispatch, getState, rejectUpload } = setup();
    const publishAttempt = dispatch(attemptToPublish());
    const error = new Error('fake error');
    rejectUpload(error);

    expect(await publishAttempt).toEqual(false);

    expect(getUploadPhase(getState())).toBe('error');
    expect(getUploadError(getState())).toBe(error);
  });

  it('updates with upload progress', async function () {
    const {
      waitUntilPhase,
      dispatch,
      getState,
      resolveUpload,
      getUpdateUploadProgress,
      assertUploadSuccess,
    } = setup();
    const publishAttempt = dispatch(attemptToPublish());
    await waitUntilPhase('uploading');
    const updateUploadProgress = getUpdateUploadProgress();

    // We clamp the value at 0.1 as a minimum.
    expect(getUploadProgress(getState())).toEqual(0.1);
    // Note: it's fairly sure that this will fail on Windows environments in
    // some locale (eg: French) because we don't know how to force a locale in
    // these environments.
    expect(getUploadProgressString(getState())).toEqual('10%');

    updateUploadProgress(0.2);
    expect(getUploadProgress(getState())).toEqual(0.2);
    expect(getUploadProgressString(getState())).toEqual('20%');

    updateUploadProgress(0.5);
    expect(getUploadProgress(getState())).toEqual(0.5);
    expect(getUploadProgressString(getState())).toEqual('50%');

    updateUploadProgress(1);
    // We clamp the value at 0.95 as a maximum.
    expect(getUploadProgress(getState())).toEqual(0.95);
    expect(getUploadProgressString(getState())).toEqual('95%');

    resolveUpload(JWT_TOKEN);

    await assertUploadSuccess(publishAttempt);

    // We still clamp :-)
    expect(getUploadProgress(getState())).toEqual(0.1);
    expect(getUploadProgressString(getState())).toEqual('10%');
  });

  it('can reset after a successful upload', async function () {
    const { dispatch, getState, resolveUpload, assertUploadSuccess } = setup();
    const publishAttempt = dispatch(attemptToPublish());
    resolveUpload(JWT_TOKEN);
    expect(getUploadGeneration(getState())).toEqual(0);

    await assertUploadSuccess(publishAttempt);

    expect(getUploadPhase(getState())).toEqual('uploaded');
    // The generation is incremented twice because of some asynchronous code in
    // the uploader function.
    expect(getUploadGeneration(getState())).toBeGreaterThan(0);
    dispatch(resetUploadState());
    expect(getUploadPhase(getState())).toEqual('local');
  });

  it('can abort an upload', async function () {
    const { dispatch, getState } = setup();
    const publishAttempt = dispatch(attemptToPublish());
    expect(getUploadGeneration(getState())).toEqual(0);
    const abortFunction = getAbortFunction(getState());
    abortFunction();

    expect(await publishAttempt).toEqual(false);
    expect(getUploadGeneration(getState())).toEqual(1);
    expect(getUploadPhase(getState())).toEqual('local');
  });

  it('obeys the generational value, and ignores stale uploads', async function () {
    const { dispatch, getState, resolveUpload, waitUntilPhase, abortFunction } =
      setup();
    // Kick off a download.
    const publishPromise = dispatch(attemptToPublish());
    expect(getUploadGeneration(getState())).toEqual(0);

    // Wait until it finishes compressing, and starts uploading.
    await waitUntilPhase('uploading');

    // Abort the download.
    const abortFunctionFromState = getAbortFunction(getState());
    abortFunctionFromState();

    // Make sure the abort function was called. This means that the abort
    // function in the state has been properly set up.
    expect(abortFunction).toHaveBeenCalled();
    expect(getUploadGeneration(getState())).toEqual(1);

    // Resolve the previous upload.
    resolveUpload(JWT_TOKEN);
    expect(await publishPromise).toBe(false);

    // Make sure that the attemptToPublish workflow doesn't continue to the
    // uploaded state.
    expect(getUploadPhase(getState())).toEqual('local');
  });

  it('can revert back to the original state', async function () {
    // This function tests the original state with the trivial operation of
    // testing on the current tab.
    const { dispatch, getState, resolveUpload, assertUploadSuccess } = setup();

    const originalTab = 'flame-graph';
    const changedTab = 'stack-chart';

    // Check which tab we start on.
    dispatch(changeSelectedTab(originalTab));
    expect(getSelectedTab(getState())).toEqual(originalTab);

    // Ensure we are sanitizing something.
    dispatch(updateSharingOption('upload', 'includeUrls', false));

    // Now upload.
    const publishAttempt = dispatch(attemptToPublish());
    resolveUpload(JWT_TOKEN);
    await assertUploadSuccess(publishAttempt);

    // Check that we are still on this tab.
    expect(getSelectedTab(getState())).toEqual(originalTab);

    // Now change it to another tab
    dispatch(changeSelectedTab(changedTab));
    expect(getSelectedTab(getState())).toEqual(changedTab);

    // Revert the profile.
    await dispatch(revertToPrePublishedState());

    // The original state should be restored.
    expect(getSelectedTab(getState())).toEqual(originalTab);
  });

  it('should preserve the transforms after sanitization', async function () {
    const {
      profile,
      funcNamesPerThread: [, funcNames],
    } = getProfileFromTextSamples('A', 'B  C  D');

    // This will cause the profile to be sanitized by default when uploading.
    profile.meta.updateChannel = 'release';

    // Setting those to make sure we are creating two global tracks.
    profile.threads[0].name = 'GeckoMain';
    profile.threads[0].isMainThread = true;
    profile.threads[1].name = 'GeckoMain';
    profile.threads[1].isMainThread = true;
    profile.threads[1].pid = '1';

    const store = storeWithProfile(profile);
    const { dispatch, getState, resolveUpload, assertUploadSuccess } =
      setupFakeUploadsWithStore(store);

    // Add a committed range so that only samples C and D are in range.
    dispatch(commitRange(0.5, 2.5));

    // Add a focus-function transform for C.
    const C = funcNames.indexOf('C');
    dispatch(
      addTransformToStack(1, {
        type: 'focus-function',
        funcIndex: C,
      })
    );

    // Hide the first track.
    dispatch(hideGlobalTrack(0));

    // Verify that the call tree is as expected.
    const callTreeBefore = selectedThreadSelectors.getCallTree(getState());
    expect(formatTree(callTreeBefore)).toEqual(['- C (total: 1, self: 1)']);

    // Publish. This will remove thread 0 and filter out samples outside of
    // the committed range.
    // We rely on the fact that all sharing options start out as false,
    // specifically includeHiddenThreads and includeFullTimeRange.
    const publishAttempt = dispatch(attemptToPublish());
    resolveUpload(JWT_TOKEN);
    expect(getUploadGeneration(getState())).toEqual(0);
    await assertUploadSuccess(publishAttempt);

    // The transform still should be there.
    // Also, the remaining thread's index is now 0.
    const transforms = getTransformStack(getState(), 0);
    expect(transforms.length).toBe(1);

    // Verify that the call tree structure is preserved after sanitization.
    const callTreeAfter = selectedThreadSelectors.getCallTree(getState());
    expect(formatTree(callTreeAfter)).toEqual(['- C (total: 1, self: 1)']);
  });

  it('keeps a hidden screenshot track hidden after sanitization', async function () {
    const { profile } = getProfileFromTextSamples('A', 'B');

    // Cause sanitization on publish.
    profile.meta.updateChannel = 'release';

    // Two main threads in different processes.
    profile.threads[0].name = 'GeckoMain';
    profile.threads[0].isMainThread = true;
    profile.threads[0].pid = '111';
    profile.threads[1].name = 'GeckoMain';
    profile.threads[1].isMainThread = true;
    profile.threads[1].pid = '222';

    // Add a CompositorScreenshot marker to thread 0 (pid 111) so a screenshot
    // global track is created.
    addRawMarkersToThread(profile.threads[0], profile.shared, [
      makeCompositorScreenshot(0.5),
    ]);
    addCompositorScreenshotSchemaIfNeeded(profile);

    const store = storeWithProfile(profile);
    const { dispatch, getState, resolveUpload, assertUploadSuccess } =
      setupFakeUploadsWithStore(store);

    // Keep screenshots in the sanitized profile so the screenshot track
    // survives sanitization (only the hidden thread will be removed).
    dispatch(updateSharingOption('upload', 'includeScreenshots', true));

    // Locate the global track indexes.
    const globalTracksBefore = getGlobalTracks(getState());
    const screenshotTrackIndex = globalTracksBefore.findIndex(
      (t) => t.type === 'screenshots'
    );
    const secondProcessTrackIndex = globalTracksBefore.findIndex(
      (t) => t.type === 'process' && t.pid === '222'
    );
    expect(screenshotTrackIndex).toBeGreaterThanOrEqual(0);
    expect(secondProcessTrackIndex).toBeGreaterThanOrEqual(0);

    // Hide both: the screenshot track stays in the profile (because
    // includeScreenshots is true), but pid 222 is sanitized away (because
    // includeHiddenThreads is false by default for release-channel profiles).
    dispatch(hideGlobalTrack(screenshotTrackIndex));
    dispatch(hideGlobalTrack(secondProcessTrackIndex));

    expect(getHiddenGlobalTracks(getState())).toEqual(
      new Set([screenshotTrackIndex, secondProcessTrackIndex])
    );

    // Publish with sanitization.
    const publishAttempt = dispatch(attemptToPublish());
    resolveUpload(JWT_TOKEN);
    await assertUploadSuccess(publishAttempt);

    // After publish, the screenshot track should still exist and still be
    // hidden in the URL state, with its TrackIndex remapped to the post-
    // sanitization position.
    const globalTracksAfter = getGlobalTracks(getState());
    const newScreenshotTrackIndex = globalTracksAfter.findIndex(
      (t) => t.type === 'screenshots'
    );
    expect(newScreenshotTrackIndex).toBeGreaterThanOrEqual(0);

    expect(getHiddenGlobalTracks(getState())).toEqual(
      new Set([newScreenshotTrackIndex])
    );
  });

  it('keeps a hidden screenshot track hidden after sanitization when a tab filter is active', async function () {
    const { profile } = getProfileFromTextSamples('A', 'B', 'C', 'D', 'E');
    profile.meta.updateChannel = 'release';

    profile.threads[0].name = 'GeckoMain';
    profile.threads[0].isMainThread = true;
    profile.threads[0].processType = 'default';
    profile.threads[0].pid = '100';
    profile.threads[1].name = 'GeckoMain';
    profile.threads[1].isMainThread = true;
    profile.threads[1].processType = 'tab';
    profile.threads[1].pid = '200';
    profile.threads[2].name = 'GeckoMain';
    profile.threads[2].isMainThread = true;
    profile.threads[2].processType = 'tab';
    profile.threads[2].pid = '300';
    profile.threads[3].name = 'GeckoMain';
    profile.threads[3].isMainThread = true;
    profile.threads[3].processType = 'tab';
    profile.threads[3].pid = '400';
    profile.threads[4].name = 'GeckoMain';
    profile.threads[4].isMainThread = true;
    profile.threads[4].processType = 'tab';
    profile.threads[4].pid = '500';

    const tab1ID = 1;
    const tab2ID = 2;
    const tab1InnerWindowID = 1001;
    const tab2InnerWindowID = 1002;
    profile.pages = [
      {
        tabID: tab1ID,
        innerWindowID: tab1InnerWindowID,
        url: 'https://tab1.example.com/',
        embedderInnerWindowID: 0,
      },
      {
        tabID: tab2ID,
        innerWindowID: tab2InnerWindowID,
        url: 'https://tab2.example.com/',
        embedderInnerWindowID: 0,
      },
    ];
    profile.threads[0].usedInnerWindowIDs = [tab1InnerWindowID];
    profile.threads[1].usedInnerWindowIDs = [tab1InnerWindowID];
    profile.threads[2].usedInnerWindowIDs = [tab1InnerWindowID];
    profile.threads[3].usedInnerWindowIDs = [tab2InnerWindowID];
    profile.threads[4].usedInnerWindowIDs = [tab2InnerWindowID];

    addRawMarkersToThread(profile.threads[2], profile.shared, [
      makeCompositorScreenshot(0.5),
    ]);
    addCompositorScreenshotSchemaIfNeeded(profile);

    const store = storeWithProfile(profile);
    const { dispatch, getState, resolveUpload, assertUploadSuccess } =
      setupFakeUploadsWithStore(store);

    dispatch(updateSharingOption('upload', 'includeScreenshots', true));
    dispatch(changeTabFilter(tab1ID));

    const globalTracksBefore = getGlobalTracks(getState());
    const pid200TrackIndex = globalTracksBefore.findIndex(
      (t) => t.type === 'process' && t.pid === '200'
    );
    const screenshotTrackIndex = globalTracksBefore.findIndex(
      (t) => t.type === 'screenshots'
    );
    expect(pid200TrackIndex).toBeGreaterThanOrEqual(0);
    expect(screenshotTrackIndex).toBeGreaterThanOrEqual(0);

    dispatch(hideGlobalTrack(pid200TrackIndex));
    dispatch(hideGlobalTrack(screenshotTrackIndex));

    expect(getHiddenGlobalTracks(getState())).toContain(screenshotTrackIndex);

    const publishAttempt = dispatch(attemptToPublish());
    resolveUpload(JWT_TOKEN);
    await assertUploadSuccess(publishAttempt);

    const globalTracksAfter = getGlobalTracks(getState());
    expect(
      globalTracksAfter.some((t) => t.type === 'process' && t.pid === '200')
    ).toBe(false);
    expect(
      globalTracksAfter.some((t) => t.type === 'process' && t.pid === '300')
    ).toBe(true);
    const newScreenshotTrackIndex = globalTracksAfter.findIndex(
      (t) => t.type === 'screenshots'
    );
    expect(newScreenshotTrackIndex).toBeGreaterThanOrEqual(0);

    expect(getHiddenGlobalTracks(getState())).toContain(
      newScreenshotTrackIndex
    );
  });

  describe('with zip files', function () {
    const setupZipFileTests = async () => {
      const { store } = await storeWithZipFile([
        'profile1.json',
        'profile2.json',
      ]);
      return setupFakeUploadsWithStore(store);
    };

    it('removes the zip viewer and only shows the profiler after upload', async function () {
      const { dispatch, getState, resolveUpload, assertUploadSuccess } =
        await setupZipFileTests();

      // Load and view a ZIP file.
      await dispatch(viewProfileFromPathInZipFile('profile1.json'));

      // Check that the initial state makes sense for viewing a zip file.
      expect(getHasZipFile(getState())).toEqual(true);
      expect(getDataSource(getState())).toEqual('from-file');
      expect(getProfileNameWithDefault(getState())).toEqual('profile1.json');

      // Upload the profile.
      const publishAttempt = dispatch(attemptToPublish());
      resolveUpload(JWT_TOKEN);
      await assertUploadSuccess(publishAttempt);

      // Now check that we are reporting as being a public single profile.
      expect(getHasZipFile(getState())).toEqual(false);
      expect(getDataSource(getState())).toEqual('public');
    });

    it('can revert viewing the original zip file state after publishing', async function () {
      const { dispatch, getState, resolveUpload, assertUploadSuccess } =
        await setupZipFileTests();

      // Load and view a ZIP file.
      await dispatch(viewProfileFromPathInZipFile('profile1.json'));

      // Now upload.
      const publishAttempt = dispatch(attemptToPublish());
      resolveUpload(JWT_TOKEN);
      await assertUploadSuccess(publishAttempt);

      // Now check that we are reporting as being a public single profile.
      expect(getHasZipFile(getState())).toEqual(false);
      expect(getDataSource(getState())).toEqual('public');
      expect(getPathInZipFileFromUrl(getState())).toEqual(null);
      expect(getProfileNameWithDefault(getState())).toEqual('profile1.json');

      // Revert the profile.
      await dispatch(revertToPrePublishedState());

      // Now check that we have reverted to the original profile.
      expect(getHasZipFile(getState())).toEqual(true);
      expect(getDataSource(getState())).toEqual('from-file');

      // Repeat this test with the other profile in the ZIP file.
      dispatch(returnToZipFileList());
      await dispatch(viewProfileFromPathInZipFile('profile2.json'));

      // Now upload the SECOND profile.
      const { resolveUpload: resolveUpload2 } = setupFakeUpload();
      const publishAttempt2 = dispatch(attemptToPublish());
      resolveUpload2(JWT_TOKEN);
      await assertUploadSuccess(publishAttempt2);

      // For the second profile, check that we are reporting as being a public
      // single profile.
      expect(getHasZipFile(getState())).toEqual(false);
      expect(getDataSource(getState())).toEqual('public');
      expect(getProfileNameWithDefault(getState())).toEqual('profile2.json');
    });
  });

  describe('store profile information in indexeddb', () => {
    // Some other basic use cases are also covered in the tests above.
    it('stores unsanitized profiles just fine', async () => {
      const { profile } = getProfileFromTextSamples('A  B  C  D  E');
      // This will prevent the profile from being sanitized by default when uploading.
      profile.meta.updateChannel = 'nightly';

      const store = storeWithProfile(profile);
      const { dispatch, getState, resolveUpload, assertUploadSuccess } =
        setupFakeUploadsWithStore(store);

      // Only the last range will be saved in IDB, as an information to display
      // in the list of profiles.
      dispatch(commitRange(1, 4)); // This will keep samples 1, 2, 3.
      dispatch(commitRange(2, 4)); // This will keep samples 2, 3.

      // This shouldn't be sanitized, but let's double check.
      expect(getRemoveProfileInformation(getState(), 'upload')).toBe(null);

      const publishAttempt = dispatch(attemptToPublish());
      resolveUpload(JWT_TOKEN);
      await assertUploadSuccess(publishAttempt);

      // The upload function doesn't wait for the data store to finish, but this
      // should still be fairly quick.
      const storedUploadedProfileInformation = await waitUntilData(() =>
        retrieveUploadedProfileInformationFromDb(BARE_PROFILE_TOKEN)
      );
      expect(storedUploadedProfileInformation).toMatchObject({
        jwtToken: JWT_TOKEN,
        profileToken: BARE_PROFILE_TOKEN,
        publishedRange: { start: 2, end: 4 },
        // The url indeed contains the information about the 2 ranges.
        urlPath: urlFromState(getUrlState(getState())),
      });

      // Checking the state directly, we make sure we have the 2 ranges stored
      // in the URL path as checked above.
      expect(getAllCommittedRanges(getState())).toEqual([
        { start: 1, end: 4 },
        { start: 2, end: 4 },
      ]);

      // And now, checking that we can retrieve this data when retrieving the
      // full list.
      expect(await listAllUploadedProfileInformationFromDb()).toEqual([
        storedUploadedProfileInformation,
      ]);
    });

    it('stores properly sanitized profiles', async () => {
      // We create a 5-sample profile, to be able to assert ranges later.
      const { profile } = getProfileFromTextSamples('A  B  C  D  E');
      // This will cause the profile to be sanitized by default when uploading.
      profile.meta.updateChannel = 'release';

      const store = storeWithProfile(profile);
      const { dispatch, getState, resolveUpload, assertUploadSuccess } =
        setupFakeUploadsWithStore(store);

      dispatch(commitRange(1, 4)); // This will keep samples 1, 2, 3.
      dispatch(commitRange(2, 4)); // This will keep samples 2, 3.

      // We want to sanitize by removing the full time range, keeping only the
      // commited range.
      // Profiles with updateChannel == 'release' are sanitized by
      // default, but let's make sure of that so that we don't have surprises in
      // the future.
      expect(
        getCheckedSharingOptions(getState(), 'upload').includeFullTimeRange
      ).toEqual(false);
      expect(getRemoveProfileInformation(getState(), 'upload')).toMatchObject({
        shouldFilterToCommittedRange: {
          start: 2,
          end: 4,
        },
      });

      const publishAttempt = dispatch(attemptToPublish());
      resolveUpload(JWT_TOKEN);
      await assertUploadSuccess(publishAttempt);

      // The upload function doesn't wait for the data store to finish, but this
      // should still be fairly quick.
      const storedUploadedProfileInformation = await waitUntilData(() =>
        retrieveUploadedProfileInformationFromDb(BARE_PROFILE_TOKEN)
      );
      expect(storedUploadedProfileInformation).toMatchObject({
        jwtToken: JWT_TOKEN,
        profileToken: BARE_PROFILE_TOKEN,
        // The "old" range is still kept in IDB, because that's what we want to
        // display in the UI, as an information to the user. However the URL
        // below won't contain any range.
        publishedRange: { start: 2, end: 4 },
        urlPath: urlFromState(getUrlState(getState())),
      });
      // Checking the state directly, we make sure we have no range stored in
      // the url path as checked above.
      expect(getAllCommittedRanges(getState())).toEqual([]);

      // And now, checking that we can retrieve this data when retrieving the
      // full list.
      expect(await listAllUploadedProfileInformationFromDb()).toEqual([
        storedUploadedProfileInformation,
      ]);
    });

    it('stores the information for the right upload when the user aborts and uploads again', async () => {
      const { profile } = getProfileFromTextSamples('A  B  C  D  E');
      // This will prevent the profile from being sanitized by default when uploading.
      profile.meta.updateChannel = 'nightly';

      const store = storeWithProfile(profile);
      const { dispatch, getState, assertUploadSuccess, waitUntilPhase } =
        setupFakeUploadsWithStore(store);

      // This sets up a second upload.
      const { resolveUpload: resolveUpload2 } = setupFakeUpload();

      // We need a new set of profileToken/JWT for the second upload.
      const secondBareProfileToken = 'ANOTHERHASH';
      // This token was built from jwt.io by setting a payload:
      // { "profileToken": "ANOTHERHASH" }.
      const secondJwtToken =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJwcm9maWxlVG9rZW4iOiJBTk9USEVSSEFTSCJ9.YvJbxRzTYb9oWArgZ9pQUPS6-bLTSvIQLopuQmqv2u4';

      dispatch(commitRange(1, 4)); // This will keep samples 1, 2, 3.

      // This shouldn't be sanitized, but let's double check.
      expect(getRemoveProfileInformation(getState(), 'upload')).toBe(null);

      const publishAttempt1 = dispatch(attemptToPublish());

      // After all, the user wants to sanitize. So they abort first then attempt
      // to publish again.
      // This is a bit of a hack for tests, to make sure we'll resolve the right
      // call. Indeed we need to make sure that the first attempt is the first
      // to call uploadBinaryProfileData. Waiting for the 'uploading' phase
      // accomplishes that.
      await waitUntilPhase('uploading');

      // First, we abort.
      const abortFunction = getAbortFunction(getState());
      abortFunction();

      // Then we check new options to sanitize the profile, and attempt a new publish.
      dispatch(updateSharingOption('upload', 'includeFullTimeRange', false));
      expect(getRemoveProfileInformation(getState(), 'upload')).toMatchObject({
        shouldFilterToCommittedRange: { start: 1, end: 4 },
      });
      const publishAttempt2 = dispatch(attemptToPublish());

      resolveUpload2(secondJwtToken);
      await assertUploadSuccess(publishAttempt2);

      // Because the first upload was stopped, the result sould be false.
      expect(await publishAttempt1).toBe(false);

      // Now let's check the data stored in the IDB is correct.
      // The second request should have been stored just fine.
      const secondRequestData = await waitUntilData(() =>
        retrieveUploadedProfileInformationFromDb(secondBareProfileToken)
      );
      expect(secondRequestData).toMatchObject({
        jwtToken: secondJwtToken,
        profileToken: secondBareProfileToken,
        publishedRange: { start: 1, end: 4 },
        // This is the second request so this should have the final state no
        // matter what.
        urlPath: urlFromState(getUrlState(getState())),
      });

      // This is the first request, it hasn't been added because the request was
      // aborted before the end.
      const firstRequestData =
        await retrieveUploadedProfileInformationFromDb(BARE_PROFILE_TOKEN);
      expect(firstRequestData).toBe(null);

      // And now, checking that we can retrieve this data when retrieving the
      // full list. The second profile comes first because it was answered
      // first.
      expect(await listAllUploadedProfileInformationFromDb()).toEqual([
        secondRequestData,
      ]);
    });
  });
});
