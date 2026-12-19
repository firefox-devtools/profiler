/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type {
  Action,
  DataSource,
  PreviewSelection,
  ImplementationFilter,
  CallTreeSummaryStrategy,
  RequestedLib,
  TrackReference,
  TimelineType,
  CheckedSharingOptions,
  SharingMode,
  LastNonShiftClickInformation,
} from './actions';
import type { TabSlug } from '../app-logic/tabs-handling';
import type { StartEndRange, CssPixels, Milliseconds, Address } from './units';
import type {
  Profile,
  ThreadIndex,
  Pid,
  TabID,
  IndexIntoSourceTable,
  IndexIntoFuncTable,
} from './profile';

import type {
  CallNodePath,
  GlobalTrack,
  LocalTrack,
  TrackIndex,
  MarkerIndex,
  ThreadsKey,
  NativeSymbolInfo,
  OfferedSourceSharingPreset,
} from './profile-derived';
import type { Attempt } from '../utils/errors';
import type { TransformStacksPerThread } from './transforms';
import type { SingleColumnSortState } from 'firefox-profiler/utils/column-sort-state';
import type JSZip from 'jszip';
import type { FormatEdits } from '../profile-logic/js-format/types';
import type { BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { ResponseInputItem } from 'openai/resources/responses/responses';
import type { IndexIntoZipFileTable } from '../profile-logic/zip-files';
import type { PathSet } from '../utils/path';
import type { UploadedProfileInformation as ImportedUploadedProfileInformation } from '../app-logic/uploaded-profiles-db';
import type { BrowserConnectionStatus } from '../app-logic/browser-connection';

export type Reducer<T> = (state: T | undefined, action: Action) => T;

// This type is defined in uploaded-profiles-db.js because it is very tied to
// the data stored in our local IndexedDB, and we don't want to change it
// lightly, without changing the DB code.
// We reexport this type here mostly for easier access.
export type UploadedProfileInformation = ImportedUploadedProfileInformation;

export type SymbolicationStatus = 'DONE' | 'SYMBOLICATING';
export type SourceMapSymbolicationStatus =
  | 'INACTIVE'
  | 'FETCHING'
  | 'SYMBOLICATING';
export type ThreadViewOptions = {
  readonly selectedNonInvertedCallNodePath: CallNodePath;
  readonly selectedInvertedCallNodePath: CallNodePath;
  readonly expandedNonInvertedCallNodePaths: PathSet;
  readonly expandedInvertedCallNodePaths: PathSet;
  readonly selectedNetworkMarker: MarkerIndex | null;
  // Track the number of transforms to detect when they change via browser
  // navigation. This helps us know when to reset paths that may be invalid
  // in the new transform state.
  readonly lastSeenTransformCount: number;
};

export type ThreadViewOptionsPerThreads = {
  [K in ThreadsKey]: ThreadViewOptions;
};

export type TableViewOptions = {
  readonly fixedColumnWidths: Array<CssPixels> | null;
};

export type TableViewOptionsPerTab = { [K in TabSlug]: TableViewOptions };

export type RightClickedCallNode = {
  readonly threadsKey: ThreadsKey;
  readonly callNodePath: CallNodePath;
};

export type RightClickedFunction = {
  readonly threadsKey: ThreadsKey;
  readonly functionIndex: IndexIntoFuncTable;
};

export type MarkerReference = {
  readonly threadsKey: ThreadsKey;
  readonly markerIndex: MarkerIndex;
};

export type SelectedMarkersPerThread = {
  [key: ThreadsKey]: MarkerIndex | null;
};

export type SelectedFunctionsPerThread = {
  [key: ThreadsKey]: IndexIntoFuncTable | null;
};

/**
 * Profile view state
 */
export type ProfileViewState = {
  readonly viewOptions: {
    perThread: ThreadViewOptionsPerThreads;
    symbolicationStatus: SymbolicationStatus;
    sourceMapSymbolicationStatus: SourceMapSymbolicationStatus;
    waitingForLibs: Set<RequestedLib>;
    previewSelection: PreviewSelection | null;
    scrollToSelectionGeneration: number;
    focusCallTreeGeneration: number;
    rootRange: StartEndRange;
    lastNonShiftClick: LastNonShiftClickInformation | null;
    rightClickedTrack: TrackReference | null;
    rightClickedCallNode: RightClickedCallNode | null;
    rightClickedFunction: RightClickedFunction | null;
    rightClickedMarker: MarkerReference | null;
    hoveredMarker: MarkerReference | null;
    mouseTimePosition: Milliseconds | null;
    perTab: TableViewOptionsPerTab;
  };
  readonly profile: Profile | null;
  globalTracks: GlobalTrack[];
  localTracksByPid: Map<Pid, LocalTrack[]>;
};

export type AppViewState =
  | { readonly phase: 'ROUTE_NOT_FOUND' }
  | { readonly phase: 'TRANSITIONING_FROM_STALE_PROFILE' }
  | { readonly phase: 'PROFILE_LOADED' }
  | { readonly phase: 'DATA_LOADED' }
  | { readonly phase: 'DATA_RELOAD' }
  | { readonly phase: 'FATAL_ERROR'; readonly error: Error }
  | {
      readonly phase: 'INITIALIZING';
      readonly additionalData?: {
        readonly attempt: Attempt | null;
        readonly message: string;
      };
    };

export type Phase = AppViewState['phase'];

/**
 * This represents the finite state machine for loading zip files. The phase represents
 * where the state is now.
 */
export type ZipFileState =
  | {
      readonly phase: 'NO_ZIP_FILE';
      readonly zip: null;
      readonly pathInZipFile: null;
    }
  | {
      readonly phase: 'LIST_FILES_IN_ZIP_FILE';
      readonly zip: JSZip;
      readonly pathInZipFile: null;
    }
  | {
      readonly phase: 'PROCESS_PROFILE_FROM_ZIP_FILE';
      readonly zip: JSZip;
      readonly pathInZipFile: string;
    }
  | {
      readonly phase: 'FAILED_TO_PROCESS_PROFILE_FROM_ZIP_FILE';
      readonly zip: JSZip;
      readonly pathInZipFile: string;
    }
  | {
      readonly phase: 'FILE_NOT_FOUND_IN_ZIP_FILE';
      readonly zip: JSZip;
      readonly pathInZipFile: string;
    }
  | {
      readonly phase: 'VIEW_PROFILE_IN_ZIP_FILE';
      readonly zip: JSZip;
      readonly pathInZipFile: string;
    };

export type IsOpenPerPanelState = { [K in TabSlug]: boolean };

export type UrlSetupPhase = 'initial-load' | 'loading-profile' | 'done';

/*
 * Experimental features that are mostly disabled by default. You need to enable
 * them from the DevTools console with `experimental.enable<feature-camel-case>()`,
 * e.g. `experimental.enableEventDelayTracks()`.
 */
export type ExperimentalFlags = {
  readonly eventDelayTracks: boolean;
  readonly cpuGraphs: boolean;
  readonly processCPUTracks: boolean;
};

export type AppState = {
  readonly view: AppViewState;
  readonly urlSetupPhase: UrlSetupPhase;
  readonly hasZoomedViaMousewheel: boolean;
  readonly isSidebarOpenPerPanel: IsOpenPerPanelState;
  readonly sidebarOpenCategories: Map<string, Set<number>>;
  readonly lastVisibleThreadTabSlug: TabSlug;
  readonly trackThreadHeights: Record<ThreadsKey, CssPixels>;
  readonly isNewlyPublished: boolean;
  readonly isDragAndDropDragging: boolean;
  readonly isDragAndDropOverlayRegistered: boolean;
  readonly experimental: ExperimentalFlags;
  readonly currentProfileUploadedInformation: UploadedProfileInformation | null;
  readonly browserConnectionStatus: BrowserConnectionStatus;
};

export type UploadPhase =
  | 'local'
  | 'compressing'
  | 'uploading'
  | 'uploaded'
  | 'error';

export type UploadState = {
  phase: UploadPhase;
  uploadProgress: number;
  error: Error | unknown;
  abortFunction: () => void;
  generation: number;
};

export type ProfileEncodingResult =
  | { type: 'SUCCESS'; profileData: Blob }
  | { type: 'ERROR'; error: Error };

export type SanitizedProfileEncodingState =
  | {
      phase: 'INITIAL';
    }
  | {
      phase: 'ENCODING';
      sanitizedProfile: Profile;
      encodingPromise: Promise<ProfileEncodingResult>;
    }
  | {
      phase: 'DONE';
      sanitizedProfile: Profile;
      profileData: Blob;
    }
  | { phase: 'ERROR'; sanitizedProfile: Profile; error: Error };

/**
 * The file formats the publish panel can encode a profile in, a subset of
 * ProfileFileFormat. Uploads always use 'jslb-gz'. 'json-gz' is only encoded
 * while the menu next to the Save button is open.
 */
export type PublishProfileFormat = 'jslb-gz' | 'json-gz';

export type SourceFileSelection = {
  readonly sourceIndexes: ReadonlySet<IndexIntoSourceTable>;
  // The preset the files come from, so that it stays checked when another
  // preset happens to select the same files. null for edits of the file tree.
  readonly preset: OfferedSourceSharingPreset | null;
};

export type PublishState = {
  readonly checkedSharingOptions: Record<SharingMode, CheckedSharingOptions>;
  // Captured when the panel opens, before later source downloads can change it.
  readonly defaultSourceFiles: Record<
    SharingMode,
    ReadonlySet<IndexIntoSourceTable>
  >;
  // The source files the user picked in the publish panel, per sharing mode.
  // `null` means the user hasn't touched the selection yet, in which case the
  // default selection applies.
  readonly sourceFileSelection: Record<SharingMode, SourceFileSelection | null>;
  // Per sharing mode, so that work finishing for one panel doesn't replace
  // what the other one shows, and per format.
  readonly sanitizedProfileEncodingState: Record<
    SharingMode,
    Record<PublishProfileFormat, SanitizedProfileEncodingState>
  >;
  readonly sourceCodeFetch: Record<SharingMode, SourceCodeFetchState>;
  readonly upload: UploadState;
  readonly isHidingStaleProfile: boolean;
  readonly hasSanitizedProfile: boolean;
  readonly prePublishedState: State | null;
};

/**
 * The progress of fetching the source files picked in the publish panel, which
 * happens when sharing or on request.
 */
export type SourceCodeFetchState = {
  readonly isFetching: boolean;
  readonly totalCount: number;
  readonly completedCount: number;
  // Bumped when a fetch is cancelled, so that the in-flight one can tell.
  readonly generation: number;
};

export type ZippedProfilesState = {
  zipFile: ZipFileState;
  error: Error | null;
  selectedZipFileIndex: IndexIntoZipFileTable | null;
  // In practice this should never contain null, but needs to support the
  // TreeView interface.
  expandedZipFileIndexes: Array<IndexIntoZipFileTable | null>;
};

export type SourceViewState = {
  scrollGeneration: number;
  // Optional line number to scroll to in the source view.
  scrollToLineNumber?: number;
  // Optional column number on scrollToLineNumber. This is used to find the
  // right line when the source view is pretty-printed.
  scrollToColumnNumber?: number;
  // Index into source table. Contains information (filename and uuid) about the
  // source. Null if a function without a file path was double clicked.
  sourceIndex: IndexIntoSourceTable | null;
  // The line number of the highlighted line in the source view.
  highlightedLine: number | null;
  // The column number on the highlighted line, if known.
  highlightedColumn: number | null;
  // Whether the source view shows the source pretty-printed. This is only
  // true if the source can be pretty-printed, and it's the value in the URL.
  isPrettyPrinted: boolean;
  // Whether the user turned pretty-printing on. Unlike isPrettyPrinted, this
  // stays the same when a source that can't be pretty-printed is shown, so
  // that pretty-printing comes back for the next JS source.
  prefersPrettyPrinting: boolean;
};

export type AssemblyViewState = {
  // Whether the assembly view panel is open within the bottom box. This can be
  // true even if the bottom box itself is closed.
  isOpen: boolean;
  // When this is incremented, the assembly view scrolls to the "hotspot" line.
  scrollGeneration: number;
  // Optional instruction address to scroll to in the assembly view.
  scrollToInstructionAddress?: number;
  // The address of the highlighted instruction in the assembly view.
  highlightedInstruction: number | null;
  // The list of native symbols whose assembly code should be accessible in the
  // assembly view. Often empty or just one element, but sometimes this can have
  // multiple elements, for example the different JIT compilations of one JS function.
  nativeSymbols: NativeSymbolInfo[];
  // The index in `nativeSymbols` for the symbol whose assembly code is being shown at the moment.
  // Null if nativeSymbols is empty.
  currentNativeSymbol: number | null;
};

export type DecodedInstruction = {
  address: Address;
  decodedString: string;
};

export type SourceCodeStatus =
  | { type: 'LOADING'; source: CodeLoadingSource }
  | { type: 'ERROR'; errors: SourceCodeLoadingError[] }
  | { type: 'AVAILABLE'; code: string };

export type AssemblyCodeStatus =
  | { type: 'LOADING'; source: CodeLoadingSource }
  | { type: 'ERROR'; errors: ApiQueryError[] }
  | { type: 'AVAILABLE'; instructions: DecodedInstruction[] };

export type CodeLoadingSource =
  | { type: 'URL'; url: string }
  | { type: 'BROWSER_CONNECTION' };

export type ApiQueryError =
  | {
      type: 'NETWORK_ERROR';
      url: string;
      networkErrorMessage: string;
    }
  // Used when the symbol server reported an error, for example because our
  // request was bad.
  | {
      type: 'SYMBOL_SERVER_API_ERROR';
      apiErrorMessage: string;
    }
  // Used when the symbol server's response was bad.
  | {
      type: 'SYMBOL_SERVER_API_MALFORMED_RESPONSE';
      errorMessage: string;
    }
  // Used when the browser API reported an error, for example because our
  // request was bad.
  | {
      type: 'BROWSER_CONNECTION_ERROR';
      browserConnectionErrorMessage: string;
    }
  // Used when the browser's response was bad.
  | {
      type: 'BROWSER_API_ERROR';
      apiErrorMessage: string;
    }
  | {
      type: 'BROWSER_API_MALFORMED_RESPONSE';
      errorMessage: string;
    };

export type SourceCodeLoadingError =
  | ApiQueryError
  | { type: 'NO_KNOWN_CORS_URL' }
  | {
      type: 'NOT_PRESENT_IN_ARCHIVE';
      url: string;
      pathInArchive: string;
    }
  | {
      type: 'ARCHIVE_PARSING_ERROR';
      url: string;
      parsingErrorMessage: string;
    }
  | {
      type: 'NOT_PRESENT_IN_BROWSER';
      sourceUuid: string;
      url: string;
      errorMessage: string;
    };

export type ProfileSpecificUrlState = {
  selectedThreads: Set<ThreadIndex> | null;
  implementation: ImplementationFilter;
  lastSelectedCallTreeSummaryStrategy: CallTreeSummaryStrategy;
  invertCallTree: boolean;
  invertFlameGraph: boolean;
  includeIdleSamples: boolean;
  showUserTimings: boolean;
  stackChartSameWidths: boolean;
  committedRanges: StartEndRange[];
  callTreeSearchString: string;
  markersSearchString: string;
  networkSearchString: string;
  transforms: TransformStacksPerThread;
  timelineType: TimelineType;
  sourceView: SourceViewState;
  assemblyView: AssemblyViewState;
  isBottomBoxOpenPerPanel: IsOpenPerPanelState;
  isBottomBoxFullscreen: boolean;
  globalTrackOrder: TrackIndex[];
  hiddenGlobalTracks: Set<TrackIndex>;
  hiddenLocalTracksByPid: Map<Pid, Set<TrackIndex>>;
  localTrackOrderByPid: Map<Pid, TrackIndex[]>;
  localTrackOrderChangedPids: Set<Pid>;
  showJsTracerSummary: boolean;
  tabFilter: TabID | null;
  legacyThreadOrder: ThreadIndex[] | null;
  legacyHiddenThreads: ThreadIndex[] | null;
  selectedMarkers: SelectedMarkersPerThread;
  selectedFunctions: SelectedFunctionsPerThread;
  markerTableSort: SingleColumnSortState[] | null;
  functionListSort: SingleColumnSortState[] | null;
};

export type UrlState = {
  readonly dataSource: DataSource;
  // This is used for the "public" dataSource".
  readonly hash: string;
  // This is used for the "from-url" dataSource.
  readonly profileUrl: string;
  // This is used for the "compare" dataSource, to compare 2 profiles.
  readonly profilesToCompare: string[] | null;
  readonly selectedTab: TabSlug;
  readonly pathInZipFile: string | null;
  readonly profileName: string | null;
  readonly profileSpecific: ProfileSpecificUrlState;
  readonly symbolServerUrl: string | null;
};

/**
 * Localization State
 */
export type PseudoStrategy = null | 'bidi' | 'accented';

/**
 * Map of icons to their class names
 */
export type IconsWithClassNames = Map<string, string>;

export type SourceCodeCacheState = {
  // Bumped on PROFILE_LOADED. Loading actions carry the value from when their
  // fetch started, and the ones from an older generation are dropped.
  readonly generation: number;
  readonly statuses: Map<IndexIntoSourceTable, SourceCodeStatus>;
};

// The result of pretty-printing a source, see FormatEdits. While the format
// worker is busy, isDone is false and the edits only cover the start of the
// code.
export type SourceFormattingStatus = {
  readonly edits: FormatEdits;
  readonly isDone: boolean;
};

export type SourceFormattingCacheState = {
  // Bumped on PROFILE_LOADED, like SourceCodeCacheState.generation. The
  // formatting actions carry the value from when formatting started.
  readonly generation: number;
  readonly statuses: Map<IndexIntoSourceTable, SourceFormattingStatus>;
};

export type CodeState = {
  readonly sourceCodeCache: SourceCodeCacheState;
  readonly assemblyCodeCache: Map<string, AssemblyCodeStatus>;
  readonly sourceFormattingCache: SourceFormattingCacheState;
};

/**
 * Profile chat state. Nothing here is URL state: a reload starts a new chat.
 */
export type ChatStatus = 'idle' | 'streaming' | 'running-tool' | 'error';

// How a chat turn ended.
export type ChatTurnOutcome =
  | { readonly type: 'done' }
  | { readonly type: 'cancelled' }
  | { readonly type: 'max-tokens' }
  // The conversation no longer fits in the model's context window.
  | { readonly type: 'context-full' }
  | { readonly type: 'tool-limit' }
  | { readonly type: 'refusal'; readonly explanation: string | null };

// Why a chat turn failed.
// `provider` is the name shown in the message, e.g. "OpenAI" or
// "localhost:11434".
export type ChatError =
  | {
      readonly type: 'auth';
      readonly provider: string;
      readonly message: string;
    }
  | { readonly type: 'rate-limit'; readonly provider: string }
  | { readonly type: 'permission'; readonly message: string }
  | {
      readonly type: 'connection';
      readonly provider: string;
      readonly message: string;
    }
  | {
      readonly type: 'api';
      readonly status: number | null;
      readonly message: string;
    }
  | { readonly type: 'unknown'; readonly message: string };

// The conversation exactly as sent to the API, in the provider's own message
// format. Append-only.
export type ChatConversation =
  | { readonly format: 'anthropic'; readonly messages: BetaMessageParam[] }
  | {
      readonly format: 'openai-chat';
      readonly messages: ChatCompletionMessageParam[];
    }
  | {
      readonly format: 'openai-responses';
      readonly messages: ResponseInputItem[];
    };

// A starter question offered in the empty chat. The text is localized in the
// component.
export type ChatSuggestion =
  | { readonly type: 'selected-range' }
  | { readonly type: 'selected-function'; readonly functionName: string }
  | { readonly type: 'selected-marker'; readonly markerName: string }
  | { readonly type: 'selected-network-request' }
  | { readonly type: 'longest-markers' }
  | { readonly type: 'main-thread-functions' }
  | { readonly type: 'busiest-threads' }
  | { readonly type: 'main-problems' };

/**
 * A part of the view that the chat tells the model about with each message,
 * shown next to the message box. The range times are formatted.
 */
export type ChatViewContextItem =
  | { readonly type: 'thread'; readonly name: string }
  // The zoomed-in range, which the profiler commands use.
  | {
      readonly type: 'committed-range';
      readonly start: string;
      readonly end: string;
    }
  // The range selected in the timeline, without zooming in.
  | {
      readonly type: 'preview-selection';
      readonly start: string;
      readonly end: string;
    }
  | { readonly type: 'function'; readonly name: string }
  // The selected marker of the selected threads, in any tab, like
  // profiler-cli's status.
  | { readonly type: 'marker'; readonly name: string }
  // The request selected in the network chart.
  | { readonly type: 'network-request'; readonly name: string };

export type ChatConversationFormat = ChatConversation['format'];

// The provider choices in the chat settings. Each one uses one conversation
// format, see src/app-logic/profile-chat/provider-settings.ts.
export type ChatProviderPreset =
  | 'anthropic'
  | 'openai'
  | 'openrouter'
  | 'local'
  | 'custom';

export type ChatState = {
  // Whether the experimental chat is shown at all.
  readonly isFeatureEnabled: boolean;
  readonly isOpen: boolean;
  readonly status: ChatStatus;
  // Shown when the last turn failed.
  readonly error: ChatError | null;
  // Shown when the last turn ended early, e.g. cancelled or cut off.
  readonly notice: ChatTurnOutcome | null;
  readonly conversation: ChatConversation;
  // Text of the response that is currently streaming in.
  readonly streamingText: string;
  readonly providerPreset: ChatProviderPreset;
  // The model and server of the provider, which the conversation can't
  // change. The base URL is '' for Anthropic, and the model is null when none
  // is chosen yet.
  readonly providerModel: string | null;
  readonly providerBaseURL: string;
  // Whether the settings of the selected provider are complete.
  readonly hasCredentials: boolean;
  // Incremented whenever the conversation is reset, so that a turn that is
  // still running for the previous conversation can't write into the new one.
  readonly conversationId: number;
  // The message being written, kept here so that closing the drawer keeps it.
  readonly draft: string;
  // The URL state when the last turn started and when it ended, so that the
  // view that the model's commands changed can be restored. Null before the
  // first turn of a conversation, and the end one while a turn runs.
  readonly viewBeforeTurn: UrlState | null;
  readonly viewAfterTurn: UrlState | null;
};

/**
 * One entry of the chat transcript as rendered, derived from the conversation.
 */
export type ChatTranscriptItem = ChatTranscriptMessage | ChatTranscriptToolCall;

/**
 * A message of the user or of the model, in the chat transcript.
 */
export type ChatTranscriptMessage =
  | { readonly type: 'user'; readonly text: string }
  | { readonly type: 'assistant'; readonly text: string };

/**
 * A profiler-cli command that the model ran, in the chat transcript.
 */
export type ChatTranscriptToolCall = {
  readonly type: 'tool-call';
  readonly id: string;
  // The profiler-cli command line the model ran.
  readonly command: string;
  // Null while the command is still running.
  readonly result: {
    readonly text: string;
    readonly isError: boolean;
  } | null;
};

export type State = {
  readonly app: AppState;
  readonly profileView: ProfileViewState;
  readonly urlState: UrlState;
  readonly icons: IconsWithClassNames;
  readonly zippedProfiles: ZippedProfilesState;
  readonly publish: PublishState;
  readonly code: CodeState;
  readonly chat: ChatState;
};
