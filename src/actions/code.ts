/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import {
  getProfile,
  getSourceAddressProofs,
} from 'firefox-profiler/selectors/profile';
import { getBrowserConnection } from 'firefox-profiler/selectors/app';
import { getSymbolServerUrl } from 'firefox-profiler/selectors/url-state';
import {
  getSourceCodeCacheGeneration,
  getSourceFormattingCache,
  getSourceFormattingCacheGeneration,
  type SourceFormattingRequest,
} from 'firefox-profiler/selectors/code';
import {
  fetchSource,
  type FetchSourceResult,
} from 'firefox-profiler/utils/fetch-source';
import {
  RegularExternalCommunicationDelegate,
  type ExternalCommunicationCallbacks,
} from 'firefox-profiler/utils/query-api';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import type {
  Action,
  ThunkAction,
  SourceCodeLoadingError,
  ApiQueryError,
  DecodedInstruction,
  IndexIntoSourceTable,
  State,
} from 'firefox-profiler/types';
import { runFormatWorker } from 'firefox-profiler/profile-logic/js-format/run-format-worker';

// The `generation` argument of these is the source code cache generation from
// when the fetch started, see SourceCodeCacheState.

export function beginLoadingSourceCodeFromUrl(
  sourceIndex: IndexIntoSourceTable,
  url: string,
  generation: number
): Action {
  return {
    type: 'SOURCE_CODE_LOADING_BEGIN_URL',
    sourceIndex,
    url,
    generation,
  };
}

export function beginLoadingSourceCodeFromBrowserConnection(
  sourceIndex: IndexIntoSourceTable,
  generation: number
): Action {
  return {
    type: 'SOURCE_CODE_LOADING_BEGIN_BROWSER_CONNECTION',
    sourceIndex,
    generation,
  };
}

export function finishLoadingSourceCode(
  sourceIndex: IndexIntoSourceTable,
  code: string,
  generation: number
): Action {
  return { type: 'SOURCE_CODE_LOADING_SUCCESS', sourceIndex, code, generation };
}

export function failLoadingSourceCode(
  sourceIndex: IndexIntoSourceTable,
  errors: SourceCodeLoadingError[],
  generation: number
): Action {
  return { type: 'SOURCE_CODE_LOADING_ERROR', sourceIndex, errors, generation };
}

export function finishLoadingSourceCodeBatch(
  results: ReadonlyMap<IndexIntoSourceTable, FetchSourceResult>,
  generation: number
): Action {
  return { type: 'SOURCE_CODE_LOADING_BATCH_FINISHED', results, generation };
}

function _fetchSourceCode(
  state: State,
  sourceIndex: IndexIntoSourceTable,
  archiveCache: Map<string, Promise<Uint8Array>>,
  callbacks: ExternalCommunicationCallbacks
): Promise<FetchSourceResult> {
  const { sources, stringArray } = getProfile(state).shared;
  return fetchSource(
    stringArray[sources.filename[sourceIndex]],
    sources.id[sourceIndex],
    getSymbolServerUrl(state),
    getSourceAddressProofs(state).get(sourceIndex) ?? null,
    archiveCache,
    new RegularExternalCommunicationDelegate(
      getBrowserConnection(state),
      callbacks
    )
  );
}

/**
 * Fetch the contents of a source file into the source code cache, from the
 * browser, a symbol server or the web, whichever can serve it.
 *
 * This always fetches, so callers need to skip sources that are already in the
 * cache or embedded in the profile. Callers should keep one archiveCache across
 * their fetches, so that each archive is only downloaded once.
 */
export function fetchSourceCode(
  sourceIndex: IndexIntoSourceTable,
  archiveCache: Map<string, Promise<Uint8Array>>
): ThunkAction<Promise<FetchSourceResult>> {
  return async (dispatch, getState) => {
    const state = getState();
    // Read once here, so that the reducer can drop everything this fetch
    // dispatches after another profile got loaded.
    const generation = getSourceCodeCacheGeneration(state);
    const result = await _fetchSourceCode(state, sourceIndex, archiveCache, {
      onBeginUrlRequest: (url) => {
        dispatch(beginLoadingSourceCodeFromUrl(sourceIndex, url, generation));
      },
      onBeginBrowserConnectionQuery: () => {
        dispatch(
          beginLoadingSourceCodeFromBrowserConnection(sourceIndex, generation)
        );
      },
    });
    switch (result.type) {
      case 'SUCCESS':
        dispatch(
          finishLoadingSourceCode(sourceIndex, result.source, generation)
        );
        break;
      case 'ERROR':
        dispatch(failLoadingSourceCode(sourceIndex, result.errors, generation));
        break;
      default:
        throw assertExhaustiveCheck(result);
    }
    return result;
  };
}

// How many source files fetchSourceCodesInBulk fetches at once.
const SOURCE_CODE_FETCH_CONCURRENCY = 6;

// How long fetchSourceCodesInBulk collects outcomes before recording them.
const SOURCE_CODE_BATCH_INTERVAL_MS = 200;

/**
 * Like fetchSourceCode, but for many files at once. Every update of the source
 * code cache can be costly to render, like the publish panel's file tree, which
 * gets rebuilt. So the files aren't marked as loading, and their outcomes are
 * recorded in batches. A file that the source view opens meanwhile gets
 * fetched again.
 *
 * No new fetch starts once `shouldStop` returns true. `onBatchRecorded` gets
 * the number of outcomes recorded so far, after each batch.
 */
export function fetchSourceCodesInBulk(
  sourceIndexes: IndexIntoSourceTable[],
  archiveCache: Map<string, Promise<Uint8Array>>,
  shouldStop: () => boolean,
  onBatchRecorded: (completedCount: number) => void
): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    // The source indexes belong to this state's profile.
    const state = getState();
    const generation = getSourceCodeCacheGeneration(state);
    let pendingResults = new Map<IndexIntoSourceTable, FetchSourceResult>();
    let batchTimeout: ReturnType<typeof setTimeout> | null = null;
    let completedCount = 0;

    const recordBatch = () => {
      if (batchTimeout !== null) {
        clearTimeout(batchTimeout);
        batchTimeout = null;
      }
      if (pendingResults.size === 0) {
        return;
      }
      completedCount += pendingResults.size;
      dispatch(finishLoadingSourceCodeBatch(pendingResults, generation));
      pendingResults = new Map();
      onBatchRecorded(completedCount);
    };

    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < sourceIndexes.length && !shouldStop()) {
        const sourceIndex = sourceIndexes[nextIndex++];
        const result = await _fetchSourceCode(
          state,
          sourceIndex,
          archiveCache,
          {
            onBeginUrlRequest: () => {},
            onBeginBrowserConnectionQuery: () => {},
          }
        );
        pendingResults.set(sourceIndex, result);
        // The timer starts with the first outcome after a batch, which comes
        // after the batch got rendered, so slow renders space out the batches.
        if (batchTimeout === null) {
          batchTimeout = setTimeout(recordBatch, SOURCE_CODE_BATCH_INTERVAL_MS);
        }
      }
    };

    try {
      await Promise.all(
        Array.from(
          {
            length: Math.min(
              SOURCE_CODE_FETCH_CONCURRENCY,
              sourceIndexes.length
            ),
          },
          worker
        )
      );
    } finally {
      // The outcomes go into the cache even after a stop, so that they don't
      // get fetched again.
      recordBatch();
    }
  };
}

export function beginLoadingAssemblyCodeFromUrl(
  nativeSymbolKey: string,
  url: string
): Action {
  return { type: 'ASSEMBLY_CODE_LOADING_BEGIN_URL', nativeSymbolKey, url };
}

export function beginLoadingAssemblyCodeFromBrowserConnection(
  nativeSymbolKey: string
): Action {
  return {
    type: 'ASSEMBLY_CODE_LOADING_BEGIN_BROWSER_CONNECTION',
    nativeSymbolKey,
  };
}

export function finishLoadingAssemblyCode(
  nativeSymbolKey: string,
  instructions: DecodedInstruction[]
): Action {
  return {
    type: 'ASSEMBLY_CODE_LOADING_SUCCESS',
    nativeSymbolKey,
    instructions,
  };
}

export function failLoadingAssemblyCode(
  nativeSymbolKey: string,
  errors: ApiQueryError[]
): Action {
  return { type: 'ASSEMBLY_CODE_LOADING_ERROR', nativeSymbolKey, errors };
}

/**
 * Pretty-prints a source in the format worker. The worker reports its progress
 * in steps, so that the source view can show partially-formatted code.
 */
export function startFormattingSource(
  request: SourceFormattingRequest
): ThunkAction<void> {
  return (dispatch, getState) => {
    const { sourceIndex, code, dialect } = request;
    const state = getState();
    if (getSourceFormattingCache(state).has(sourceIndex)) {
      return;
    }
    const generation = getSourceFormattingCacheGeneration(state);
    dispatch({ type: 'SOURCE_FORMATTING_BEGIN', sourceIndex, generation });
    // The number of edits from the progress messages so far.
    let editCount = 0;
    runFormatWorker({ code, dialect }, (output) => {
      switch (output.type) {
        case 'progress':
          editCount = output.keptEditCount + output.edits.length / 3;
          dispatch({
            type: 'SOURCE_FORMATTING_PROGRESS',
            sourceIndex,
            keptEditCount: output.keptEditCount,
            edits: output.edits,
            isDone: output.isDone,
            generation,
          });
          break;
        case 'error':
          console.error('Formatting the source failed:', output.message);
          // Keep the edits that were made so far.
          dispatch({
            type: 'SOURCE_FORMATTING_PROGRESS',
            sourceIndex,
            keptEditCount: editCount,
            edits: new Int32Array(0),
            isDone: true,
            generation,
          });
          break;
        default:
          throw assertExhaustiveCheck(output);
      }
    });
  };
}
