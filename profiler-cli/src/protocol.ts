/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Protocol for communication between profiler-cli client and daemon.
 * Messages are sent as line-delimited JSON over Unix domain sockets.
 */

// Re-export shared types from profile-query
export type {
  MarkerFilterOptions,
  FlatMarkerItem,
  FunctionFilterOptions,
  SampleFilterSpec,
  FilterEntry,
  FilterStackResult,
  SessionContext,
  WithContext,
  StatusResult,
  PermalinkResult,
  PermalinkView,
  FunctionExpandResult,
  FunctionInfoResult,
  FunctionAnnotateResult,
  AnnotateMode,
  ViewRangeResult,
  ThreadInfoResult,
  ThreadListResult,
  ThreadListItem,
  ThreadListOptions,
  ThreadListSort,
  ThreadSamplesResult,
  ThreadSamplesTopDownResult,
  ThreadSamplesBottomUpResult,
  CallTreeNode,
  CallTreeScoringStrategy,
  CategoryBreakdown,
  CategoryBreakdownEntry,
  CategorySubBreakdownEntry,
  FunctionCategoryBreakdown,
  FunctionCategoryBreakdowns,
  CallTreeSummaryStrategy,
  WeightType,
  StrategySelectResult,
  InlineStatus,
  ThreadMarkersResult,
  ThreadNetworkResult,
  NetworkRequestEntry,
  NetworkRequestSort,
  NetworkPhaseTimings,
  NetworkSummaryRequest,
  ThreadNetworkSummary,
  ProfileNetworkSummary,
  ProfileNetworkThreadBreakdown,
  ThreadFunctionsResult,
  ThreadPageLoadResult,
  NavigationMilestone,
  PageLoadResourceEntry,
  PageLoadCategoryEntry,
  JankPeriod,
  JankFunction,
  DurationStats,
  RateStats,
  MarkerGroupData,
  MarkerInfoResult,
  MarkerInfoMultiResult,
  MarkerStackResult,
  MarkerSelectResult,
  SelectedMarkerSummary,
  StackTraceData,
  ProfileInfoResult,
  ProfileMetaResult,
  ProfileLogsResult,
  ProfileMarkersResult,
  ProfileMarkerItem,
  ProfileMarkersThreadBreakdown,
  ProfileSaveResult,
  ThreadSelectResult,
  CounterSummary,
  CounterListResult,
  CounterInfoResult,
  SourceEntry,
  SourceMapLocation,
  SourceMapSourcesResult,
  ApplySourceMapResult,
  ScreenshotWindow,
  ScreenshotWindowSummary,
  ScreenshotSize,
  ScreenshotFrame,
  ScreenshotListResult,
  SavedScreenshot,
  ScreenshotSaveResult,
  ScreenshotQueryOptions,
  ScreenshotSaveOptions,
} from '../../src/profile-query/types';
export type { CallTreeCollectionOptions } from '../../src/profile-query/formatters/call-tree';

// Import types for use in type definitions
import type {
  MarkerFilterOptions,
  FunctionFilterOptions,
  SampleFilterSpec,
  WithContext,
  StatusResult,
  PermalinkResult,
  FunctionExpandResult,
  FunctionInfoResult,
  FunctionAnnotateResult,
  AnnotateMode,
  ViewRangeResult,
  ThreadInfoResult,
  StrategySelectResult,
  CallTreeSummaryStrategy,
  ThreadListResult,
  ThreadListOptions,
  MarkerStackResult,
  MarkerSelectResult,
  MarkerInfoResult,
  MarkerInfoMultiResult,
  ProfileInfoResult,
  ProfileMetaResult,
  ThreadSamplesResult,
  ThreadSamplesTopDownResult,
  ThreadSamplesBottomUpResult,
  ThreadMarkersResult,
  ThreadNetworkResult,
  NetworkRequestSort,
  ThreadFunctionsResult,
  ThreadPageLoadResult,
  FilterStackResult,
  ProfileLogsResult,
  ProfileMarkersResult,
  ProfileSaveResult,
  ThreadSelectResult,
  CounterListResult,
  CounterInfoResult,
  SourceMapSourcesResult,
  ApplySourceMapResult,
  ScreenshotListResult,
  ScreenshotSaveResult,
  ScreenshotQueryOptions,
  ScreenshotSaveOptions,
} from '../../src/profile-query/types';
import type { CallTreeCollectionOptions } from '../../src/profile-query/formatters/call-tree';

export type ClientMessage =
  | {
      type: 'command';
      command: ClientCommand;
      /** Also build a profiler.firefox.com URL for the view this command shows. */
      permalink?: PermalinkFormat;
    }
  | { type: 'shutdown' }
  | { type: 'status' };

export type ClientCommand =
  | {
      command: 'profile';
      subcommand: 'info' | 'threads';
      all?: boolean;
      search?: string;
    }
  | {
      command: 'profile';
      subcommand: 'meta';
    }
  | {
      command: 'profile';
      subcommand: 'markers';
      markerFilters?: MarkerFilterOptions & { thread?: string };
    }
  | {
      command: 'profile';
      subcommand: 'logs';
      logFilters?: {
        thread?: string;
        module?: string;
        level?: string;
        search?: string;
        limit?: number;
      };
    }
  | {
      command: 'profile';
      subcommand: 'save';
      /** Absolute destination file or directory (resolved client-side). */
      path: string;
      force: boolean;
    }
  | {
      command: 'thread';
      subcommand:
        | 'info'
        | 'list'
        | 'select'
        | 'samples'
        | 'samples-top-down'
        | 'samples-bottom-up'
        | 'markers'
        | 'functions'
        | 'network'
        | 'page-load';
      thread?: string;
      includeIdle?: boolean;
      search?: string;
      strategy?: CallTreeSummaryStrategy;
      markerFilters?: MarkerFilterOptions;
      functionFilters?: FunctionFilterOptions;
      threadListOptions?: ThreadListOptions;
      callTreeOptions?: CallTreeCollectionOptions;
      networkFilters?: {
        searchString?: string;
        minDuration?: number;
        maxDuration?: number;
        limit?: number;
        sort?: NetworkRequestSort;
      };
      pageLoadOptions?: {
        navigationIndex?: number;
        jankLimit?: number;
      };
      /** Ephemeral sample filters applied only to this command invocation */
      sampleFilters?: SampleFilterSpec[];
    }
  | {
      command: 'marker';
      subcommand: 'info' | 'select' | 'stack';
      /** Single handle, for `stack` and `select`. */
      marker?: string;
      /** Handle specs for `info`, e.g. ["m-0-42", "m-0-50..m-0-53"]. */
      markers?: string[];
    }
  | {
      command: 'counter';
      subcommand: 'list' | 'info';
      counter?: string;
    }
  | {
      command: 'screenshot';
      subcommand: 'list';
      options: ScreenshotQueryOptions;
      limit?: number;
    }
  | {
      command: 'screenshot';
      subcommand: 'save';
      /** Handle specs, e.g. ["m-0-42", "m-0-50..m-0-53"]. Empty selects by `options`. */
      markers: string[];
      options: ScreenshotSaveOptions;
      /** Absolute destination directory (resolved client-side). */
      dir: string;
    }
  | { command: 'sample'; subcommand: 'info' | 'select'; sample?: string }
  | {
      command: 'function';
      subcommand: 'info' | 'select' | 'expand' | 'annotate';
      function?: string;
      annotateMode?: AnnotateMode;
      symbolServerUrl?: string;
      /** "file", "function", or a number of context lines (e.g. "2") */
      annotateContext?: string;
      strategy?: CallTreeSummaryStrategy;
    }
  | {
      command: 'strategy';
      strategy: CallTreeSummaryStrategy;
    }
  | {
      command: 'zoom';
      subcommand: 'push' | 'pop' | 'clear';
      range?: string;
    }
  | {
      command: 'filter';
      subcommand: 'push' | 'pop' | 'list' | 'clear';
      thread?: string;
      spec?: SampleFilterSpec;
      count?: number;
    }
  | {
      command: 'sourcemap';
      subcommand: 'sources' | 'apply';
      /** Absolute path to the `.map` file (resolved client-side). */
      path?: string;
      /** `src-N` handle of the target source; skips auto-matching when set. */
      to?: string;
    }
  | { command: 'status' }
  | { command: 'permalink'; short?: boolean };

/** `short` goes through the share.firefox.dev shortener. */
export type PermalinkFormat = 'long' | 'short';

/**
 * Outcome of a `--permalink` request. The link is best effort: a failure to
 * build it (e.g. an unpublished local file) must not fail the command itself.
 */
export type PermalinkOutcome = PermalinkResult | { error: string };

export type ServerResponse =
  | {
      type: 'success';
      result: string | CommandResult;
      permalink?: PermalinkOutcome;
    }
  | { type: 'error'; error: string }
  | { type: 'loading' }
  | { type: 'symbolicating' }
  | { type: 'ready' };

/**
 * CommandResult is a union of all possible structured result types.
 * Commands can return either a string (legacy) or a structured result.
 */
export type CommandResult =
  | StatusResult
  | PermalinkResult
  | WithContext<FunctionExpandResult>
  | WithContext<FunctionInfoResult>
  | ViewRangeResult
  | FilterStackResult
  | WithContext<ThreadInfoResult>
  | WithContext<ThreadListResult>
  | WithContext<MarkerStackResult>
  | WithContext<MarkerSelectResult>
  | WithContext<MarkerInfoResult>
  | WithContext<MarkerInfoMultiResult>
  | WithContext<ProfileInfoResult>
  | WithContext<ProfileMetaResult>
  | WithContext<ThreadSamplesResult>
  | WithContext<ThreadSamplesTopDownResult>
  | WithContext<ThreadSamplesBottomUpResult>
  | WithContext<ThreadMarkersResult>
  | WithContext<ThreadFunctionsResult>
  | WithContext<ThreadNetworkResult>
  | WithContext<FunctionAnnotateResult>
  | WithContext<ProfileLogsResult>
  | WithContext<ProfileMarkersResult>
  | WithContext<ProfileSaveResult>
  | WithContext<ThreadPageLoadResult>
  | WithContext<ThreadSelectResult>
  | WithContext<StrategySelectResult>
  | WithContext<CounterListResult>
  | WithContext<CounterInfoResult>
  | WithContext<ScreenshotListResult>
  | WithContext<ScreenshotSaveResult>
  | WithContext<SourceMapSourcesResult>
  | WithContext<ApplySourceMapResult>;

export interface SessionMetadata {
  id: string;
  socketPath: string;
  logPath: string;
  pid: number;
  profilePath: string;
  createdAt: string;
  buildHash: string;
}
