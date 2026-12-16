/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import {
  createSelector,
  createSelectorCreator,
  defaultMemoize,
} from 'reselect';
import * as UrlState from '../url-state';
import * as ProfileData from '../../profile-logic/profile-data';
import * as StackTiming from '../../profile-logic/stack-timing';
import * as FlameGraph from '../../profile-logic/flame-graph';
import * as CallTree from '../../profile-logic/call-tree';
import * as Transforms from '../../profile-logic/transforms';
import type { PathSet } from '../../utils/path';
import * as ProfileSelectors from '../profile';
import { getRightClickedCallNodeInfo } from '../right-clicked-call-node';
import { getSourceViewFormatting } from '../code';
import {
  getStackLineInfo,
  getLineTimings,
} from '../../profile-logic/line-timings';
import {
  getStackAddressInfo,
  getAddressTimings,
} from '../../profile-logic/address-timings';

import type {
  Thread,
  IndexIntoSamplesTable,
  WeightType,
  CallNodePath,
  StackLineInfo,
  StackAddressInfo,
  LineTimings,
  AddressTimings,
  IndexIntoCallNodeTable,
  IndexIntoNativeSymbolTable,
  StartEndRange,
  Selector,
  ThreadsKey,
  SelfAndTotal,
  CallNodeTable,
  CallNodeSelfAndSummary,
  State,
  CallNodeTableBitSet,
  IndexIntoFuncTable,
  IndexIntoStackTable,
  SamplesLikeTable,
  SampleCategoriesAndSubcategories,
  CallNodeArea,
} from 'firefox-profiler/types';
import type {
  CallNodeInfo,
  CallNodeInfoInverted,
  CallersCallNodeInfo,
} from 'firefox-profiler/profile-logic/call-node-info';
import type { SampleRelations } from 'firefox-profiler/profile-logic/profile-data';

import type { ThreadSelectorsPerThread } from './thread';
import type { MarkerSelectorsPerThread } from './markers';
import memoize from 'memoize-immutable';

/**
 * Infer the return type from the getStackAndSampleSelectorsPerThread function. This
 * is done that so that the local type definition with `Selector<T>` is the canonical
 * definition for the type of the selector.
 */
export type StackAndSampleSelectorsPerThread = ReturnType<
  typeof getStackAndSampleSelectorsPerThread
>;

type ThreadAndMarkerSelectorsPerThread = ThreadSelectorsPerThread &
  MarkerSelectorsPerThread;

// A variant of createSelector which caches the value for two most recent keys,
// not just for the single most recent key.
const createSelectorWithTwoCacheSlots = createSelectorCreator(defaultMemoize, {
  maxSize: 2,
});

// Memoize some of these functions globally, so that in the common case we only
// need to compute the call node table once globally instead of per thread. The
// call node table is computed from the tables inside the filtered thread, so
// unless there's per-thread transforms, those tables will be the same instance
// from the profile shared data, and the memoization will hit the cache.
const globallyMemoizedGetCallNodeInfo = memoize(ProfileData.getCallNodeInfo, {
  limit: 2,
});
const globallyMemoizedGetInvertedCallNodeInfo = memoize(
  ProfileData.getInvertedCallNodeInfo,
  { limit: 2 }
);

/**
 * Create the selectors for a thread that have to do with either stacks or samples.
 */
export function getStackAndSampleSelectorsPerThread(
  threadSelectors: ThreadAndMarkerSelectorsPerThread,
  threadsKey: ThreadsKey
) {
  /**
   * The buffers of the samples can be cleared out. This function lets us know the
   * absolute range of samples that we have collected.
   */
  const unfilteredSamplesRange: Selector<StartEndRange | null> = createSelector(
    threadSelectors.getThread,
    ProfileSelectors.getProfileInterval,
    (thread, interval) => {
      const { time } = thread.samples;
      if (time.length === 0) {
        return null;
      }
      return { start: time[0], end: time[time.length - 1] + interval };
    }
  );

  // A selector for the non-inverted call node info.
  // getCallNodeInfo can be very expensive, so we want to minimize the number of
  // times it gets called, in particular when transforms are applied and unapplied
  // or when the filtered time range changes.
  // To do this, the memoization cache key is not based on the thread object's
  // identity (which changes if e.g. only a thread's samples table changes),
  // but on the identities of just the subset of thread tables that are used by
  // getCallNodeInfo. This avoids recomputations when samples are dropped.
  // In addition, we use createSelectorWithTwoCacheSlots so that removing the last
  // transform is fast. This lets you quickly go back and forth between a focused
  // function and the whole profile.
  const _getNonInvertedCallNodeInfo: Selector<CallNodeInfo> =
    createSelectorWithTwoCacheSlots(
      (state: State) => threadSelectors.getFilteredThread(state).stackTable,
      (state: State) => threadSelectors.getFilteredThread(state).frameTable,
      ProfileSelectors.getDefaultCategory,
      globallyMemoizedGetCallNodeInfo
    );

  const _getInvertedCallNodeInfo: Selector<CallNodeInfoInverted> =
    createSelectorWithTwoCacheSlots(
      _getNonInvertedCallNodeInfo,
      ProfileSelectors.getDefaultCategory,
      (state: State) =>
        threadSelectors.getFilteredThread(state).funcTable.length,
      globallyMemoizedGetInvertedCallNodeInfo
    );

  const getCallNodeInfo: Selector<CallNodeInfo> = (state) => {
    if (UrlState.getInvertCallstack(state)) {
      return _getInvertedCallNodeInfo(state);
    }
    return _getNonInvertedCallNodeInfo(state);
  };

  const getNonInvertedCallNodeInfo: Selector<CallNodeInfo> =
    _getNonInvertedCallNodeInfo;

  const _getCallNodeTable: Selector<CallNodeTable> = (state) =>
    _getNonInvertedCallNodeInfo(state).getCallNodeTable();

  const _getCallNodeFuncIsDuplicate: Selector<CallNodeTableBitSet> =
    createSelector(
      _getCallNodeTable,
      ProfileData.computeCallNodeFuncIsDuplicate
    );

  const getSourceViewStackLineInfo: Selector<StackLineInfo | null> =
    createSelector(
      threadSelectors.getFilteredThread,
      UrlState.getSourceViewSourceIndex,
      getSourceViewFormatting,
      (
        { stackTable, frameTable, funcTable, sourceLocationTable }: Thread,
        sourceIndex,
        formatting
      ): StackLineInfo | null => {
        if (sourceIndex === null) {
          return null;
        }
        return getStackLineInfo(
          stackTable,
          frameTable,
          funcTable,
          sourceIndex,
          sourceLocationTable,
          formatting !== null ? formatting.mapPositionToLine : null
        );
      }
    );

  // Converts the global NativeSymbolInfo into an index into selectedFilteredThread.nativeSymbols.
  const getAssemblyViewNativeSymbolIndex: Selector<IndexIntoNativeSymbolTable | null> =
    createSelector(
      threadSelectors.getFilteredThread,
      UrlState.getAssemblyViewNativeSymbol,
      ({ nativeSymbols }: Thread, nativeSymbolInfo) => {
        if (nativeSymbolInfo === null) {
          return null;
        }
        return nativeSymbols.address.findIndex(
          (address, i) =>
            address === nativeSymbolInfo.address &&
            nativeSymbols.libIndex[i] === nativeSymbolInfo.libIndex
        );
      }
    );

  const getAssemblyViewStackAddressInfo: Selector<StackAddressInfo | null> =
    createSelector(
      threadSelectors.getFilteredThread,
      getAssemblyViewNativeSymbolIndex,
      (
        { stackTable, frameTable, funcTable }: Thread,
        nativeSymbolIndex
      ): StackAddressInfo | null => {
        if (nativeSymbolIndex === null) {
          return null;
        }
        return getStackAddressInfo(
          stackTable,
          frameTable,
          funcTable,
          nativeSymbolIndex
        );
      }
    );

  // The selected function comes from the URL, so it can be out of bounds.
  const getSelectedFunctionIndex: Selector<IndexIntoFuncTable | null> = (
    state
  ) => {
    const funcIndex = UrlState.getSelectedFunction(state, threadsKey);
    if (
      funcIndex === null ||
      funcIndex < 0 ||
      funcIndex >= threadSelectors.getThread(state).funcTable.length
    ) {
      return null;
    }
    return funcIndex;
  };

  const getCalleesCallNodeInfo: Selector<CallNodeInfo> = createSelector(
    _getNonInvertedCallNodeInfo,
    getSelectedFunctionIndex,
    (state: State) => threadSelectors.getFilteredThread(state).stackTable,
    (state: State) => threadSelectors.getFilteredThread(state).frameTable,
    (state: State) => threadSelectors.getFilteredThread(state).funcTable.length,
    ProfileSelectors.getDefaultCategory,
    ProfileData.createCalleesCallNodeInfo
  );

  // The callers panel uses its own dedicated CallNodeInfo: a single inverted
  // root for the selected function, with the entire subtree built eagerly
  // from that function's entry points. See CallersCallNodeInfo in
  // call-node-info.ts.
  const getCallersCallNodeInfo: Selector<CallersCallNodeInfo> = createSelector(
    _getNonInvertedCallNodeInfo,
    ProfileSelectors.getDefaultCategory,
    (state: State) => threadSelectors.getFilteredThread(state).funcTable.length,
    getSelectedFunctionIndex,
    ProfileData.getCallersCallNodeInfo
  );

  // Combines a CallNodeInfo selector with a CallNodePath selector to produce
  // the corresponding call node index.
  const makeCallNodeIndexFromPathSelector = (
    callNodeInfoSel: Selector<CallNodeInfo>,
    pathSel: Selector<CallNodePath>
  ): Selector<IndexIntoCallNodeTable | null> =>
    createSelector(callNodeInfoSel, pathSel, (callNodeInfo, callNodePath) =>
      callNodeInfo.getCallNodeIndexFromPath(callNodePath)
    );

  // Combines a CallNodeInfo selector with an expanded-paths selector to
  // produce the corresponding array of call node indexes.
  const makeExpandedIndexesSelector = (
    callNodeInfoSel: Selector<CallNodeInfo>,
    pathsSel: Selector<PathSet>
  ): Selector<Array<IndexIntoCallNodeTable | null>> =>
    createSelector(callNodeInfoSel, pathsSel, (callNodeInfo, callNodePaths) =>
      Array.from(callNodePaths).map((path) =>
        callNodeInfo.getCallNodeIndexFromPath(path)
      )
    );

  const getCallersSelectedCallNodePath: Selector<CallNodePath> = createSelector(
    threadSelectors.getViewOptions,
    (threadViewOptions) => threadViewOptions.selectedCallNodePaths.CALLERS
  );

  const getCalleesSelectedCallNodePath: Selector<CallNodePath> = createSelector(
    threadSelectors.getViewOptions,
    (threadViewOptions) => threadViewOptions.selectedCallNodePaths.CALLEES
  );

  const getSelectedCallNodePath: Selector<CallNodePath> = createSelector(
    threadSelectors.getViewOptions,
    UrlState.getInvertCallstack,
    (threadViewOptions, invertCallStack): CallNodePath =>
      invertCallStack
        ? threadViewOptions.selectedCallNodePaths.INVERTED_TREE
        : threadViewOptions.selectedCallNodePaths.NON_INVERTED_TREE
  );

  const getSelectedCallNodeIndex = makeCallNodeIndexFromPathSelector(
    getCallNodeInfo,
    getSelectedCallNodePath
  );
  const getCallersSelectedCallNodeIndex = makeCallNodeIndexFromPathSelector(
    getCallersCallNodeInfo,
    getCallersSelectedCallNodePath
  );
  const getCalleesSelectedCallNodeIndex = makeCallNodeIndexFromPathSelector(
    getCalleesCallNodeInfo,
    getCalleesSelectedCallNodePath
  );

  const getExpandedCallNodePaths: Selector<PathSet> = createSelector(
    threadSelectors.getViewOptions,
    UrlState.getInvertCallstack,
    (threadViewOptions, invertCallStack) =>
      invertCallStack
        ? threadViewOptions.expandedCallNodePaths.INVERTED_TREE
        : threadViewOptions.expandedCallNodePaths.NON_INVERTED_TREE
  );

  const getCallersExpandedCallNodePaths: Selector<PathSet> = createSelector(
    threadSelectors.getViewOptions,
    (threadViewOptions) => threadViewOptions.expandedCallNodePaths.CALLERS
  );

  const getCalleesExpandedCallNodePaths: Selector<PathSet> = createSelector(
    threadSelectors.getViewOptions,
    (threadViewOptions) => threadViewOptions.expandedCallNodePaths.CALLEES
  );

  const getExpandedCallNodeIndexes = makeExpandedIndexesSelector(
    getCallNodeInfo,
    getExpandedCallNodePaths
  );
  const getCallersExpandedCallNodeIndexes = makeExpandedIndexesSelector(
    getCallersCallNodeInfo,
    getCallersExpandedCallNodePaths
  );
  const getCalleesExpandedCallNodeIndexes = makeExpandedIndexesSelector(
    getCalleesCallNodeInfo,
    getCalleesExpandedCallNodePaths
  );

  const _getSampleCallNodesForFilteredCtssThread: Selector<
    Array<IndexIntoCallNodeTable | null>
  > = createSelector(
    (state: State) => threadSelectors.getFilteredCtssSamples(state).stack,
    (state: State) =>
      getCallNodeInfo(state).getStackIndexToNonInvertedCallNodeIndex(),
    ProfileData.getSampleIndexToCallNodeIndex
  );

  const getPreviewFilteredCtssSampleCallNodes: Selector<
    Array<IndexIntoCallNodeTable | null>
  > = createSelector(
    _getSampleCallNodesForFilteredCtssThread,
    (state: State) =>
      threadSelectors.getPreviewFilteredCtssSampleIndexOffsets(state),
    (state: State) => threadSelectors.getFilteredCtssSampleIndexOffsets(state),
    (filteredCallNodes, [b, e], [fb]) => filteredCallNodes.slice(b - fb, e - fb)
  );

  const _getPreviewFilteredCtssSampleIndexToCalleesCallNodeIndex: Selector<
    Array<IndexIntoCallNodeTable | null>
  > = createSelector(
    (state: State) =>
      threadSelectors.getPreviewFilteredCtssSamples(state).stack,
    (state: State) =>
      getCalleesCallNodeInfo(state).getStackIndexToNonInvertedCallNodeIndex(),
    (sampleStacks, stackIndexToCallNodeIndex) => {
      return sampleStacks.map((stackIndex: IndexIntoStackTable | null) => {
        if (stackIndex === null) {
          return null;
        }
        const callNodeIndex = stackIndexToCallNodeIndex[stackIndex];
        if (callNodeIndex === -1) {
          return null;
        }
        return callNodeIndex;
      });
    }
  );

  const getSampleCallNodesForFilteredThread: Selector<
    Array<IndexIntoCallNodeTable | null>
  > = createSelector(
    (state: State) => threadSelectors.getFilteredThread(state).samples.stack,
    (state: State) =>
      getCallNodeInfo(state).getStackIndexToNonInvertedCallNodeIndex(),
    ProfileData.getSampleIndexToCallNodeIndex
  );

  const getSampleRelationsToSelectedNodeInFilteredThread: Selector<SampleRelations> =
    createSelector(
      getSampleCallNodesForFilteredThread,
      getCallNodeInfo,
      getSelectedCallNodeIndex,
      (
        sampleIndexToNonInvertedCallNodeIndex,
        callNodeInfo,
        selectedCallNode
      ) => {
        return ProfileData.getSampleRelationsToNode(
          callNodeInfo,
          sampleIndexToNonInvertedCallNodeIndex,
          selectedCallNode
        );
      }
    );

  const getFilteredCtssSampleRelations: Selector<SampleRelations> =
    createSelector(
      threadSelectors.getFilteredCtssSamples,
      (state: State) => threadSelectors.getFilteredThread(state).samples,
      getSampleRelationsToSelectedNodeInFilteredThread,
      _getSampleCallNodesForFilteredCtssThread,
      getCallNodeInfo,
      getSelectedCallNodeIndex,
      (
        filteredCtssSamples,
        filteredSamples,
        filteredRelations,
        ctssSampleCallNodes,
        callNodeInfo,
        selectedCallNode
      ) => {
        if (filteredCtssSamples === filteredSamples) {
          return filteredRelations;
        }
        return ProfileData.getSampleRelationsToNode(
          callNodeInfo,
          ctssSampleCallNodes,
          selectedCallNode
        );
      }
    );

  const getPreviewFilteredCtssSampleRelations: Selector<SampleRelations> =
    createSelector(
      getFilteredCtssSampleRelations,
      (state: State) =>
        threadSelectors.getPreviewFilteredCtssSampleIndexOffsets(state),
      (state: State) =>
        threadSelectors.getFilteredCtssSampleIndexOffsets(state),
      (filteredRelations, [b, e], [fb]) =>
        filteredRelations.subarray(b - fb, e - fb)
    );

  const getSelectedCallNodeIsInvertedRoot: Selector<boolean> = createSelector(
    getCallNodeInfo,
    getSelectedCallNodeIndex,
    (callNodeInfo, selectedCallNodeIndex) => {
      const callNodeInfoInverted = callNodeInfo.asInverted();
      return (
        selectedCallNodeIndex !== null &&
        callNodeInfoInverted !== null &&
        callNodeInfoInverted.isRoot(selectedCallNodeIndex)
      );
    }
  );

  const getSampleRelationsForFunctionListTab: Selector<SampleRelations> =
    createSelector(
      getSampleCallNodesForFilteredThread,
      _getCallNodeTable,
      getSelectedFunctionIndex,
      (sampleCallNodes, callNodeTable, selectedFunctionIndex) =>
        ProfileData.getSampleRelationsToFunction(
          sampleCallNodes,
          selectedFunctionIndex,
          callNodeTable
        )
    );

  const getPreviewFilteredCtssSampleRelationsToSelectedFunction: Selector<SampleRelations> =
    createSelector(
      getPreviewFilteredCtssSampleCallNodes,
      _getCallNodeTable,
      getSelectedFunctionIndex,
      (sampleCallNodes, callNodeTable, selectedFunctionIndex) =>
        ProfileData.getSampleRelationsToFunction(
          sampleCallNodes,
          selectedFunctionIndex,
          callNodeTable
        )
    );

  const getTreeOrderComparatorInFilteredThread: Selector<
    (
      sampleIndexA: IndexIntoSamplesTable,
      sampleIndexB: IndexIntoSamplesTable
    ) => number
  > = createSelector(
    getSampleCallNodesForFilteredThread,
    getCallNodeInfo,
    ProfileData.getTreeOrderComparator
  );

  const getFilteredCallNodeMaxDepthPlusOne: Selector<number> = createSelector(
    threadSelectors.getFilteredCtssSamples,
    getCallNodeInfo,
    ProfileData.computeCallNodeMaxDepthPlusOne
  );

  const getNonInvertedFilteredCallNodeMaxDepthPlusOne: Selector<number> =
    createSelector(
      threadSelectors.getFilteredCtssSamples,
      _getNonInvertedCallNodeInfo,
      ProfileData.computeCallNodeMaxDepthPlusOne
    );

  /**
   * When computing the call tree, a "samples" table is used, which
   * can represent a variety of formats with different weight types.
   * This selector uses that table's weight type if it exists, or
   * defaults to samples, which the Gecko Profiler outputs by default.
   */
  const getWeightTypeForCallTree: Selector<WeightType> = createSelector(
    // The weight type is not changed by the filtering done on the profile.
    threadSelectors.getUnfilteredCtssSamples,
    (samples) => samples.weightType || 'samples'
  );

  const _getSampleIndexToNonInvertedCallNodeIndexForPreviewFilteredCtssThreadNonInverted: Selector<
    Array<IndexIntoCallNodeTable | null>
  > = createSelector(
    (state: State) =>
      threadSelectors.getPreviewFilteredCtssSamples(state).stack,
    (state: State) =>
      _getNonInvertedCallNodeInfo(
        state
      ).getStackIndexToNonInvertedCallNodeIndex(),
    ProfileData.getSampleIndexToCallNodeIndex
  );

  const getCallNodeSelfAndSummaryNonInverted: Selector<CallNodeSelfAndSummary> =
    createSelector(
      threadSelectors.getPreviewFilteredCtssSamples,
      _getSampleIndexToNonInvertedCallNodeIndexForPreviewFilteredCtssThreadNonInverted,
      _getNonInvertedCallNodeInfo,
      (samples, sampleIndexToCallNodeIndex, callNodeInfo) => {
        return CallTree.computeCallNodeSelfAndSummary(
          samples,
          sampleIndexToCallNodeIndex,
          callNodeInfo.getCallNodeTable().length
        );
      }
    );

  const getCallNodeSelfAndSummary: Selector<CallNodeSelfAndSummary> =
    createSelector(
      threadSelectors.getPreviewFilteredCtssSamples,
      getPreviewFilteredCtssSampleCallNodes,
      getCallNodeInfo,
      (samples, sampleIndexToCallNodeIndex, callNodeInfo) => {
        return CallTree.computeCallNodeSelfAndSummary(
          samples,
          sampleIndexToCallNodeIndex,
          callNodeInfo.getCallNodeTable().length
        );
      }
    );

  const getCalleesCallNodeSelfAndSummary: Selector<CallNodeSelfAndSummary> =
    createSelector(
      threadSelectors.getPreviewFilteredCtssSamples,
      _getPreviewFilteredCtssSampleIndexToCalleesCallNodeIndex,
      getCalleesCallNodeInfo,
      getCallNodeSelfAndSummary,
      (
        samples,
        sampleIndexToCallNodeIndex,
        callNodeInfo,
        regularTreeSelfAndSummary
      ) => {
        const { rootTotalSummary } = regularTreeSelfAndSummary;
        const calleesSelfAndSummary = CallTree.computeCallNodeSelfAndSummary(
          samples,
          sampleIndexToCallNodeIndex,
          callNodeInfo.getCallNodeTable().length
        );
        const { callNodeSelf } = calleesSelfAndSummary;
        // Use the callees panel's own total as the flame graph scaling reference,
        // so that the root node (the selected function) fills the full flame
        // graph width. The rootTotalSummary from the regular tree is kept for
        // percentage display, so tooltips show percentages relative to all
        // filtered samples (e.g. "80%" if 800 of 1000 samples contain the
        // selected function).
        const flameGraphWidthTotal = calleesSelfAndSummary.rootTotalSummary;
        return { rootTotalSummary, callNodeSelf, flameGraphWidthTotal };
      }
    );

  const getCallTreeTimings: Selector<CallTree.CallTreeTimings> = createSelector(
    getCallNodeInfo,
    getCallNodeSelfAndSummary,
    CallTree.computeCallTreeTimings
  );

  const _getCallersCallTreeTimings: Selector<CallTree.CallTreeTimings> =
    createSelector(
      getCallersCallNodeInfo,
      getCallNodeSelfAndSummary,
      getSelectedFunctionIndex,
      CallTree.computeCallersTimings
    );

  const _getCalleesCallTreeTimings: Selector<CallTree.CallTreeTimings> =
    createSelector(
      getCalleesCallNodeInfo,
      getCalleesCallNodeSelfAndSummary,
      CallTree.computeCallTreeTimings
    );

  const getCallTreeTimingsNonInverted: Selector<CallTree.CallTreeTimingsNonInverted> =
    createSelector(
      _getNonInvertedCallNodeInfo,
      getCallNodeSelfAndSummaryNonInverted,
      CallTree.computeCallTreeTimingsNonInverted
    );

  const getFunctionListTimings: Selector<CallTree.CallTreeTimingsFunctionList> =
    createSelector(
      _getCallNodeTable,
      _getCallNodeFuncIsDuplicate,
      getCallNodeSelfAndSummary,
      (state: State) =>
        threadSelectors.getFilteredThread(state).funcTable.length,
      CallTree.computeFunctionListTimings
    );

  const getCallTree: Selector<CallTree.CallTree> = createSelector(
    threadSelectors.getFilteredThread,
    getCallNodeInfo,
    ProfileSelectors.getCategories,
    threadSelectors.getPreviewFilteredCtssSamples,
    getCallTreeTimings,
    getWeightTypeForCallTree,
    ProfileSelectors.getSourceTable,
    CallTree.getCallTree
  );

  const getNonInvertedCallTreeTimingsWrapper: Selector<CallTree.CallTreeTimings> =
    createSelector(getCallTreeTimingsNonInverted, (timings) => ({
      type: 'NON_INVERTED' as const,
      timings,
    }));

  const getNonInvertedCallTree: Selector<CallTree.CallTree> = createSelector(
    threadSelectors.getFilteredThread,
    _getNonInvertedCallNodeInfo,
    ProfileSelectors.getCategories,
    threadSelectors.getPreviewFilteredCtssSamples,
    getNonInvertedCallTreeTimingsWrapper,
    getWeightTypeForCallTree,
    ProfileSelectors.getSourceTable,
    CallTree.getCallTree
  );

  const getFunctionListTree: Selector<CallTree.CallTree> = createSelector(
    threadSelectors.getFilteredThread,
    _getInvertedCallNodeInfo,
    ProfileSelectors.getCategories,
    threadSelectors.getPreviewFilteredCtssSamples,
    getFunctionListTimings,
    getWeightTypeForCallTree,
    (
      thread,
      callNodeInfoInverted,
      categories,
      previewFilteredCtssSamples,
      functionListTimings,
      weightType
    ) =>
      CallTree.getCallTree(
        thread,
        callNodeInfoInverted,
        categories,
        previewFilteredCtssSamples,
        { type: 'FUNCTION_LIST', timings: functionListTimings },
        weightType
      )
  );

  const getCalleesCallTree: Selector<CallTree.CallTree> = createSelector(
    threadSelectors.getPreviewFilteredThread,
    getCalleesCallNodeInfo,
    ProfileSelectors.getCategories,
    threadSelectors.getPreviewFilteredCtssSamples,
    _getCalleesCallTreeTimings,
    getWeightTypeForCallTree,
    CallTree.getCallTree
  );

  const getCallersCallTree: Selector<CallTree.CallTree> = createSelector(
    threadSelectors.getPreviewFilteredThread,
    getCallersCallNodeInfo,
    ProfileSelectors.getCategories,
    threadSelectors.getPreviewFilteredCtssSamples,
    _getCallersCallTreeTimings,
    getWeightTypeForCallTree,
    CallTree.getCallTree
  );

  const getSourceViewLineTimings: Selector<LineTimings> = createSelector(
    getSourceViewStackLineInfo,
    threadSelectors.getPreviewFilteredCtssSamples,
    getLineTimings
  );

  const getAssemblyViewAddressTimings: Selector<AddressTimings> =
    createSelector(
      getAssemblyViewStackAddressInfo,
      threadSelectors.getPreviewFilteredCtssSamples,
      getAddressTimings
    );

  const getTracedTiming: Selector<CallTree.CallTreeTimings | null> =
    createSelector(
      threadSelectors.getPreviewFilteredCtssSamples,
      getPreviewFilteredCtssSampleCallNodes,
      getCallNodeInfo,
      ProfileSelectors.getProfileInterval,
      (samples, sampleIndexToCallNodeIndex, callNodeInfo, interval) => {
        const CallNodeSelfAndSummary =
          CallTree.computeCallNodeTracedSelfAndSummary(
            samples,
            sampleIndexToCallNodeIndex,
            callNodeInfo.getCallNodeTable().length,
            interval
          );
        if (CallNodeSelfAndSummary === null) {
          return null;
        }
        return CallTree.computeCallTreeTimings(
          callNodeInfo,
          CallNodeSelfAndSummary
        );
      }
    );

  const getTracedTimingNonInverted: Selector<CallTree.CallTreeTimings | null> =
    createSelector(
      threadSelectors.getPreviewFilteredCtssSamples,
      _getSampleIndexToNonInvertedCallNodeIndexForPreviewFilteredCtssThreadNonInverted,
      _getNonInvertedCallNodeInfo,
      ProfileSelectors.getProfileInterval,
      (samples, sampleIndexToCallNodeIndex, callNodeInfo, interval) => {
        const CallNodeSelfAndSummary =
          CallTree.computeCallNodeTracedSelfAndSummary(
            samples,
            sampleIndexToCallNodeIndex,
            callNodeInfo.getCallNodeTable().length,
            interval
          );
        if (CallNodeSelfAndSummary === null) {
          return null;
        }
        return CallTree.computeCallTreeTimings(
          callNodeInfo,
          CallNodeSelfAndSummary
        );
      }
    );

  const getTracedSelfAndTotalForSelectedCallNode: Selector<SelfAndTotal | null> =
    createSelector(
      getSelectedCallNodeIndex,
      getCallNodeInfo,
      getTracedTiming,
      (selectedCallNodeIndex, callNodeInfo, tracedTiming) => {
        if (selectedCallNodeIndex === null || tracedTiming === null) {
          return null;
        }
        return CallTree.getSelfAndTotalForCallNode(
          selectedCallNodeIndex,
          callNodeInfo,
          tracedTiming
        );
      }
    );

  const _getStackTimingByDepthWithMap: Selector<StackTiming.StackTimingByDepthWithMap> =
    createSelector(
      threadSelectors.getFilteredCtssSamples,
      _getSampleCallNodesForFilteredCtssThread,
      getCallNodeInfo,
      getFilteredCallNodeMaxDepthPlusOne,
      ProfileSelectors.getProfileInterval,
      StackTiming.getStackTimingByDepth
    );
  const getStackTimingByDepth: Selector<StackTiming.StackTimingByDepth> = (
    state
  ) => _getStackTimingByDepthWithMap(state).timings;
  const getSameWidthsIndexToTimestampMap: Selector<
    StackTiming.SameWidthsIndexToTimestampMap
  > = (state) =>
    _getStackTimingByDepthWithMap(state).sameWidthsIndexToTimestampMap;

  const _getFlameGraphFuncComparator: Selector<FlameGraph.FlameGraphFuncComparator> =
    createSelector(
      (state: State) => threadSelectors.getFilteredThread(state).funcTable,
      (state: State) => threadSelectors.getFilteredThread(state).resourceTable,
      (state: State) => threadSelectors.getFilteredThread(state).sources,
      (state: State) =>
        threadSelectors.getFilteredThread(state).sourceLocationTable,
      (state: State) => threadSelectors.getFilteredThread(state).stringTable,
      FlameGraph.makeFlameGraphFuncComparator
    );

  const getFlameGraphRows: Selector<FlameGraph.FlameGraphRows> = createSelector(
    (state: State) => _getNonInvertedCallNodeInfo(state).getCallNodeTable(),
    _getFlameGraphFuncComparator,
    FlameGraph.computeFlameGraphRows
  );

  const getFlameGraphTimingNonInverted: Selector<FlameGraph.FlameGraphTiming> =
    createSelector(
      getFlameGraphRows,
      (state: State) => _getNonInvertedCallNodeInfo(state).getCallNodeTable(),
      getCallTreeTimingsNonInverted,
      FlameGraph.getFlameGraphTiming
    );

  const getCallTreeTimingsInverted: Selector<CallTree.CallTreeTimingsInverted> =
    createSelector(
      _getInvertedCallNodeInfo,
      getCallNodeSelfAndSummaryNonInverted,
      CallTree.computeCallTreeTimingsInverted
    );

  const getFlameGraphTimingInverted: Selector<FlameGraph.FlameGraphTiming> =
    createSelector(
      _getInvertedCallNodeInfo,
      getCallTreeTimingsInverted,
      _getFlameGraphFuncComparator,
      FlameGraph.getInvertedFlameGraphTiming
    );

  const getFlameGraphTiming: Selector<FlameGraph.FlameGraphTiming> = (state) =>
    UrlState.getInvertCallstack(state)
      ? getFlameGraphTimingInverted(state)
      : getFlameGraphTimingNonInverted(state);

  const _getCalleesCallTreeTimingsNonInverted: Selector<CallTree.CallTreeTimingsNonInverted> =
    createSelector(
      getCalleesCallNodeInfo,
      getCalleesCallNodeSelfAndSummary,
      CallTree.computeCallTreeTimingsNonInverted
    );

  const getCalleesFlameGraphRows: Selector<FlameGraph.FlameGraphRows> =
    createSelector(
      (state: State) => getCalleesCallNodeInfo(state).getCallNodeTable(),
      _getFlameGraphFuncComparator,
      FlameGraph.computeFlameGraphRows
    );

  const getCalleesFlameGraphTiming: Selector<FlameGraph.FlameGraphTiming> =
    createSelector(
      getCalleesFlameGraphRows,
      (state: State) => getCalleesCallNodeInfo(state).getCallNodeTable(),
      _getCalleesCallTreeTimingsNonInverted,
      FlameGraph.getFlameGraphTiming
    );

  // Callers flame graph: rendered top-down (icicle). The cells are
  // InvertedCallNodeHandle values that map back to CallersCallNodeInfo.
  // The returned object is stateful — it extends the callers CNI and
  // computes per-row timing on demand as the Canvas scrolls — so the selector
  // is keyed only on inputs that change when the underlying tree must be
  // rebuilt. Treat the object's mutations as invisible (no caller observes
  // anything but `getRow(depth)` results, which are write-once / additive).
  const getCallersFlameGraphTiming: Selector<FlameGraph.CallersFlameGraphTiming> =
    createSelector(
      getCallersCallNodeInfo,
      getCallNodeSelfAndSummary,
      _getCallNodeTable,
      getSelectedFunctionIndex,
      _getFlameGraphFuncComparator,
      FlameGraph.createCallersFlameGraphTiming
    );

  // The max depth equals the deepest entry point's non-inverted depth (an entry
  // at non-inverted depth D contributes D ancestor steps above the inverted
  // root). We can read this off the non-inverted call node table without
  // building the callers tree, so the scroll-area height is available before
  // any rows are computed.
  const getCallersFlameGraphMaxDepthPlusOne: Selector<number> = createSelector(
    _getCallNodeTable,
    getSelectedFunctionIndex,
    ProfileData.computeCallersMaxDepthPlusOne
  );

  // Self time panel: previewFiltered(focusSelf(rangeAndTransformFilteredThread,
  //                                      selectedFunc, implFilter))
  // This uses the thread BEFORE the implementation filter so that native frames
  // that are "inside" the selected function's self time are visible even when
  // the implementation filter is set to "JS only". Preview filtering is applied
  // AFTER focusSelf so that dragging a selection only re-slices sample arrays
  // instead of re-running the expensive focusSelf pass over the stack table.
  const _getFocusedSelfTimeThread: Selector<Thread> = createSelector(
    threadSelectors.getRangeAndTransformFilteredThread,
    getSelectedFunctionIndex,
    UrlState.getImplementationFilter,
    (thread, funcIndex, implFilter) => {
      if (funcIndex === null) {
        return thread;
      }
      return Transforms.focusSelf(thread, funcIndex, implFilter);
    }
  );

  const getSelfTimeThread: Selector<Thread> = createSelector(
    _getFocusedSelfTimeThread,
    ProfileSelectors.getPreviewSelection,
    (thread, previewSelection): Thread => {
      if (!previewSelection) {
        return thread;
      }
      const { selectionStart, selectionEnd } = previewSelection;
      return ProfileData.filterThreadSamplesToRange(
        thread,
        selectionStart,
        selectionEnd
      );
    }
  );

  const _getSelfTimeCallNodeInfo: Selector<CallNodeInfo> = createSelector(
    (state: State) => getSelfTimeThread(state).stackTable,
    (state: State) => getSelfTimeThread(state).frameTable,
    ProfileSelectors.getDefaultCategory,
    ProfileData.getCallNodeInfo
  );

  const _getSelfTimeCtssSamples: Selector<SamplesLikeTable> = createSelector(
    getSelfTimeThread,
    threadSelectors.getCallTreeSummaryStrategy,
    CallTree.extractSamplesLikeTable
  );

  const _getSelfTimeSampleIndexToCallNodeIndex: Selector<
    Array<IndexIntoCallNodeTable | null>
  > = createSelector(
    (state: State) => _getSelfTimeCtssSamples(state).stack,
    (state: State) =>
      _getSelfTimeCallNodeInfo(state).getStackIndexToNonInvertedCallNodeIndex(),
    ProfileData.getSampleIndexToCallNodeIndex
  );

  const _getSelfTimeCallNodeSelfAndSummary: Selector<CallNodeSelfAndSummary> =
    createSelector(
      _getSelfTimeCtssSamples,
      _getSelfTimeSampleIndexToCallNodeIndex,
      (state: State) =>
        _getSelfTimeCallNodeInfo(state).getCallNodeTable().length,
      getCallNodeSelfAndSummary,
      (
        samples,
        sampleIndexToCallNodeIndex,
        callNodeCount,
        regularTreeSelfAndSummary
      ) => {
        const selfTimeSelfAndSummary = CallTree.computeCallNodeSelfAndSummary(
          samples,
          sampleIndexToCallNodeIndex,
          callNodeCount
        );
        // Keep flameGraphWidthTotal as the self time panel's own total so the
        // root fills the full flame graph width. Override rootTotalSummary with
        // the regular tree's value so tooltips show percentages relative to all
        // filtered samples.
        return {
          callNodeSelf: selfTimeSelfAndSummary.callNodeSelf,
          flameGraphWidthTotal: selfTimeSelfAndSummary.rootTotalSummary,
          rootTotalSummary: regularTreeSelfAndSummary.rootTotalSummary,
        };
      }
    );

  const _getSelfTimeCallTreeTimings: Selector<CallTree.CallTreeTimings> =
    createSelector(
      _getSelfTimeCallNodeInfo,
      _getSelfTimeCallNodeSelfAndSummary,
      CallTree.computeCallTreeTimings
    );

  const _getSelfTimeCallTreeTimingsNonInverted: Selector<CallTree.CallTreeTimingsNonInverted> =
    createSelector(
      _getSelfTimeCallNodeInfo,
      _getSelfTimeCallNodeSelfAndSummary,
      CallTree.computeCallTreeTimingsNonInverted
    );

  const getSelfTimeCallTree: Selector<CallTree.CallTree> = createSelector(
    getSelfTimeThread,
    _getSelfTimeCallNodeInfo,
    ProfileSelectors.getCategories,
    _getSelfTimeCtssSamples,
    _getSelfTimeCallTreeTimings,
    getWeightTypeForCallTree,
    CallTree.getCallTree
  );

  const _getSelfTimeFlameGraphFuncComparator: Selector<FlameGraph.FlameGraphFuncComparator> =
    createSelector(
      (state: State) => getSelfTimeThread(state).funcTable,
      (state: State) => getSelfTimeThread(state).resourceTable,
      (state: State) => getSelfTimeThread(state).sources,
      (state: State) => getSelfTimeThread(state).sourceLocationTable,
      (state: State) => getSelfTimeThread(state).stringTable,
      FlameGraph.makeFlameGraphFuncComparator
    );

  const _getSelfTimeFlameGraphRows: Selector<FlameGraph.FlameGraphRows> =
    createSelector(
      (state: State) => _getSelfTimeCallNodeInfo(state).getCallNodeTable(),
      _getSelfTimeFlameGraphFuncComparator,
      FlameGraph.computeFlameGraphRows
    );

  const getSelfTimeFlameGraphTiming: Selector<FlameGraph.FlameGraphTiming> =
    createSelector(
      _getSelfTimeFlameGraphRows,
      (state: State) => _getSelfTimeCallNodeInfo(state).getCallNodeTable(),
      _getSelfTimeCallTreeTimingsNonInverted,
      FlameGraph.getFlameGraphTiming
    );

  const getSelfTimeCallNodeMaxDepthPlusOne: Selector<number> = createSelector(
    (state: State) => _getSelfTimeCallNodeInfo(state).getCallNodeTable(),
    (callNodeTable) => callNodeTable.maxDepth + 1
  );

  const getSelfTimeCallNodeInfo: Selector<CallNodeInfo> =
    _getSelfTimeCallNodeInfo;

  const getSelfTimeCtssSamples: Selector<SamplesLikeTable> =
    _getSelfTimeCtssSamples;

  const getSelfTimeCtssSampleCallNodes: Selector<
    Array<IndexIntoCallNodeTable | null>
  > = _getSelfTimeSampleIndexToCallNodeIndex;

  const getSelfTimeCtssSampleCategoriesAndSubcategories: Selector<SampleCategoriesAndSubcategories> =
    createSelector(
      getSelfTimeThread,
      _getSelfTimeCtssSamples,
      ProfileSelectors.getDefaultCategory,
      CallTree.computeUnfilteredCtssSampleCategoriesAndSubcategories
    );

  const getRightClickedCallNodeIndex: Selector<null | IndexIntoCallNodeTable> =
    createSelector(
      getRightClickedCallNodeInfo,
      getCallNodeInfo,
      (rightClickedCallNodeInfo, callNodeInfo) => {
        if (
          rightClickedCallNodeInfo !== null &&
          threadsKey === rightClickedCallNodeInfo.threadsKey
        ) {
          const expectedArea = callNodeInfo.isInverted()
            ? 'INVERTED_TREE'
            : 'NON_INVERTED_TREE';
          if (rightClickedCallNodeInfo.area === expectedArea) {
            return callNodeInfo.getCallNodeIndexFromPath(
              rightClickedCallNodeInfo.callNodePath
            );
          }
        }

        return null;
      }
    );

  // Returns the right-clicked call node index in `area` for this thread, or
  // null if the right-clicked call node belongs to a different thread or area.
  const makeAreaRightClickedCallNodeIndexSelector = (
    area: CallNodeArea,
    callNodeInfoSel: Selector<CallNodeInfo>
  ): Selector<null | IndexIntoCallNodeTable> =>
    createSelector(
      getRightClickedCallNodeInfo,
      callNodeInfoSel,
      (rightClickedCallNodeInfo, callNodeInfo) => {
        if (
          rightClickedCallNodeInfo !== null &&
          rightClickedCallNodeInfo.threadsKey === threadsKey &&
          rightClickedCallNodeInfo.area === area
        ) {
          return callNodeInfo.getCallNodeIndexFromPath(
            rightClickedCallNodeInfo.callNodePath
          );
        }
        return null;
      }
    );

  const getCallersRightClickedCallNodeIndex =
    makeAreaRightClickedCallNodeIndexSelector(
      'CALLERS',
      getCallersCallNodeInfo
    );

  const getCalleesRightClickedCallNodeIndex =
    makeAreaRightClickedCallNodeIndexSelector(
      'CALLEES',
      getCalleesCallNodeInfo
    );

  const getCallersRightClickedFuncIndex: Selector<null | IndexIntoFuncTable> =
    createSelector(
      getCallersRightClickedCallNodeIndex,
      getCallersCallNodeInfo,
      (callNodeIndex, callNodeInfo) => {
        if (callNodeIndex === null) {
          return null;
        }
        return callNodeInfo.funcForNode(callNodeIndex);
      }
    );

  const getRightClickedFunctionIndex: Selector<null | IndexIntoFuncTable> =
    createSelector(
      ProfileSelectors.getProfileViewOptions,
      (profileViewOptions) => {
        const rightClickedFunctionInfo =
          profileViewOptions.rightClickedFunction;
        if (
          rightClickedFunctionInfo !== null &&
          threadsKey === rightClickedFunctionInfo.threadsKey
        ) {
          return rightClickedFunctionInfo.functionIndex;
        }

        return null;
      }
    );

  return {
    unfilteredSamplesRange,
    getWeightTypeForCallTree,
    getCallNodeInfo,
    getNonInvertedCallNodeInfo,
    getCallersCallNodeInfo,
    getCalleesCallNodeInfo,
    getPreviewFilteredCtssSampleCalleesCallNodes:
      _getPreviewFilteredCtssSampleIndexToCalleesCallNodeIndex,
    getSourceViewStackLineInfo,
    getAssemblyViewNativeSymbolIndex,
    getAssemblyViewStackAddressInfo,
    getSelectedCallNodePath,
    getSelectedCallNodeIndex,
    getCallersSelectedCallNodePath,
    getCallersSelectedCallNodeIndex,
    getCalleesSelectedCallNodePath,
    getCalleesSelectedCallNodeIndex,
    getSelectedFunctionIndex,
    getExpandedCallNodePaths,
    getExpandedCallNodeIndexes,
    getCallersExpandedCallNodePaths,
    getCallersExpandedCallNodeIndexes,
    getCalleesExpandedCallNodePaths,
    getCalleesExpandedCallNodeIndexes,
    getSampleCallNodesForFilteredThread,
    getSampleRelationsToSelectedNodeInFilteredThread,
    getSampleRelationsForFunctionListTab,
    getPreviewFilteredCtssSampleCallNodes,
    getPreviewFilteredCtssSampleRelations,
    getPreviewFilteredCtssSampleRelationsToSelectedFunction,
    getSelectedCallNodeIsInvertedRoot,
    getTreeOrderComparatorInFilteredThread,
    getCallTree,
    getNonInvertedCallTree,
    getFunctionListTree,
    getFunctionListTimings,
    getCallersCallTree,
    getCalleesCallTree,
    getCalleesFlameGraphTiming,
    getCallersFlameGraphTiming,
    getCallersFlameGraphMaxDepthPlusOne,
    getSelfTimeThread,
    getSelfTimeCallNodeInfo,
    getSelfTimeCallTree,
    getSelfTimeFlameGraphTiming,
    getSelfTimeCallNodeMaxDepthPlusOne,
    getSelfTimeCtssSamples,
    getSelfTimeCtssSampleCallNodes,
    getSelfTimeCtssSampleCategoriesAndSubcategories,
    getSourceViewLineTimings,
    getAssemblyViewAddressTimings,
    getTracedTiming,
    getTracedTimingNonInverted,
    getTracedSelfAndTotalForSelectedCallNode,
    getStackTimingByDepth,
    getSameWidthsIndexToTimestampMap,
    getFilteredCallNodeMaxDepthPlusOne,
    getNonInvertedFilteredCallNodeMaxDepthPlusOne,
    getFlameGraphTiming,
    getRightClickedCallNodeIndex,
    getRightClickedFunctionIndex,
    getCallersRightClickedCallNodeIndex,
    getCallersRightClickedFuncIndex,
    getCalleesRightClickedCallNodeIndex,
  };
}
