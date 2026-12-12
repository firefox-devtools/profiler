/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import { stripIndent } from 'common-tags';

import { uploadBinaryProfileData } from 'firefox-profiler/profile-logic/profile-store';
import { sendAnalytics } from 'firefox-profiler/utils/analytics';
import type { SanitizeProfileResult } from 'firefox-profiler/profile-logic/sanitize';
import {
  getUploadGeneration,
  getSanitizedProfile,
  getRemoveProfileInformation,
  getPrePublishedState,
  getSanitizedProfileEncodingState,
  getSourceFilesToFetch,
  getDefaultSourceFilesToShare,
  getSourceCodeFetchState,
  getSourceFilesForPresets,
  getSourceFilesToShare,
  getHasExcludedWebCodeOnSelectedThreads,
  getActiveSourceSharingPreset,
  getPublishState,
  getShareableSources,
} from 'firefox-profiler/selectors/publish';
import { fetchSourceCode } from './code';
import {
  findNarrowestNonEmptyPreset,
  findNarrowestPresetWithAnyOf,
} from 'firefox-profiler/profile-logic/source-sharing';
import {
  getDataSource,
  getProfileNameForStorage,
  getUrlPredictor,
  getGlobalTrackOrder,
  getHiddenGlobalTracks,
  getHiddenLocalTracksByPid,
  getLocalTrackOrderByPid,
  getTabFilter,
} from 'firefox-profiler/selectors/url-state';
import {
  getProfile,
  getZeroAt,
  getCommittedRange,
  getGlobalTracks,
  getLocalTracksByPid,
} from 'firefox-profiler/selectors/profile';
import { viewProfile } from './receive-profile';
import {
  assertExhaustiveCheck,
  ensureExists,
} from 'firefox-profiler/utils/types';
import { extractProfileTokenFromJwt } from 'firefox-profiler/utils/jwt';
import { withHistoryReplaceStateSync } from 'firefox-profiler/app-logic/url-handling';
import { persistUploadedProfileInformationToDb } from 'firefox-profiler/app-logic/uploaded-profiles-db';
import {
  computeGlobalTracks,
  computeLocalTracksByPid,
  computeOldTrackIndexToNewTrackIndexMap,
  computeHiddenTracksAfterSanitization,
  computeTrackOrderAfterSanitization,
} from 'firefox-profiler/profile-logic/tracks';
import {
  computeInnerWindowIDToTabMap,
  computeOldCounterIndexToNew,
  computeTabToThreadIndexesMap,
} from 'firefox-profiler/profile-logic/profile-data';

import type {
  Action,
  ThunkAction,
  CheckedSharingOptions,
  StartEndRange,
  State,
  Profile,
  Pid,
  TrackIndex,
  ProfileIndexTranslationMaps,
  ProfileEncodingResult,
  SharingMode,
  PublishProfileFormat,
  IndexIntoSourceTable,
  OfferedSourceSharingPreset,
  SourceCodeExclusion,
} from 'firefox-profiler/types';
import {
  encodeProfile,
  type ProfileFileFormat,
} from 'firefox-profiler/profile-logic/profile-file-encoding';

export function publishPanelOpened(mode: SharingMode): ThunkAction<void> {
  return (dispatch, getState) => {
    dispatch({
      type: 'PUBLISH_PANEL_OPENED',
      mode,
      defaultSourceFiles: getDefaultSourceFilesToShare(getState(), mode),
    });
  };
}

export function updateSharingOption(
  mode: SharingMode,
  slug: keyof CheckedSharingOptions,
  value: boolean
): Action {
  return {
    type: 'UPDATE_SHARING_OPTION',
    mode,
    slug,
    value,
  };
}

/**
 * Replace the set of source files whose contents will be part of the shared
 * profile. The publish panel's file tree passes the full new set, rather than a
 * single file, because checking a directory row toggles all the files below it.
 * `preset` is the preset the files come from, if any.
 */
export function updateSourceFilesToShare(
  mode: SharingMode,
  sourceIndexes: ReadonlySet<IndexIntoSourceTable>,
  preset: OfferedSourceSharingPreset | null = null
): Action {
  return {
    type: 'UPDATE_SOURCE_FILES_TO_SHARE',
    mode,
    sourceIndexes,
    preset,
  };
}

export function sanitizedProfileEncodingStarted(
  mode: SharingMode,
  format: PublishProfileFormat,
  sanitizedProfile: Profile,
  encodingPromise: Promise<ProfileEncodingResult>
): Action {
  return {
    type: 'SANITIZED_PROFILE_ENCODING_STARTED',
    mode,
    format,
    sanitizedProfile,
    encodingPromise,
  };
}

export function sanitizedProfileEncodingCompleted(
  mode: SharingMode,
  format: PublishProfileFormat,
  sanitizedProfile: Profile,
  profileData: Blob
): Action {
  return {
    type: 'SANITIZED_PROFILE_ENCODING_COMPLETED',
    mode,
    format,
    sanitizedProfile,
    profileData,
  };
}

export function sanitizedProfileEncodingFailed(
  mode: SharingMode,
  format: PublishProfileFormat,
  sanitizedProfile: Profile,
  error: Error
): Action {
  return {
    type: 'SANITIZED_PROFILE_ENCODING_FAILED',
    mode,
    format,
    sanitizedProfile,
    error,
  };
}

export function uploadCompressionStarted(abortFunction: () => void): Action {
  return {
    type: 'UPLOAD_COMPRESSION_STARTED',
    abortFunction,
  };
}

/**
 * Start uploading the profile, but save an abort function to be able to cancel it.
 */
export function uploadStarted(): Action {
  return {
    type: 'UPLOAD_STARTED',
  };
}

/**
 * As the profile uploads, remember the amount that has been uploaded so that the UI
 * can reflect the progress.
 */
export function updateUploadProgress(uploadProgress: number): Action {
  return {
    type: 'UPDATE_UPLOAD_PROGRESS',
    uploadProgress,
  };
}

/**
 * A profile upload failed.
 */
export function uploadFailed(error: unknown): Action {
  return { type: 'UPLOAD_FAILED', error };
}

// This function stores information about the published profile, depending on
// various states. Especially it handles the case that we sanitized part of the
// profile. The sanitized information is passed along because it can be costly
// to rerun in case the selectors have been invalidated.
// Note that the returned promise won't ever be rejected, all errors are handled
// here.
async function persistJustUploadedProfileInformationToDb(
  profileToken: string,
  jwtToken: string | null,
  sanitizedInformation: SanitizeProfileResult,
  prepublishedState: State
): Promise<void> {
  if (process.env.NODE_ENV === 'test' && !window.indexedDB) {
    // In tests where we're not especially testing this behavior, we may still
    // want to test behavior related to publication. In that case we won't
    // always have the indexeddb mock, so let's opt-out of the indexeddb-related
    // behavior.
    return;
  }

  const zeroAt = getZeroAt(prepublishedState);
  const adjustRange = (range: StartEndRange) => ({
    start: range.start - zeroAt,
    end: range.end - zeroAt,
  });

  // We'll persist any computed profileName, because we may lose it otherwise
  // (This is the case with zip files).
  const profileName = getProfileNameForStorage(prepublishedState);

  // The url predictor returns the URL that would be serialized out of the state
  // resulting of the actions passed in argument.
  // We need this here because the action of storing the profile data in the DB
  // happens before the sanitization really happens in the main state, so we
  // need to simulate it.
  const urlPredictor = getUrlPredictor(prepublishedState);
  let predictedUrl;

  const removeProfileInformation = getRemoveProfileInformation(
    prepublishedState,
    'upload'
  );
  if (removeProfileInformation) {
    // In case you wonder, committedRanges is either an empty array (if the
    // range was sanitized) or `null` (otherwise).
    const { committedRanges, translationMaps } = sanitizedInformation;

    // Predicts the URL we'll have after local sanitization.
    predictedUrl = urlPredictor(
      profileSanitized(
        profileToken,
        committedRanges,
        translationMaps,
        profileName,
        null /* prepublished State */
      )
    );
  } else {
    // Predicts the URL we'll have after the process is finished.
    predictedUrl = urlPredictor(
      profilePublished(profileToken, profileName, null /* prepublished State */)
    );
  }

  const profileMeta = getProfile(prepublishedState).meta;

  try {
    await persistUploadedProfileInformationToDb({
      profileToken,
      jwtToken,
      publishedDate: new Date(),
      name: profileName,
      preset: null, // This is unused for now.
      meta: {
        // We don't put the full meta object, but only what we need, so that we
        // won't have unexpected compatibility problems in the future, if the meta
        // object changes. By being explicit we make sure this will be handled.
        product: profileMeta.product,
        abi: profileMeta.abi,
        platform: profileMeta.platform,
        toolkit: profileMeta.toolkit,
        misc: profileMeta.misc,
        oscpu: profileMeta.oscpu,
        updateChannel: profileMeta.updateChannel,
        appBuildID: profileMeta.appBuildID,
      },
      urlPath: predictedUrl,
      publishedRange:
        removeProfileInformation &&
        removeProfileInformation.shouldFilterToCommittedRange
          ? adjustRange(removeProfileInformation.shouldFilterToCommittedRange)
          : adjustRange(getCommittedRange(prepublishedState)),
    });
  } catch (e) {
    // In the future we'll probably want to show a warning somewhere in the
    // UI (see issue #2670). But for now we'll just display messages to the
    // console.
    if (e.name === 'InvalidStateError') {
      // It's very likely we are in private mode, so let's catch and ignore it.
      // We can remove this check once Firefox stops erroring,
      // see https://bugzilla.mozilla.org/show_bug.cgi?id=1639542
      console.error(
        stripIndent`
          A DOMException 'InvalidStateError' was thrown when storing the profile data to a local indexedDB.
          Are you in private mode?
          We'll ignore the error, but you won't be able to act on this profile's data in the future.
        `
      );
    } else {
      console.error(
        'An error was thrown while storing the profile data to a local indexedDB.',
        e
      );
    }
  }
}

function unwrapEncodedProfile(encodingResult: ProfileEncodingResult): Blob {
  if (encodingResult.type === 'ERROR') {
    throw encodingResult.error;
  }
  return encodingResult.profileData;
}

/**
 * Kick off "encoding" of the sanitized profile. Specifically this means:
 * - Compute the sanitized profile
 * - Serialize the profile to a buffer
 * - Kick off the asynchronous compression of the buffer
 *
 * The asynchronous compression can take a few seconds, so we kick it off
 * immediately when the download or share panel is opened. The in-flight
 * compression is tracked in the redux state, so reopening the panel or
 * pressing Upload reuses it (for the same sanitized profile) instead of
 * compressing again. The returned promise lets the caller wait on the
 * compressed result.
 *
 * This thunk action is synchronous.
 */
export function encodeSanitizedProfile(
  mode: SharingMode,
  format: PublishProfileFormat,
  // The state to take the profile from, when it isn't the current one.
  stateToShare: State | null = null
): ThunkAction<Promise<ProfileEncodingResult>> {
  return (dispatch, getState): Promise<ProfileEncodingResult> => {
    const state = getState();
    const sanitizedProfile = getSanitizedProfile(
      stateToShare ?? state,
      mode
    ).profile;

    const encodingState = getSanitizedProfileEncodingState(state, mode, format);
    if (
      encodingState.phase === 'ENCODING' &&
      encodingState.sanitizedProfile === sanitizedProfile
    ) {
      // A compression for this profile is already in-flight; reuse it.
      return encodingState.encodingPromise;
    }
    if (
      encodingState.phase === 'DONE' &&
      encodingState.sanitizedProfile === sanitizedProfile
    ) {
      // We already have an encoded version of this profile in our state! Use it.
      return Promise.resolve({
        type: 'SUCCESS',
        profileData: encodingState.profileData,
      });
    }

    // Kick off a new encoding for this profile. Don't await the promise,
    // just hand it back to the caller.
    const encodingPromise: Promise<ProfileEncodingResult> = (async function () {
      // Yield so the ENCODING phase (dispatched below) is in the store before a
      // synchronous failure here could dispatch FAILED, which the reducer drops.
      await Promise.resolve();
      try {
        const gzipData = await encodeProfile(
          sanitizedProfile,
          _getProfileFileFormat(format)
        );
        const blob = new Blob([gzipData], { type: 'application/octet-binary' });
        dispatch(
          sanitizedProfileEncodingCompleted(
            mode,
            format,
            sanitizedProfile,
            blob
          )
        );
        return { type: 'SUCCESS', profileData: blob };
      } catch (error) {
        dispatch(
          sanitizedProfileEncodingFailed(mode, format, sanitizedProfile, error)
        );
        console.error('Error while compressing the profile data', error);
        return { type: 'ERROR', error };
      }
    })();

    dispatch(
      sanitizedProfileEncodingStarted(
        mode,
        format,
        sanitizedProfile,
        encodingPromise
      )
    );
    return encodingPromise;
  };
}

function _getProfileFileFormat(
  format: PublishProfileFormat
): ProfileFileFormat {
  switch (format) {
    case 'jslb':
      return 'jslb-gz';
    case 'json':
      return 'json-gz';
    default:
      throw assertExhaustiveCheck(format);
  }
}

/**
 * Bring the panel's encodings up to date after its sanitized profile changed.
 * The JSON encoding is only kept up to date once something asked for it.
 */
export function refreshSanitizedProfileEncodings(
  mode: SharingMode
): ThunkAction<void> {
  return (dispatch, getState) => {
    dispatch(encodeSanitizedProfile(mode, 'jslb'));
    if (
      getSanitizedProfileEncodingState(getState(), mode, 'json').phase !==
      'INITIAL'
    ) {
      dispatch(encodeSanitizedProfile(mode, 'json'));
    }
  };
}

/**
 * Turn the "Include source code" option on, starting from the narrowest
 * preset that picks something, so that opting in shares as little as possible.
 * When `requiredSources` is given, it starts from the narrowest preset that
 * picks one of them instead, other than "All files", or picks nothing if none
 * does. Returns whether it picked any file.
 */
export function turnOnSourceCodeSharing(
  mode: SharingMode,
  requiredSources: ReadonlySet<IndexIntoSourceTable> | null = null
): ThunkAction<boolean> {
  return (dispatch, getState) => {
    const filesForPresets = getSourceFilesForPresets(getState(), mode);
    const preset =
      requiredSources === null
        ? findNarrowestNonEmptyPreset(filesForPresets)
        : findNarrowestPresetWithAnyOf(filesForPresets, requiredSources);
    if (preset === null) {
      return false;
    }
    // When the sharing options leave out the web code of the selected
    // threads, the wider presets would pick only the browser's own code,
    // which is rarely what the user is after. Pick nothing, so that the panel
    // can say why.
    if (
      preset !== 'current-file' &&
      preset !== 'web-code' &&
      getHasExcludedWebCodeOnSelectedThreads(getState(), mode)
    ) {
      return false;
    }
    dispatch(updateSourceFilesToShare(mode, filesForPresets[preset], preset));
    dispatch(refreshSanitizedProfileEncodings(mode));
    return true;
  };
}

/**
 * Check the sharing option that leaves out some source files, so that they can
 * be picked. Getting those files in is what the user is after, so when no file
 * is picked yet, also turn the "Include source code" option on if that picks
 * some of them, and when the user picked a preset, pick the files that the
 * preset now covers. A selection made in the file tree keeps its files.
 */
export function includeExcludedSourceCode(
  mode: SharingMode,
  exclusion: SourceCodeExclusion
): ThunkAction<void> {
  return (dispatch, getState) => {
    // Only a preset the user picked is widened. One that the selection merely
    // matches while files are left out isn't.
    const pickedPreset =
      getPublishState(getState()).sourceFileSelection[mode]?.preset ?? null;
    const presetToWiden =
      getActiveSourceSharingPreset(getState(), mode) === pickedPreset
        ? pickedPreset
        : null;
    const shareableBefore = getShareableSources(getState(), mode);
    switch (exclusion) {
      case 'URLS':
        dispatch(updateSharingOption(mode, 'includeUrls', true));
        break;
      case 'EXTENSION':
        dispatch(updateSharingOption(mode, 'includeExtension', true));
        break;
      default:
        throw assertExhaustiveCheck(exclusion);
    }
    if (getSourceFilesToShare(getState(), mode).size === 0) {
      // The notice counts the files of every thread, but the presets only
      // cover the selected ones. Don't start sharing unrelated files.
      const newlyShareable = new Set(
        Array.from(getShareableSources(getState(), mode)).filter(
          (sourceIndex) => !shareableBefore.has(sourceIndex)
        )
      );
      if (dispatch(turnOnSourceCodeSharing(mode, newlyShareable))) {
        // Turning it on already encodes the profile.
        return;
      }
    } else if (presetToWiden !== null) {
      const filesForPresets = getSourceFilesForPresets(getState(), mode);
      dispatch(
        updateSourceFilesToShare(
          mode,
          filesForPresets[presetToWiden],
          presetToWiden
        )
      );
    }
    dispatch(refreshSanitizedProfileEncodings(mode));
  };
}

export function cancelSourceCodeFetch(mode: SharingMode): Action {
  return { type: 'SOURCE_CODE_FETCH_CANCELLED', mode };
}

type SourceCodeFetchResult = {
  wasCancelled: boolean;
};

// How many source files to fetch at once.
const SOURCE_CODE_FETCH_CONCURRENCY = 6;

/**
 * Fetch the picked source files whose contents we don't have yet into the
 * source code cache, so that the shared profile can carry them. This runs
 * before an upload, and on request from the publish panel. A file that can't
 * be fetched is marked as failed in the cache, which drops it from the
 * selection, so that sharing goes on with the rest.
 */
export function fetchSourceFilesToShare(
  mode: SharingMode
): ThunkAction<Promise<SourceCodeFetchResult>> {
  return async (dispatch, getState) => {
    if (getSourceFilesToFetch(getState(), mode).size === 0) {
      return { wasCancelled: false };
    }

    const { generation } = getSourceCodeFetchState(getState(), mode);
    const isCancelled = () =>
      getSourceCodeFetchState(getState(), mode).generation !== generation;
    const archiveCache = new Map<string, Promise<Uint8Array>>();
    const attempted = new Set<IndexIntoSourceTable>();

    // The panel stays editable meanwhile, so the files picked during a round
    // get fetched in another one. A file is only tried once.
    let sourceIndexes = Array.from(getSourceFilesToFetch(getState(), mode));
    while (sourceIndexes.length > 0 && !isCancelled()) {
      const roundSourceIndexes = sourceIndexes;
      for (const sourceIndex of roundSourceIndexes) {
        attempted.add(sourceIndex);
      }
      dispatch({
        type: 'SOURCE_CODE_FETCH_STARTED',
        mode,
        totalCount: roundSourceIndexes.length,
      });

      let completedCount = 0;
      let nextIndex = 0;

      const fetchOne = async (sourceIndex: IndexIntoSourceTable) => {
        // The outcome goes into the cache even after a cancellation, so that
        // the source view doesn't show the file as loading forever.
        await dispatch(fetchSourceCode(sourceIndex, archiveCache));
        if (!isCancelled()) {
          completedCount++;
          dispatch({
            type: 'SOURCE_CODE_FETCH_PROGRESS',
            mode,
            completedCount,
          });
        }
      };

      const worker = async () => {
        while (nextIndex < roundSourceIndexes.length && !isCancelled()) {
          await fetchOne(roundSourceIndexes[nextIndex++]);
        }
      };
      const workerCount = Math.min(
        SOURCE_CODE_FETCH_CONCURRENCY,
        roundSourceIndexes.length
      );
      await Promise.all(Array.from({ length: workerCount }, worker));

      sourceIndexes = Array.from(
        getSourceFilesToFetch(getState(), mode)
      ).filter((sourceIndex) => !attempted.has(sourceIndex));
    }

    // The profile to share has changed, even after a cancellation since the
    // fetches that were in flight still landed in the cache.
    dispatch(refreshSanitizedProfileEncodings(mode));
    if (isCancelled()) {
      return { wasCancelled: true };
    }
    dispatch({ type: 'SOURCE_CODE_FETCH_FINISHED', mode });
    return { wasCancelled: false };
  };
}

/**
 * This function starts the profile sharing process.
 *
 * There are two share buttons: one for the first upload, and one to re-share
 * afterwards, which lets people add or remove the profile's URLs between
 * attempts.
 *
 * The return value is used for tests to determine if the request went all the way
 * through (true) or was quit early due to the generation value being invalidated (false).
 */
export function attemptToPublish(): ThunkAction<Promise<boolean>> {
  return async (dispatch, getState) => {
    // The upload fetches the picked files itself, and two fetches at once
    // would request the same files twice and mix up the progress.
    if (getSourceCodeFetchState(getState(), 'upload').isFetching) {
      return false;
    }
    try {
      sendAnalytics({
        hitType: 'event',
        eventCategory: 'profile upload',
        eventAction: 'start',
      });
      // Grab the original pre-published state, so that we can revert back to it if needed.
      const prePublishedState = getState();

      // We'll persist any computed profileName in the URL, because we may lose
      // it otherwise (This is the case with zip files).
      const profileName = getProfileNameForStorage(prePublishedState);

      // Get the current generation of this request. It can be aborted midway through.
      // This way we can check inside this async function if we need to bail out early.
      const uploadGeneration = getUploadGeneration(prePublishedState);

      // Create an abort function before the first async call, but we won't
      // start the upload until much later.
      const { abortUpload, startUpload } = uploadBinaryProfileData();
      const abortfunction = () => {
        // We dispatch the action right away, so that the UI is updated.
        // Otherwise if the user pressed "Cancel" during a long process, like
        // the compression, we wouldn't get a feedback until the end.
        // Later on the promise from `startUpload` will get rejected too, and we
        // handle this in the `catch` block.
        dispatch({ type: 'UPLOAD_ABORTED' });
        dispatch(cancelSourceCodeFetch('upload'));
        abortUpload();
      };
      dispatch(uploadCompressionStarted(abortfunction));

      // Picked source files that haven't been downloaded yet go first, since
      // the profile to share depends on them.
      const sourceFetchResult = await dispatch(
        fetchSourceFilesToShare('upload')
      );
      if (uploadGeneration !== getUploadGeneration(getState())) {
        return false;
      }
      if (sourceFetchResult.wasCancelled) {
        // Another profile got loaded, and the state now describes that one,
        // which the user never agreed to share.
        dispatch({ type: 'UPLOAD_ABORTED' });
        return false;
      }

      // Share what the user agreed to when they clicked, even if the source
      // view or the sharing options changed while the files were downloading.
      // Only the downloaded contents come from the current state.
      const stateToShare: State = {
        ...prePublishedState,
        code: getState().code,
      };
      const sanitizedInformation = getSanitizedProfile(stateToShare, 'upload');
      const encodingResult = await dispatch(
        encodeSanitizedProfile('upload', 'jslb', stateToShare)
      );

      // The previous line was async, check to make sure that this request is still valid.
      // The upload could have been aborted while we were compressing the data.
      if (uploadGeneration !== getUploadGeneration(getState())) {
        return false;
      }

      const encodedProfile = unwrapEncodedProfile(encodingResult);

      dispatch(uploadStarted());

      // Upload the profile, and notify it with the amount of data that has been
      // uploaded.
      const hashOrToken = await startUpload(
        encodedProfile,
        (uploadProgress) => {
          dispatch(updateUploadProgress(uploadProgress));
        }
      );

      const hash = extractProfileTokenFromJwt(hashOrToken);

      // Because we want to store the published profile even when the upload
      // generation changed, we store the data here, before the state is fully
      // updated, and we'll have to predict the state inside this function.
      // We catch all errors in this function.
      await persistJustUploadedProfileInformationToDb(
        hash,
        hashOrToken === hash ? null : hashOrToken,
        sanitizedInformation,
        prePublishedState
      );

      // The previous lines were async, check to make sure that this request is still valid.
      // Make sure that the generation is incremented again when there's an
      // asynchronous operation later on, so that this works well as a guard.
      if (uploadGeneration !== getUploadGeneration(getState())) {
        return false;
      }

      const removeProfileInformation = getRemoveProfileInformation(
        prePublishedState,
        'upload'
      );
      if (removeProfileInformation) {
        const { committedRanges, translationMaps, profile } =
          sanitizedInformation;

        // When sanitization re-indexed tracks, translate the URL state's
        // track-index references through old → new track-index space so the
        // user's choices for tracks that survived sanitization stay attached
        // to the right tracks.
        let remappedHiddenGlobalTracks: Set<TrackIndex> | null = null;
        let remappedGlobalTrackOrder: TrackIndex[] | null = null;
        let remappedHiddenLocalTracksByPid: Map<Pid, Set<TrackIndex>> | null =
          null;
        let remappedLocalTrackOrderByPid: Map<Pid, TrackIndex[]> | null = null;

        const oldThreadIndexToNew = translationMaps?.oldThreadIndexToNew;
        if (oldThreadIndexToNew) {
          const oldProfile = getProfile(prePublishedState);
          const oldCounterIndexToNew = computeOldCounterIndexToNew(
            oldProfile.counters,
            profile.counters,
            oldThreadIndexToNew
          );

          // The selector-derived map keys ThreadIndex values from the
          // prePublishedState; rebuild it against the sanitized profile.
          const newTabToThreadIndexesMap = computeTabToThreadIndexesMap(
            profile.threads,
            computeInnerWindowIDToTabMap(profile.pages)
          );
          const tabFilter = getTabFilter(prePublishedState);
          const newGlobalTracks = computeGlobalTracks(
            profile,
            tabFilter,
            newTabToThreadIndexesMap
          );
          const newLocalTracksByPid = computeLocalTracksByPid(
            profile,
            newGlobalTracks
          );

          const oldGlobalTracks = getGlobalTracks(prePublishedState);
          const oldLocalTracksByPid = getLocalTracksByPid(prePublishedState);

          const oldStringToNewStringPlusOne =
            translationMaps?.oldStringToNewStringPlusOne ?? null;

          const globalOldToNew = computeOldTrackIndexToNewTrackIndexMap({
            oldTracks: oldGlobalTracks,
            newTracks: newGlobalTracks,
            oldThreadIndexToNew,
            oldCounterIndexToNew,
            oldStringToNewStringPlusOne,
          });

          remappedHiddenGlobalTracks = computeHiddenTracksAfterSanitization({
            oldHiddenTracks: getHiddenGlobalTracks(prePublishedState),
            oldTrackIndexToNewTrackIndex: globalOldToNew,
          });
          remappedGlobalTrackOrder = computeTrackOrderAfterSanitization({
            oldTrackOrder: getGlobalTrackOrder(prePublishedState),
            oldTrackIndexToNewTrackIndex: globalOldToNew,
          });

          remappedHiddenLocalTracksByPid = new Map();
          remappedLocalTrackOrderByPid = new Map();
          const oldHiddenLocalByPid =
            getHiddenLocalTracksByPid(prePublishedState);
          const oldLocalOrderByPid = getLocalTrackOrderByPid(prePublishedState);

          for (const [pid, newLocalTracks] of newLocalTracksByPid) {
            const oldLocalTracks = oldLocalTracksByPid.get(pid) ?? [];
            const localOldToNew = computeOldTrackIndexToNewTrackIndexMap({
              oldTracks: oldLocalTracks,
              newTracks: newLocalTracks,
              oldThreadIndexToNew,
              oldCounterIndexToNew,
              oldStringToNewStringPlusOne,
            });
            const oldHiddenForPid = oldHiddenLocalByPid.get(pid);
            if (oldHiddenForPid !== undefined) {
              remappedHiddenLocalTracksByPid.set(
                pid,
                computeHiddenTracksAfterSanitization({
                  oldHiddenTracks: oldHiddenForPid,
                  oldTrackIndexToNewTrackIndex: localOldToNew,
                })
              );
            }
            const oldOrderForPid = oldLocalOrderByPid.get(pid);
            if (oldOrderForPid !== undefined) {
              remappedLocalTrackOrderByPid.set(
                pid,
                computeTrackOrderAfterSanitization({
                  oldTrackOrder: oldOrderForPid,
                  oldTrackIndexToNewTrackIndex: localOldToNew,
                })
              );
            }
          }
        }

        // Hide the old UI gracefully.
        await dispatch(hideStaleProfile());

        // Update the UrlState so that we are sanitized.
        dispatch(
          profileSanitized(
            hash,
            committedRanges,
            translationMaps,
            profileName,
            prePublishedState,
            remappedHiddenGlobalTracks,
            remappedGlobalTrackOrder,
            remappedHiddenLocalTracksByPid,
            remappedLocalTrackOrderByPid
          )
        );

        // At this moment, we don't have the profile data in state anymore,
        // because the action profileSanitized will reset all the state of
        // profile-view, including the profile data. In the future we may want
        // to fix this (for example move the profile data in another reducer, or
        // keep the profile state when resetting the state).
        // This still works because it also sets the "phase" state to
        // "TRANSITIONING_FROM_STALE_PROFILE" that avoids rendering anything
        // (see AppViewRouter).
        // viewProfile below needs to synchronously dispatch the new profile
        // again so that the user doesn't see a glitch. This is still most
        // probably a performance problem because all components are unmounted
        // and mounted again.

        // Swap out the URL state, since the view profile calculates all of the default
        // settings. If we don't do this then we can go back in history to where we
        // are trying to view a profile without valid view settings.
        withHistoryReplaceStateSync(() => {
          // Multiple dispatches are usually to be avoided, but viewProfile requires
          // the next UrlState in place. It could be rewritten to have a UrlState passed
          // in as a paremeter, but that doesn't seem worth it at the time of this writing.
          dispatch(viewProfile(profile));
        });
      } else {
        const dataSource = getDataSource(prePublishedState);
        const isUnpublished =
          dataSource === 'unpublished' ||
          dataSource === 'from-browser' ||
          dataSource === 'from-post-message';
        dispatch(
          profilePublished(
            hash,
            profileName,
            // Only include the pre-published state if we want to be able to revert
            // the profile. If we are viewing from-browser, then it's only a single
            // profile.
            isUnpublished ? null : prePublishedState
          )
        );
      }

      sendAnalytics({
        hitType: 'event',
        eventCategory: 'profile upload',
        eventAction: 'succeeded',
      });
    } catch (error) {
      if (error.name === 'UploadAbortedError') {
        // We already dispatched an action in the augmentedAbortFunction above,
        // so we just handle analytics here.
        sendAnalytics({
          hitType: 'event',
          eventCategory: 'profile upload',
          eventAction: 'aborted',
        });
      } else {
        dispatch(uploadFailed(error));
        sendAnalytics({
          hitType: 'event',
          eventCategory: 'profile upload',
          eventAction: 'failed',
        });
      }
      return false;
    }
    return true;
  };
}

export function resetUploadState(): Action {
  return {
    type: 'UPLOAD_RESET',
  };
}

/**
 * Report to the UrlState that the profile was sanitized. This will re-map any stored
 * indexes or information that has been sanitized away.
 *
 * The four track-index payload fields carry URL state translated into the
 * post-sanitization track-index space when sanitization re-indexed tracks
 * (translationMaps.oldThreadIndexToNew is non-null). They are null when no
 * remap is needed; in that case the existing reducer state is left untouched.
 */
export function profileSanitized(
  hash: string,
  committedRanges: StartEndRange[] | null,
  translationMaps: ProfileIndexTranslationMaps | null,
  profileName: string,
  prePublishedState: State | null,
  hiddenGlobalTracks: Set<TrackIndex> | null = null,
  globalTrackOrder: TrackIndex[] | null = null,
  hiddenLocalTracksByPid: Map<Pid, Set<TrackIndex>> | null = null,
  localTrackOrderByPid: Map<Pid, TrackIndex[]> | null = null
): Action {
  return {
    type: 'SANITIZED_PROFILE_PUBLISHED',
    hash,
    committedRanges,
    translationMaps,
    profileName,
    prePublishedState,
    hiddenGlobalTracks,
    globalTrackOrder,
    hiddenLocalTracksByPid,
    localTrackOrderByPid,
  };
}

/**
 * Report that the profile was published, but not sanitized.
 */
export function profilePublished(
  hash: string,
  profileName: string,
  // If we're publishing from a URL or Zip file, then offer to revert to the previous
  // state.
  prePublishedState: State | null
): Action {
  return {
    type: 'PROFILE_PUBLISHED',
    hash,
    profileName,
    prePublishedState,
  };
}

export function revertToPrePublishedState(): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const prePublishedState = ensureExists(
      getPrePublishedState(getState()),
      'Expected to find an original profile when reverting to it.'
    );

    await dispatch(hideStaleProfile());

    dispatch({
      type: 'REVERT_TO_PRE_PUBLISHED_STATE',
      prePublishedState: prePublishedState,
    });
  };
}

export function hideStaleProfile(): ThunkAction<Promise<void>> {
  return (dispatch) => {
    dispatch({ type: 'HIDE_STALE_PROFILE' });
    return new Promise((resolve) => {
      // This timing should match .profileViewerFadeOut.
      setTimeout(resolve, 300);
    });
  };
}
