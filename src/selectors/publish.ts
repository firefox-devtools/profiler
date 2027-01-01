/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { createSelector } from 'reselect';
import clamp from 'clamp';

import {
  getProfile,
  getProfileRootRange,
  getCommittedRange,
  getGlobalTracks,
  getLocalTracksByPid,
  getHasPreferenceMarkers,
  getContainsPrivateBrowsingInformation,
  getHasJSTracingArgumentValues,
  getThreads,
  getMarkerSchemaByName,
  getStackTable,
  getIdleCategoryIndex,
  getSourceAddressProofs,
} from './profile';
import {
  sanitizePII,
  getShouldSanitizeByDefault as getShouldSanitizeByDefaultImpl,
  type SanitizeProfileResult,
} from '../profile-logic/sanitize';
import {
  buildSourceFileTree,
  computeFetchableSources,
  computeShareableSources,
  computeExcludedSources,
  computeSourceCodeSharingCandidates,
  computeSourceCodeSharingFiles,
  filterSourceCodeSharingCandidates,
  computeSourceCodeSharingStats,
  computeSourceCodeSharingSummary,
  computeSourceContentsForSharing,
  computeSourcesForThreads,
  computeSourceTreeRootWeights,
  OFFERED_SOURCE_SHARING_PRESETS,
  setSharedSourceCode,
} from '../profile-logic/source-sharing';
import { getSourceCodeCache } from './code';
import { getBrowserConnection } from './app';
import { serverMightSupportSource } from '../utils/fetch-source';
import { ensureExists } from '../utils/types';
import { formatNumber } from '../utils/format-numbers';
import {
  getDataSource,
  getHiddenGlobalTracks,
  getHiddenLocalTracksByPid,
  getIsBottomBoxOpen,
  getSelectedThreadIndexesOrNull,
  getSourceViewSourceIndex,
  getSymbolServerUrl,
} from './url-state';

import type {
  PublishState,
  UploadState,
  UploadPhase,
  State,
  Selector,
  DangerousSelectorWithArguments,
  CheckedSharingOptions,
  SharingMode,
  RemoveProfileInformation,
  DerivedMarkerInfo,
  ThreadIndex,
  CounterIndex,
  SanitizedProfileEncodingState,
  IndexIntoSourceTable,
  SourceCodeFetchState,
  SourceCodeSharingCandidate,
  SourceCodeSharingFile,
  SourceCodeSharingStats,
  SourceCodeSharingSummary,
  SourceCodeFetchSource,
  SourceFileTreeNode,
  OfferedSourceSharingPreset,
  SourceSharingPreset,
  PublishProfileFormat,
} from 'firefox-profiler/types';
import { getThreadSelectors } from './per-thread';

export const getPublishState: Selector<PublishState> = (state) => state.publish;

/**
 * Build one memoized selector per sharing mode, so that the download and upload
 * panels don't evict each other's results.
 */
function _perSharingMode<T>(
  makeSelector: (mode: SharingMode) => Selector<T>
): DangerousSelectorWithArguments<T, SharingMode> {
  const selectors: Record<SharingMode, Selector<T>> = {
    download: makeSelector('download'),
    upload: makeSelector('upload'),
  };
  return (state, mode) => selectors[mode](state);
}

export const getCheckedSharingOptions: DangerousSelectorWithArguments<
  CheckedSharingOptions,
  SharingMode
> = (state, mode) => getPublishState(state).checkedSharingOptions[mode];

/**
 * The file name for a saved profile, without the extension.
 */
export const getFilenameStem: Selector<string> = createSelector(
  getProfile,
  getProfileRootRange,
  (profile, rootRange) => {
    const { startTime, product } = profile.meta;

    // Pad single digit numbers with a 0.
    const pad = (x: number) => (x < 10 ? `0${x}` : `${x}`);

    // Compute the date string.
    const date = new Date(startTime + rootRange.start);
    const year = pad(date.getFullYear());
    const month = pad(date.getMonth() + 1);
    const day = pad(date.getDate());
    const hour = pad(date.getHours());
    const min = pad(date.getMinutes());
    const dateString = `${year}-${month}-${day} ${hour}.${min}`;

    return `${product} ${dateString} profile`;
  }
);

const getSourceContentsForSharing: Selector<Map<IndexIntoSourceTable, string>> =
  createSelector(
    getProfile,
    getSourceCodeCache,
    computeSourceContentsForSharing
  );

const getSourceCodeSharingCandidates: Selector<SourceCodeSharingCandidate[]> =
  createSelector(getProfile, computeSourceCodeSharingCandidates);

// The symbolication API is only asked for sources through the browser, or
// when the symbol server runs locally, since the public one doesn't have them.
const getCanQuerySymbolServerForSources: Selector<boolean> = createSelector(
  getSymbolServerUrl,
  serverMightSupportSource
);

const getHasBrowserConnection: Selector<boolean> = (state) =>
  getBrowserConnection(state) !== null;

// The browser only serves JS sources to the tab that captured the profile.
const getCanGetJSSourcesFromBrowser: Selector<boolean> = (state) =>
  getBrowserConnection(state) !== null &&
  getDataSource(state) === 'from-browser';

const getFetchableSources: Selector<
  Map<IndexIntoSourceTable, SourceCodeFetchSource>
> = createSelector(
  getProfile,
  getSourceAddressProofs,
  getHasBrowserConnection,
  getCanQuerySymbolServerForSources,
  getCanGetJSSourcesFromBrowser,
  computeFetchableSources
);

const getFailedSources: Selector<ReadonlySet<IndexIntoSourceTable>> =
  createSelector(getSourceCodeCache, (cache) => {
    const failed = new Set<IndexIntoSourceTable>();
    for (const [sourceIndex, status] of cache) {
      if (status.type === 'ERROR') {
        failed.add(sourceIndex);
      }
    }
    return failed;
  });

// The files listed in the panel: the ones that make it into the sanitized
// profile. The ones whose contents would give away what the sharing options
// remove are listed as excluded.
export const getSourceCodeSharingFiles: DangerousSelectorWithArguments<
  SourceCodeSharingFile[],
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    getSourceCodeSharingCandidates,
    (state: State) => getCheckedSharingOptions(state, mode),
    (state: State) =>
      _getSanitizedProfileWithoutSourceCode(state, mode).translationMaps,
    getSourceContentsForSharing,
    getFetchableSources,
    getFailedSources,
    (
      candidates,
      sharingOptions,
      translationMaps,
      contents,
      fetchableSources,
      failedSources
    ) =>
      computeSourceCodeSharingFiles(
        filterSourceCodeSharingCandidates(
          candidates,
          translationMaps?.oldSourceToNewSourcePlusOne ?? null
        ),
        sharingOptions,
        contents,
        fetchableSources,
        failedSources
      )
  )
);

// The files the user can pick: downloaded, or fetchable when sharing.
export const getShareableSources: DangerousSelectorWithArguments<
  ReadonlySet<IndexIntoSourceTable>,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) => getSourceCodeSharingFiles(state, mode),
    computeShareableSources
  )
);

export const getSourceCodeSharingStats: DangerousSelectorWithArguments<
  SourceCodeSharingStats,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) => getSourceCodeSharingFiles(state, mode),
    computeSourceCodeSharingStats
  )
);

export const getHasSourceCodeToShare: DangerousSelectorWithArguments<
  boolean,
  SharingMode
> = (state, mode) => getSourceCodeSharingFiles(state, mode).length > 0;

// Walking the stacks is costly, so it doesn't depend on the sharing options or
// on which files are loaded.
const getSourcesOnSelectedThreads: Selector<ReadonlySet<IndexIntoSourceTable>> =
  createSelector(
    getProfile,
    // A navigation can replace the UrlState and drop the thread selection.
    getSelectedThreadIndexesOrNull,
    (profile, threadIndexes) =>
      threadIndexes === null
        ? new Set<IndexIntoSourceTable>()
        : computeSourcesForThreads(profile, threadIndexes)
  );

export const getSourceFilesForSelectedThreads: DangerousSelectorWithArguments<
  ReadonlySet<IndexIntoSourceTable>,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    getSourcesOnSelectedThreads,
    (state: State) => getShareableSources(state, mode),
    _intersect
  )
);

const getWebCodeSources: Selector<ReadonlySet<IndexIntoSourceTable>> =
  createSelector(
    getSourceCodeSharingCandidates,
    (candidates) =>
      new Set(
        candidates
          .filter((candidate) => candidate.isWebCode)
          .map((candidate) => candidate.sourceIndex)
      )
  );

// The "Web code from the selected threads" preset.
const getSourceFilesForWebCode: DangerousSelectorWithArguments<
  ReadonlySet<IndexIntoSourceTable>,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) => getSourceFilesForSelectedThreads(state, mode),
    getWebCodeSources,
    _intersect
  )
);

// Whether the sharing options leave out web code that ran on the selected
// threads, and that could be picked otherwise.
export const getHasExcludedWebCodeOnSelectedThreads: DangerousSelectorWithArguments<
  boolean,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    getSourcesOnSelectedThreads,
    (state: State) => getSourceCodeSharingFiles(state, mode),
    getWebCodeSources,
    (sourcesOnThreads, files, webCodeSources) => {
      for (const sourceIndex of computeExcludedSources(files)) {
        if (
          webCodeSources.has(sourceIndex) &&
          sourcesOnThreads.has(sourceIndex)
        ) {
          return true;
        }
      }
      return false;
    }
  )
);

const getSourceTreeRootWeights: Selector<Map<string, number>> = createSelector(
  getProfile,
  getStackTable,
  getSourceCodeSharingCandidates,
  getIdleCategoryIndex,
  computeSourceTreeRootWeights
);

export const getSourceFileTree: DangerousSelectorWithArguments<
  SourceFileTreeNode[],
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) => getSourceCodeSharingFiles(state, mode),
    getSourceTreeRootWeights,
    buildSourceFileTree
  )
);

// The "Current file" preset: the file in the source view, if it's shareable.
export const getSourceFilesForCurrentFile: DangerousSelectorWithArguments<
  ReadonlySet<IndexIntoSourceTable>,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) => getShareableSources(state, mode),
    getSourceViewSourceIndex,
    (shareableSources, sourceViewSourceIndex) =>
      sourceViewSourceIndex !== null &&
      shareableSources.has(sourceViewSourceIndex)
        ? new Set([sourceViewSourceIndex])
        : new Set<IndexIntoSourceTable>()
  )
);

// The selection the panel starts from. The source view keeps its file after
// the bottom box is closed, so only start from it while it's still visible.
export const getDefaultSourceFilesToShare: DangerousSelectorWithArguments<
  ReadonlySet<IndexIntoSourceTable>,
  SharingMode
> = (state, mode) =>
  getIsBottomBoxOpen(state)
    ? getSourceFilesForCurrentFile(state, mode)
    : new Set<IndexIntoSourceTable>();

export const getSourceFilesToShare: DangerousSelectorWithArguments<
  ReadonlySet<IndexIntoSourceTable>,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) =>
      getPublishState(state).sourceFileSelection[mode]?.sourceIndexes ??
      getPublishState(state).defaultSourceFiles[mode],
    (state: State) => getShareableSources(state, mode),
    (storedSelection, shareableSources) =>
      _intersect(storedSelection, shareableSources)
  )
);

function _areSetsEqual<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const value of a) {
    if (!b.has(value)) {
      return false;
    }
  }
  return true;
}

function _intersect<T>(
  a: ReadonlySet<T>,
  b: { has(value: T): boolean }
): Set<T> {
  const result = new Set<T>();
  for (const value of a) {
    if (b.has(value)) {
      result.add(value);
    }
  }
  return result;
}

// The files behind every offered preset.
export const getSourceFilesForPresets: DangerousSelectorWithArguments<
  Record<OfferedSourceSharingPreset, ReadonlySet<IndexIntoSourceTable>>,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) => getSourceFilesForCurrentFile(state, mode),
    (state: State) => getSourceFilesForWebCode(state, mode),
    (state: State) => getSourceFilesForSelectedThreads(state, mode),
    (state: State) => getShareableSources(state, mode),
    (
      currentFile,
      webCode,
      selectedThreads,
      allFiles
    ): Record<
      OfferedSourceSharingPreset,
      ReadonlySet<IndexIntoSourceTable>
    > => ({
      'current-file': currentFile,
      'web-code': webCode,
      'selected-threads': selectedThreads,
      'all-files': allFiles,
    })
  )
);

// The offered preset that the selection matches, or 'custom'. Presets that
// select nothing never match. When several presets select the same files, the
// one the user picked wins, then the narrowest one.
export const getActiveSourceSharingPreset: DangerousSelectorWithArguments<
  SourceSharingPreset,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) => getSourceFilesToShare(state, mode),
    (state: State) => getSourceFilesForPresets(state, mode),
    (state: State) =>
      getPublishState(state).sourceFileSelection[mode]?.preset ?? null,
    (selection, filesForPresets, pickedPreset): SourceSharingPreset => {
      const matches = (preset: OfferedSourceSharingPreset) =>
        filesForPresets[preset].size > 0 &&
        _areSetsEqual(selection, filesForPresets[preset]);
      if (pickedPreset !== null && matches(pickedPreset)) {
        return pickedPreset;
      }
      return OFFERED_SOURCE_SHARING_PRESETS.find(matches) ?? 'custom';
    }
  )
);

export const getSourceCodeSharingSummary: DangerousSelectorWithArguments<
  SourceCodeSharingSummary,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    getSourceContentsForSharing,
    (state: State) => getSourceFilesToShare(state, mode),
    computeSourceCodeSharingSummary
  )
);

// The picked files whose contents we don't have yet. They get fetched when
// sharing, or when the user asks for it.
export const getSourceFilesToFetch: DangerousSelectorWithArguments<
  ReadonlySet<IndexIntoSourceTable>,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) => getSourceFilesToShare(state, mode),
    getSourceContentsForSharing,
    (selection, contents) => {
      const toFetch = new Set<IndexIntoSourceTable>();
      for (const sourceIndex of selection) {
        if (!contents.has(sourceIndex)) {
          toFetch.add(sourceIndex);
        }
      }
      return toFetch;
    }
  )
);

export const getSourceCodeFetchState: DangerousSelectorWithArguments<
  SourceCodeFetchState,
  SharingMode
> = (state, mode) => getPublishState(state).sourceCodeFetch[mode];

export const getRemoveProfileInformation: DangerousSelectorWithArguments<
  RemoveProfileInformation | null,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) => getCheckedSharingOptions(state, mode),
    getProfile,
    getCommittedRange,
    getHiddenGlobalTracks,
    getHiddenLocalTracksByPid,
    getGlobalTracks,
    getLocalTracksByPid,
    getHasPreferenceMarkers,
    getContainsPrivateBrowsingInformation,
    getHasJSTracingArgumentValues,
    (
      checkedSharingOptions,
      profile,
      committedRange,
      hiddenGlobalTracks,
      hiddenLocalTracksByPid,
      globalTracks,
      localTracksByPid,
      hasPreferenceMarkers,
      containsPrivateBrowsingInformation,
      hasArgumentValues
    ) => {
      let isIncludingEverything = true;
      for (const [prop, value] of Object.entries(checkedSharingOptions)) {
        // Do not include preference values, private browsing, or argument
        // values checkboxes if they're hidden. Even though
        // `includePreferenceValues` is not taken into account, it is false, if
        // the profile updateChannel is not nightly or custom build.
        if (prop === 'includePreferenceValues' && !hasPreferenceMarkers) {
          continue;
        }
        if (
          prop === 'includePrivateBrowsingData' &&
          !containsPrivateBrowsingInformation
        ) {
          continue;
        }
        if (prop === 'includeArgumentValues' && !hasArgumentValues) {
          continue;
        }
        isIncludingEverything = isIncludingEverything && value;
      }
      if (isIncludingEverything) {
        // No sanitization is happening, bail out early.
        return null;
      }

      // Find all of the thread indexes that are hidden.
      const shouldRemoveThreads = new Set<ThreadIndex>();
      const shouldRemoveCounters = new Set<CounterIndex>();
      if (!checkedSharingOptions.includeHiddenThreads) {
        for (const globalTrackIndex of hiddenGlobalTracks) {
          const globalTrack = globalTracks[globalTrackIndex];
          if (globalTrack.type === 'process') {
            if (globalTrack.mainThreadIndex !== null) {
              // This is a process thread that has been hidden.
              shouldRemoveThreads.add(globalTrack.mainThreadIndex);
            }

            // Also add all of the children threads, as they are hidden as well.
            const localTracks = ensureExists(
              localTracksByPid.get(globalTrack.pid),
              'Expected to be able to get a local track by PID.'
            );
            for (const localTrack of localTracks) {
              if (localTrack.type === 'thread') {
                shouldRemoveThreads.add(localTrack.threadIndex);
              }
            }
          }
        }

        // Add all of the local tracks that have been hidden.
        for (const [pid, hiddenLocalTrackIndexes] of hiddenLocalTracksByPid) {
          const localTracks = ensureExists(
            localTracksByPid.get(pid),
            'Expected to be able to get a local track by PID'
          );
          for (const hiddenLocalTrackIndex of hiddenLocalTrackIndexes) {
            const localTrack = localTracks[hiddenLocalTrackIndex];
            if (localTrack.type === 'thread') {
              shouldRemoveThreads.add(localTrack.threadIndex);
            } else if (
              'counterIndex' in localTrack &&
              typeof localTrack.counterIndex === 'number'
            ) {
              shouldRemoveCounters.add(localTrack.counterIndex);
            }
          }
        }
      }

      return {
        shouldFilterToCommittedRange: checkedSharingOptions.includeFullTimeRange
          ? null
          : committedRange,
        shouldRemoveUrls: !checkedSharingOptions.includeUrls,
        shouldRedactLogSecrets: mode === 'upload',
        shouldRemoveThreadsWithScreenshots: new Set<ThreadIndex>(
          checkedSharingOptions.includeScreenshots
            ? []
            : profile.threads.map(
                (_: any, threadIndex: ThreadIndex) => threadIndex
              )
        ),
        shouldRemoveThreads,
        shouldRemoveCounters,
        shouldRemoveExtensions: !checkedSharingOptions.includeExtension,
        shouldRemovePreferenceValues:
          !checkedSharingOptions.includePreferenceValues,
        shouldRemovePrivateBrowsingData:
          !checkedSharingOptions.includePrivateBrowsingData,
        shouldRemoveArgumentValues:
          !checkedSharingOptions.includeArgumentValues,
      };
    }
  )
);

/**
 * The derived markers are needed for profile sanitization, but they are also
 * needed for each thread. This means that we can't use the createSelector
 * mechanism to properly memoize the component. We need access to the full state
 * and to the individual threads. This function therefore implements some simple
 * memoization behavior on the current list of threads.
 */
let _threads: any = null;
let _derivedMarkerInfo: DerivedMarkerInfo[] | null = null;
function getDerivedMarkerInfoForAllThreads(state: State): DerivedMarkerInfo[] {
  const threads = getThreads(state);
  if (_threads !== threads || _derivedMarkerInfo === null) {
    _threads = threads;
    _derivedMarkerInfo = getThreads(state).map(
      (_: any, threadIndex: ThreadIndex) =>
        getThreadSelectors(threadIndex).getDerivedMarkerInfo(state)
    );
  }
  return _derivedMarkerInfo;
}

/**
 * The traced values buffers are needed for profile sanitization when filtering
 * argument values to a time range. Similar memoization approach as above.
 */
let _threadsForBuffers: any = null;
let _tracedValuesBuffers: Array<ArrayBuffer | undefined> | null = null;
function getTracedValuesBuffersForAllThreads(
  state: State
): Array<ArrayBuffer | undefined> {
  const threads = getThreads(state);
  if (_threadsForBuffers !== threads || _tracedValuesBuffers === null) {
    _threadsForBuffers = threads;
    _tracedValuesBuffers = threads.map((_: any, threadIndex: ThreadIndex) =>
      getThreadSelectors(threadIndex).getTracedValuesBuffer(state)
    );
  }
  return _tracedValuesBuffers;
}

/**
 * Run the profile sanitization step, and also get information about how any
 * UrlState needs to be updated, with things like mapping thread indexes,
 * or providing a new committed range. The picked source code is added
 * afterwards, so that picking files doesn't sanitize the profile again, and so
 * that the panel only lists the files that are still in it.
 */
const _getSanitizedProfileWithoutSourceCode: DangerousSelectorWithArguments<
  SanitizeProfileResult,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    getProfile,
    getDerivedMarkerInfoForAllThreads,
    getTracedValuesBuffersForAllThreads,
    (state: State) => getRemoveProfileInformation(state, mode),
    getMarkerSchemaByName,
    sanitizePII
  )
);

// The sanitized profile with only the picked source contents in it. Adding
// them doesn't reindex anything, so it doesn't turn an unsanitized upload into
// a sanitized one.
export const getSanitizedProfile: DangerousSelectorWithArguments<
  SanitizeProfileResult,
  SharingMode
> = _perSharingMode((mode) =>
  createSelector(
    (state: State) => _getSanitizedProfileWithoutSourceCode(state, mode),
    getSourceContentsForSharing,
    (state: State) => getSourceFilesToShare(state, mode),
    (sanitizeResult, contents, selectedSourceIndexes) => {
      const profile = setSharedSourceCode(
        sanitizeResult.profile,
        contents,
        selectedSourceIndexes,
        sanitizeResult.translationMaps?.oldSourceToNewSourcePlusOne ?? null
      );
      return profile === sanitizeResult.profile
        ? sanitizeResult
        : { ...sanitizeResult, profile };
    }
  )
);

export function getSanitizedProfileEncodingState(
  state: State,
  mode: SharingMode,
  format: PublishProfileFormat
): SanitizedProfileEncodingState {
  return getPublishState(state).sanitizedProfileEncodingState[mode][format];
}

const _initialEncodingState: SanitizedProfileEncodingState = {
  phase: 'INITIAL',
};

/**
 * Like getSanitizedProfileEncodingState, but an encoding of an earlier
 * sanitized profile counts as INITIAL. Use it for a format that isn't encoded
 * again each time the sanitized profile changes.
 */
export function getCurrentSanitizedProfileEncodingState(
  state: State,
  mode: SharingMode,
  format: PublishProfileFormat
): SanitizedProfileEncodingState {
  const encodingState = getSanitizedProfileEncodingState(state, mode, format);
  if (
    encodingState.phase !== 'INITIAL' &&
    encodingState.sanitizedProfile !== getSanitizedProfile(state, mode).profile
  ) {
    return _initialEncodingState;
  }
  return encodingState;
}

export const getUploadState: Selector<UploadState> = (state) =>
  getPublishState(state).upload;

export const getUploadPhase: Selector<UploadPhase> = (state) =>
  getUploadState(state).phase;

/**
 * The options of the share panel stay fixed while its upload is running. The
 * save panel has its own options, which the upload doesn't use.
 */
export const getAreSharingOptionsLocked: DangerousSelectorWithArguments<
  boolean,
  SharingMode
> = (state, mode) => {
  const uploadPhase = getUploadPhase(state);
  return (
    mode === 'upload' &&
    (uploadPhase === 'uploading' || uploadPhase === 'compressing')
  );
};

export const getUploadGeneration: Selector<number> = (state) =>
  getUploadState(state).generation;

export const getUploadProgress: Selector<number> = createSelector(
  getUploadState,
  ({ uploadProgress }) =>
    // Create a minimum value of 0.1 so that there is at least some user feedback
    // that the upload started, and a maximum value of 0.95 so that the user
    // doesn't wait with a full bar (there's still some work to do after the
    // uplod succeeds).
    clamp(uploadProgress, 0.1, 0.95)
);

export const getUploadError: Selector<Error | unknown> = (state) =>
  getUploadState(state).error;

export const getUploadProgressString: Selector<string> = createSelector(
  getUploadProgress,
  (progress) => formatNumber(progress, 0, 0, 'percent')
);

export const getAbortFunction: Selector<() => void> = (state) =>
  getUploadState(state).abortFunction;

export const getShouldSanitizeByDefault: Selector<boolean> = createSelector(
  getProfile,
  getShouldSanitizeByDefaultImpl
);

export const getPrePublishedState: Selector<null | State> = (state) =>
  getPublishState(state).prePublishedState;

export const getHasPrePublishedState: Selector<boolean> = (state) =>
  Boolean(getPrePublishedState(state));

export const getIsHidingStaleProfile: Selector<boolean> = (state) =>
  getPublishState(state).isHidingStaleProfile;

export const getHasSanitizedProfile: Selector<boolean> = (state) =>
  getPublishState(state).hasSanitizedProfile;
