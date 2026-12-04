/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Text formatters for CommandResult types.
 * These functions convert structured JSON results into human-readable text output.
 */

import type {
  StatusResult,
  PermalinkResult,
  SessionContext,
  WithContext,
  FunctionExpandResult,
  FunctionInfoResult,
  FunctionAnnotateResult,
  ViewRangeResult,
  FilterStackResult,
  ThreadInfoResult,
  ThreadListResult,
  MarkerStackResult,
  MarkerCauseResult,
  MarkerCriticalPathResult,
  CausalMarkerRef,
  CausalLinkEnd,
  CriticalPathSegment,
  MarkerInfoResult,
  MarkerInfoMultiResult,
  ProfileInfoResult,
  ProfileMetaResult,
  ThreadSamplesResult,
  ThreadSamplesTopDownResult,
  ThreadSamplesBottomUpResult,
  ThreadMarkersResult,
  ThreadFunctionsResult,
  ThreadNetworkResult,
  ThreadPageLoadResult,
  NetworkPhaseTimings,
  NetworkSummaryRequest,
  ThreadNetworkSummary,
  ProfileNetworkSummary,
  MarkerGroupData,
  CallTreeNode,
  CategoryBreakdown,
  InlineStatus,
  FilterEntry,
  SampleFilterSpec,
  ProfileLogsResult,
  ProfileMarkersResult,
  ThreadSelectResult,
  StrategySelectResult,
  CallTreeSummaryStrategy,
  WeightType,
  CounterSummary,
  CounterListResult,
  CounterInfoResult,
  SourceEntry,
  SourceMapLocation,
  SourceMapSourcesResult,
  ApplySourceMapResult,
  ProfileSaveResult,
} from './protocol';
import type { StartEndRange } from 'firefox-profiler/types';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import { truncateFunctionName } from '../../src/profile-query/function-list';
import { describeSpec } from '../../src/profile-query/filter-stack';
import {
  formatTimestamp as formatDuration,
  formatSeconds,
  formatBytes,
} from 'firefox-profiler/utils/format-numbers';

// Maximum display width for function names in call-tree and sample views.
const FUNC_NAME_WIDTH = 120;

/**
 * Suffix appended to a function name to indicate inline status.
 * Empty string if the frame is not inlined.
 */
function inlineSuffix(status: InlineStatus | undefined): string {
  if (status === 'inlined') {
    return ' (inl)';
  }
  if (status === 'divergent') {
    return ' (inl?)';
  }
  return '';
}

const INLINE_LEGEND =
  'Note: (inl) = inlined by the compiler into the nearest non-inlined ancestor above. ' +
  '(inl?) = some calls were inlined by the compiler.';

const BAR_WIDTH = 28;

function createTimestampFormatter(context: {
  currentViewRange: StartEndRange | null;
  rootRange: StartEndRange;
}) {
  const range = context.currentViewRange ?? context.rootRange;
  // Resolve a thousandth of the view, with at least millisecond precision
  // and a nanosecond floor to avoid exposing floating-point noise.
  const precision = Math.max(
    0.000001,
    Math.min(1, (range.end - range.start) / 1000)
  );
  return (time: number) => formatSeconds(time, 5, 3, precision);
}

/**
 * Render aligned `label / bar / count / percentage` rows. `barRatio` is the
 * fraction of the bar's full width to fill, which is not always the same as
 * `percentage`; some tables scale their bars against the largest row instead.
 */
function formatBarRows(
  rows: Array<{
    label: string;
    count: number;
    percentage: number;
    barRatio: number;
  }>
): string[] {
  const maxLabelLen = Math.max(...rows.map((row) => row.label.length));

  return rows.map((row) => {
    const barLen = Math.round(row.barRatio * BAR_WIDTH);
    const bar = '█'.repeat(barLen).padEnd(BAR_WIDTH);
    const label = row.label.padEnd(maxLabelLen);
    const countStr = String(row.count).padStart(6);
    const pctStr = row.percentage.toFixed(1).padStart(5);
    return `  ${label}  ${bar}  ${countStr}  ${pctStr}%`;
  });
}

/**
 * Render a category breakdown as a `──── title ────` section, with each
 * category followed by its non-empty subcategories, indented.
 */
function formatCategoryBreakdown(
  title: string,
  breakdown: CategoryBreakdown,
  emptyMessage: string
): string[] {
  const lines = [`──── ${title} ────`, ''];

  if (breakdown.categories.length === 0) {
    lines.push(`  ${emptyMessage}`);
    return lines;
  }

  const rows = breakdown.categories.flatMap((category) => [
    {
      label: category.name,
      count: Math.round(category.samples),
      percentage: category.percentage,
      barRatio: Math.abs(category.samples) / breakdown.totalSamples,
    },
    ...category.subcategories.map((subcategory) => ({
      label: `  ${subcategory.name}`,
      count: Math.round(subcategory.samples),
      percentage: subcategory.percentage,
      barRatio: Math.abs(subcategory.samples) / breakdown.totalSamples,
    })),
  ]);

  lines.push(...formatBarRows(rows));
  return lines;
}

/**
 * Format a call tree weight in the unit the current data source measures in.
 */
function formatWeight(value: number, weightType: WeightType): string {
  switch (weightType) {
    case 'bytes':
      return value < 0 ? `-${formatBytes(-value)}` : formatBytes(value);
    case 'tracing-ms':
      return formatDuration(value);
    case 'samples':
      return String(Math.round(value));
    default:
      throw assertExhaustiveCheck(weightType, 'Unhandled WeightType.');
  }
}

/**
 * As formatWeight, but with a trailing unit word where the number alone would be
 * ambiguous. formatBytes and formatDuration already embed their units.
 */
function formatWeightWithUnit(value: number, weightType: WeightType): string {
  const formatted = formatWeight(value, weightType);
  return weightType === 'samples' ? `${formatted} samples` : formatted;
}

/**
 * The noun for a weight in headings like "Top Functions (by self bytes)".
 */
function weightHeadingNoun(weightType: WeightType): string {
  return weightType === 'bytes' ? 'bytes' : 'time';
}

/**
 * `GeckoMain, WebExtensions` — thread name then process, the process dropped
 * when it merely repeats the thread name.
 */
function formatThreadAndProcess(thread: {
  name: string;
  processName?: string;
}): string {
  if (!thread.processName || thread.processName === thread.name) {
    return thread.name;
  }
  return `${thread.name}, ${thread.processName}`;
}

/** `t-0,t-1 (GeckoMain, Parent Process; Renderer)` */
function formatThreadList(
  handle: string,
  threads: Array<{ name: string; processName?: string }>
): string {
  return `${handle} (${threads.map(formatThreadAndProcess).join('; ')})`;
}

/**
 * Format a SessionContext as a compact header line.
 * Shows current thread selection, zoom range, full profile duration, and search.
 */
export function formatContextHeader(
  context: SessionContext,
  activeFilters?: FilterEntry[],
  ephemeralFilters?: SampleFilterSpec[]
): string {
  // Thread info. The header leads with the thread this result is about, and
  // only names the sticky selection separately when the two have diverged, so
  // that a `--thread` query does not read as having changed the selection.
  let threadInfo = 'No thread selected';
  let selectedInfo = '';
  if (context.resultThreadHandle && context.resultThreads.length > 0) {
    threadInfo = formatThreadList(
      context.resultThreadHandle,
      context.resultThreads
    );
    selectedInfo = ` | Selected: ${context.selectedThreadHandle ?? 'none'}`;
  } else if (
    context.selectedThreadHandle &&
    context.selectedThreads.length > 0
  ) {
    threadInfo = formatThreadList(
      context.selectedThreadHandle,
      context.selectedThreads
    );
  }

  // View range info
  const rootDuration = context.rootRange.end - context.rootRange.start;

  let viewInfo = 'Full profile';
  if (context.currentViewRange) {
    const range = context.currentViewRange;
    const rangeDuration = range.end - range.start;
    viewInfo = `${range.startName}→${range.endName} (${formatDuration(rangeDuration)})`;
  }

  const fullInfo = formatDuration(rootDuration);

  const totalFilterCount =
    (activeFilters?.length ?? 0) + (ephemeralFilters?.length ?? 0);
  const filterInfo =
    totalFilterCount > 0 ? ` | Filters: ${totalFilterCount}` : '';
  const searchInfo = context.callTreeSearch
    ? ` | Call tree search: "${context.callTreeSearch}"`
    : '';
  return `[Thread: ${threadInfo}${selectedInfo} | View: ${viewInfo} | Full: ${fullInfo}${filterInfo}${searchInfo}]`;
}

/**
 * Format a StatusResult as plain text.
 */
export function formatStatusResult(result: StatusResult): string {
  let threadInfo = 'No thread selected';
  if (result.selectedThreadHandle && result.selectedThreads.length > 0) {
    threadInfo = formatThreadList(
      result.selectedThreadHandle,
      result.selectedThreads
    );
  }

  let rangesInfo = 'Full profile';
  if (result.viewRanges.length > 0) {
    const rangeStrs = result.viewRanges.map((range) => {
      return `${range.startName} to ${range.endName}`;
    });
    rangesInfo = rangeStrs.join(' > ');
  }

  const filterLines: string[] = [];
  if (result.callTreeSearch) {
    filterLines.push(
      `  Call tree search (all threads): "${result.callTreeSearch}"`
    );
  }
  for (const stack of result.filterStacks) {
    if (stack.filters.length === 0) {
      continue;
    }
    filterLines.push(`  Filters for ${stack.threadHandle}:`);
    for (const f of stack.filters) {
      filterLines.push(`    ${f.index}. ${f.description}`);
    }
  }
  const filterSection =
    filterLines.length > 0
      ? '\n' + filterLines.join('\n')
      : '\n  Filters: none';

  let markerLine = '';
  if (result.selectedMarker) {
    const marker = result.selectedMarker;
    const formatTimestamp = createTimestampFormatter({
      currentViewRange: result.viewRanges[result.viewRanges.length - 1] ?? null,
      rootRange: result.rootRange,
    });
    const durationStr =
      marker.duration !== undefined
        ? formatDuration(marker.duration)
        : 'instant';
    markerLine = `\n  Selected marker: ${marker.markerHandle} ${marker.name} t=${formatTimestamp(marker.start)} (${durationStr})`;
  }

  return `\
Session Status:
  Selected thread: ${threadInfo}${markerLine}
  View range: ${rangesInfo}
  Data source: ${result.callTreeSummaryStrategy}${filterSection}`;
}

/**
 * Format a PermalinkResult as plain text: just the URL, so it can be piped.
 */
export function formatPermalinkResult(result: PermalinkResult): string {
  return result.shortUrl ?? result.url;
}

/**
 * Format a FilterStackResult as plain text.
 */
export function formatFilterStackResult(result: FilterStackResult): string {
  const lines: string[] = [];
  if (result.message) {
    lines.push(result.message);
  }
  if (result.callTreeSearch) {
    lines.push(`Call tree search (all threads): "${result.callTreeSearch}"`);
  }
  if (result.filters.length === 0) {
    if (!result.callTreeSearch) {
      lines.push(`No active filters for ${result.threadHandle}`);
    }
  } else {
    lines.push(`Filters for ${result.threadHandle} (applied in order):`);
    for (const f of result.filters) {
      lines.push(`  ${f.index}. ${f.description}`);
    }
  }
  return lines.join('\n');
}

/**
 * Format a FunctionExpandResult as plain text.
 */
export function formatFunctionExpandResult(
  result: WithContext<FunctionExpandResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  return `${contextHeader}

Function ${result.functionHandle}:
${result.fullName}`;
}

/**
 * Format a FunctionInfoResult as plain text.
 */
export function formatFunctionInfoResult(
  result: WithContext<FunctionInfoResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  let output = `${contextHeader}

Function ${result.functionHandle}:
  Full name: ${result.fullName}
  Short name: ${result.name}
  Is JS: ${result.isJS}
  Relevant for JS: ${result.relevantForJS}`;

  if (result.resource) {
    output += `\n  Resource: ${result.resource.name}`;
  }

  if (result.library) {
    output += `\n  Library: ${result.library.name}`;
    output += `\n  Library path: ${result.library.path}`;
    if (result.library.debugName) {
      output += `\n  Debug name: ${result.library.debugName}`;
    }
    if (result.library.debugPath) {
      output += `\n  Debug path: ${result.library.debugPath}`;
    }
    if (result.library.breakpadId) {
      output += `\n  Breakpad ID: ${result.library.breakpadId}`;
    }
  }

  const { running, self, threadHandle, friendlyThreadName } =
    result.categoryBreakdown;

  if (running.samples === 0) {
    output += `\n\n  No samples for this function on ${threadHandle} (${friendlyThreadName}) in the current view.`;
  } else {
    for (const [kind, breakdown] of [
      ['running', running],
      ['self', self],
    ] as const) {
      const count = Math.round(breakdown.samples);
      const share = breakdown.percentageOfThread.toFixed(1);
      output +=
        '\n\n' +
        formatCategoryBreakdown(
          `Categories: ${kind} (${count} samples, ${share}% of thread)`,
          breakdown,
          `No ${kind} samples for this function in the current view.`
        ).join('\n');
    }
  }

  return output;
}

/**
 * Format a ViewRangeResult as plain text.
 */
export function formatViewRangeResult(result: ViewRangeResult): string {
  // Start with the basic message
  let output = result.message;

  // For 'push' action, add enhanced information if available
  if (result.action === 'push' && result.duration !== undefined) {
    output += ` (duration: ${formatDuration(result.duration)})`;

    // If this is a marker zoom, show marker details
    if (result.markerInfo) {
      output += `\n  Zoomed to: Marker ${result.markerInfo.markerHandle} - ${result.markerInfo.markerName}`;
      output += `\n  Thread: ${result.markerInfo.threadHandle} (${result.markerInfo.threadName})`;
    }

    // Show zoom depth if available
    if (result.zoomDepth !== undefined) {
      output += `\n  Zoom depth: ${result.zoomDepth}${result.zoomDepth > 1 ? ' (use "profiler-cli zoom pop" to go back)' : ''}`;
    }
  }

  if (result.warning) {
    output += `\nWarning: ${result.warning}`;
  }

  return output;
}

/**
 * Format a ThreadInfoResult as plain text.
 */
export function formatThreadInfoResult(
  result: WithContext<ThreadInfoResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  const endedAtStr = result.endedAtName || 'still alive at end of recording';

  let output = `${contextHeader}

Name: ${result.friendlyName}
TID: ${result.tid}
Created at: ${result.createdAtName}
Ended at: ${endedAtStr}

This thread contains ${result.sampleCount} samples and ${result.markerCount} markers.
Data sources: ${result.availableStrategies.join(', ') || 'none'}

CPU activity over time:`;

  if (result.cpuActivity && result.cpuActivity.length > 0) {
    for (const activity of result.cpuActivity) {
      const indent = '  '.repeat(activity.depthLevel);
      const duration = activity.endTime - activity.startTime;
      const percentage =
        duration > 0 ? Math.round((activity.cpuMs / duration) * 100) : 0;
      output += `\n${indent}- ${percentage}% for ${activity.cpuMs.toFixed(1)}ms: [${activity.startTimeName} → ${activity.endTimeName}] (${activity.startTimeStr} - ${activity.endTimeStr})`;
    }
  } else {
    output += '\nNo significant activity.';
  }

  if (result.networkActivity) {
    output +=
      '\n\n' + formatThreadNetworkActivity(result.networkActivity).join('\n');
  }

  return output;
}

/**
 * Format a MarkerStackResult as plain text.
 */
export function formatMarkerStackResult(
  result: WithContext<MarkerStackResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  const formatTimestamp = createTimestampFormatter(result.context);
  let output = `${contextHeader}

Stack trace for marker ${result.markerHandle}: ${result.markerName}\n`;
  output += `Thread: ${result.threadHandle} (${result.friendlyThreadName})`;

  if (!result.stack || result.stack.frames.length === 0) {
    return output + '\n\n(This marker has no stack trace)';
  }

  if (result.stack.capturedAt !== undefined) {
    output += `\nCaptured at: ${formatTimestamp(result.stack.capturedAt)}\n`;
  }

  for (let i = 0; i < result.stack.frames.length; i++) {
    const frame = result.stack.frames[i];
    output += `\n  [${i + 1}] ${frame.nameWithLibrary}`;
  }

  if (result.stack.truncated) {
    output += '\n  ... (truncated)';
  }

  return output;
}

/**
 * One marker of a causal result on one line: handle, name, thread and time.
 */
function formatCausalMarkerRef(
  marker: CausalMarkerRef,
  formatTimestamp: (time: number) => string
): string {
  return `${marker.markerHandle} "${marker.name}" on ${marker.threadHandle} (${marker.friendlyThreadName}) at ${formatCausalTimeRange(marker, formatTimestamp)}`;
}

function formatCausalTimeRange(
  marker: CausalMarkerRef,
  formatTimestamp: (time: number) => string
): string {
  return marker.end !== null
    ? `${formatTimestamp(marker.start)} - ${formatTimestamp(marker.end)}`
    : formatTimestamp(marker.start);
}

function formatCausalLinkEnd(
  end: CausalLinkEnd,
  formatTimestamp: (time: number) => string
): string {
  return `${formatCausalMarkerRef(end.marker, formatTimestamp)} [${end.fieldKey}]`;
}

/**
 * Format a MarkerCauseResult as plain text.
 */
export function formatMarkerCauseResult(
  result: WithContext<MarkerCauseResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  const formatTimestamp = createTimestampFormatter(result.context);
  const lines: string[] = [];
  lines.push(
    `Causal links for marker ${result.markerHandle}: ${result.markerName}`
  );
  lines.push(`Thread: ${result.threadHandle} (${result.friendlyThreadName})`);
  lines.push(
    result.end !== null
      ? `Time: ${formatTimestamp(result.start)} - ${formatTimestamp(result.end)} (${formatDuration(result.end - result.start)})`
      : `Time: ${formatTimestamp(result.start)} (instant)`
  );

  if (!result.hasCausalSchema) {
    lines.push(
      '',
      'Warning: this profile has no marker schema with a causal field, so it was recorded without causal markers.'
    );
  } else if (result.occurrences.length === 0) {
    lines.push('', 'This marker has no causal fields.');
  }

  for (const occurrence of result.occurrences) {
    lines.push(
      '',
      `${occurrenceTitle(occurrence.role)} (field ${occurrence.fieldKey}, id ${occurrence.id})`
    );
    if (occurrence.role === 'trigger') {
      const effects = occurrence.effects ?? [];
      if (effects.length === 0) {
        lines.push(
          '  Caused no effect (no later effect consumed this trigger).'
        );
      }
      for (const effect of effects) {
        lines.push(
          `  ${effect.isPrimary ? 'Primary cause of' : 'Alternate cause of'}: ${formatCausalLinkEnd(effect, formatTimestamp)}`
        );
      }
      if (occurrence.effectCount !== undefined) {
        lines.push(
          `  ... ${occurrence.effectCount - effects.length} more effects not shown`
        );
      }
    } else if (occurrence.causes?.kind === 'known') {
      lines.push(
        `  Caused by: ${formatCausalLinkEnd(occurrence.causes.primary, formatTimestamp)}`
      );
      for (const alternate of occurrence.causes.alternates) {
        lines.push(
          `  Also caused by (alternate): ${formatCausalLinkEnd(alternate, formatTimestamp)}`
        );
      }
    } else {
      lines.push(
        '  Cause unknown: no open trigger with this id (a dropped marker, or the source is not instrumented).'
      );
    }
  }

  if (result.enclosing) {
    lines.push(
      '',
      `Emitted from within: ${formatCausalLinkEnd(result.enclosing, formatTimestamp)}`
    );
  }
  lines.push(
    '',
    `Use 'profiler-cli marker critical-path ${result.markerHandle}' to follow the chain back.`
  );
  return `${contextHeader}\n\n${lines.join('\n')}`;
}

function occurrenceTitle(role: 'trigger' | 'effect' | 'shared-effect'): string {
  switch (role) {
    case 'trigger':
      return 'Trigger';
    case 'effect':
      return 'Effect';
    case 'shared-effect':
      return 'Shared effect (does not consume its triggers)';
    default:
      throw assertExhaustiveCheck(role);
  }
}

const CRITICAL_PATH_STOP_DESCRIPTIONS = {
  root: 'the chain starts here: no causal effect marker covers this point, so nothing is known to have caused it (the enclosing markers, if any, hint at what to instrument to extend the path)',
  'unknown-cause':
    'the effect at the start of the chain has no open trigger (a dropped marker, or the source is not instrumented)',
  'recording-start':
    'reached the start of the recorded data: the effect at the start of the chain has no trigger, and it began just after the oldest data kept for its process, so its trigger was most likely recorded earlier and overwritten when the profiler buffer filled up (record with a larger buffer to go further back)',
  'max-depth': 'reached --max-depth; raise it to follow the chain further',
  'profile-start': 'reached the start of the profile',
  'non-decreasing-time':
    'the next hop did not go back in time (a trigger and effect with the same timestamp)',
  'revisited-marker':
    'the chain came back to a marker it had already visited (a self-link or cycle)',
  'start-marker': 'reached the start marker',
  'start-not-reached':
    'went back to the time of the start marker without reaching it: no chain of causal markers connects the start marker to this path (the path is cut at that time)',
} as const;

function percentOf(value: number, total: number): string {
  return total > 0 ? `${Math.round((value / total) * 100)}%` : '0%';
}

function formatCriticalPathSegment(
  segment: CriticalPathSegment,
  index: number,
  formatTimestamp: (time: number) => string
): string[] {
  const label = segment.kind.padEnd(13);
  const range =
    segment.end > segment.start
      ? `${formatTimestamp(segment.start)} - ${formatTimestamp(segment.end)} (${formatDuration(segment.duration)}) zoom push ${segment.startName},${segment.endName}`
      : `at ${formatTimestamp(segment.start)} (${segment.startName})`;
  const where =
    segment.kind === 'wait'
      ? `${segment.sourceThreadHandle} (${segment.sourceThreadName}) -> ${segment.threadHandle} (${segment.friendlyThreadName})`
      : `${segment.threadHandle} (${segment.friendlyThreadName})`;
  const lines = [`  [${index + 1}] ${label} ${where}  ${range}`];
  switch (segment.kind) {
    case 'running':
      lines.push(
        `        in ${segment.entryMarker!.markerHandle} "${segment.entryMarker!.name}"` +
          (segment.blocking
            ? ' (delayed the next effect: the thread was busy with it)'
            : '') +
          (segment.unrelated
            ? ' (not caused by the start marker, so not followed)'
            : '') +
          (segment.nestedUnknownCause
            ? ' (no known trigger; nested in the previous segment, treated as a synchronous call)'
            : '')
      );
      if (segment.skippedTrigger !== undefined) {
        const { trigger, slackMs, diverges, detourMs, rejoins } =
          segment.skippedTrigger;
        lines.push(
          `        its trigger ${trigger.markerHandle} "${trigger.name}" on ${trigger.threadHandle} is not followed: it was ready ${formatDuration(slackMs)} before the thread was free` +
            (diverges
              ? `; the work that led to it is not on the path (following it would replace the ${formatDuration(detourMs ?? 0)} of the path before this${rejoins ? '' : ', and its chain does not get back to the path'})`
              : '')
        );
      }
      break;
    case 'wait': {
      lines.push(
        `        trigger ${segment.triggerMarker!.markerHandle} "${segment.triggerMarker!.name}" on ${segment.triggerMarker!.threadHandle}` +
          ` -> effect ${segment.effectMarker!.markerHandle} "${segment.effectMarker!.name}" on ${segment.effectMarker!.threadHandle}`
      );
      let detail = `        ${formatDuration(segment.busyMs ?? 0)} busy (queued behind other work), ${formatDuration(segment.idleMs ?? 0)} idle`;
      if (segment.alternateCauseCount) {
        detail += `; ${segment.alternateCauseCount} alternate cause${segment.alternateCauseCount === 1 ? '' : 's'} not followed (see marker cause)`;
      }
      lines.push(detail);
      break;
    }
    case 'unknown-cause':
      lines.push(
        `        effect ${segment.entryMarker!.markerHandle} "${segment.entryMarker!.name}" has no known trigger` +
          (segment.msAfterRecordingStart !== undefined
            ? ` (${formatDuration(Math.max(0, segment.msAfterRecordingStart))} after the start of the data recorded for its process)`
            : '')
      );
      break;
    case 'root': {
      const enclosing = segment.enclosingMarkers ?? [];
      lines.push(
        enclosing.length === 0
          ? '        no enclosing marker'
          : `        chain starts inside: ${enclosing
              .map(
                (m) =>
                  `${m.markerHandle} "${m.name}" (${formatCausalTimeRange(m, formatTimestamp)})`
              )
              .join(', ')}`
      );
      break;
    }
    default:
      throw assertExhaustiveCheck(segment.kind);
  }
  return lines;
}

/**
 * Format a MarkerCriticalPathResult as plain text.
 */
export function formatMarkerCriticalPathResult(
  result: WithContext<MarkerCriticalPathResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  const formatTimestamp = createTimestampFormatter(result.context);
  const lines: string[] = [];
  lines.push(
    `Critical path to marker ${result.markerHandle}: ${result.markerName}`
  );
  lines.push(
    `Thread: ${result.threadHandle} (${result.friendlyThreadName}), walk started at ${formatTimestamp(result.walkStart)}, max depth ${result.maxDepth}`
  );
  if (result.from !== undefined) {
    lines.push(
      `From marker ${result.from.markerHandle}: ${result.from.name} on ${result.from.threadHandle} (${result.from.friendlyThreadName}) at ${formatTimestamp(result.from.start)}`
    );
  }
  lines.push(
    result.follow === 'causal'
      ? 'Following causal triggers only (--causal): time an effect spent waiting for its thread is the busy part of its wait.'
      : 'Each step follows the causal trigger. The work that ran on the thread between a trigger and its effect, delaying it, is listed as running segments marked "delayed the next effect".'
  );

  if (result.minSlackMs > 0) {
    lines.push(
      `With --min-slack: where an effect was ready for no more than ${formatDuration(result.minSlackMs)} before its thread was free, the path follows its trigger and not the work that kept the thread busy.`
    );
  }

  for (const warning of result.warnings) {
    lines.push('', `Warning: ${warning}`);
  }

  const { running, waitBusy, waitIdle } = result.totalsByKind;
  const total = result.totalMs;
  lines.push(
    '',
    `Path length ${formatDuration(total)}: ` +
      `running ${formatDuration(running)} (${percentOf(running, total)}), ` +
      `waiting ${formatDuration(waitBusy + waitIdle)} (${percentOf(waitBusy + waitIdle, total)}; ${formatDuration(waitBusy)} busy, ${formatDuration(waitIdle)} idle)`
  );

  if (result.topRunning.length > 0) {
    lines.push('', 'Running time by what ran (whole path, largest first):');
    for (const { label, running, count } of result.topRunning) {
      lines.push(
        `  ${formatDuration(running)} (${percentOf(running, total)})  ${label}  x${count}`
      );
    }
  }

  const { count, divergingCount, detours } = result.skippedTriggers;
  if (count > 0) {
    lines.push(
      '',
      `At ${count} step${count === 1 ? '' : 's'} an effect was ready before its thread was free, so the path follows the work that kept the thread busy and not the effect's trigger.` +
        (divergingCount > 0
          ? ` At ${divergingCount} of them the work that led to the trigger is not on the path. Had the thread been free sooner by the slack, the path would follow the trigger, and the part of the path before the effect would be replaced back to where the trigger's own chain of causes rejoins it` +
            (divergingCount > detours.length
              ? ` (the ${detours.length} that replace the most):`
              : ' (largest first):')
          : ' The work that led to each of those triggers is on the path anyway.')
    );
    for (const detour of detours) {
      const { effect, trigger } = detour;
      lines.push(
        `  [${detour.segmentNumber}] ${formatTimestamp(effect.start)}  slack ${formatDuration(detour.slackMs)}, replaces ${formatDuration(detour.detourMs ?? 0)}${detour.rejoins ? '' : ' (its chain does not get back to the path)'}: ${effect.markerHandle} "${detour.effectLabel}" on ${effect.threadHandle} (${effect.friendlyThreadName}), trigger ${trigger.markerHandle} "${trigger.name}" on ${trigger.threadHandle} (${trigger.friendlyThreadName})`
      );
    }
  }

  lines.push(
    '',
    result.omittedSegments > 0
      ? `Segments, oldest first (the last ${result.segments.length} of ${result.segmentCount}; --max-segments 0 lists all):`
      : 'Segments, oldest first:'
  );
  result.segments.forEach((segment, index) => {
    lines.push(
      ...formatCriticalPathSegment(
        segment,
        result.omittedSegments + index,
        formatTimestamp
      )
    );
  });

  lines.push('', 'By thread:');
  for (const thread of result.totalsByThread) {
    lines.push(
      `  ${thread.threadHandle} (${thread.friendlyThreadName}): ${formatDuration(thread.total)} ` +
        `(running ${formatDuration(thread.running)}, wait busy ${formatDuration(thread.waitBusy)}, ` +
        `wait idle ${formatDuration(thread.waitIdle)})`
    );
  }

  lines.push(
    '',
    `Stopped: ${CRITICAL_PATH_STOP_DESCRIPTIONS[result.stopReason]}.`
  );
  return `${contextHeader}\n\n${lines.join('\n')}`;
}

/**
 * Format a MarkerInfoResult as plain text.
 */
export function formatMarkerInfoResult(
  result: WithContext<MarkerInfoResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  const formatTimestamp = createTimestampFormatter(result.context);
  return `${contextHeader}\n\n${formatMarkerInfoBody(result, formatTimestamp)}`;
}

/**
 * Format several marker info records as plain text, one per requested handle
 * under a single context header. Handles that did not resolve are reported in
 * place.
 */
export function formatMarkerInfoMultiResult(
  result: WithContext<MarkerInfoMultiResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  const formatTimestamp = createTimestampFormatter(result.context);
  const total = result.markers.length + result.errors.length;
  const records: string[] = [];

  // Walk the requested handles, so failed lookups keep their place in the order.
  const byHandle = new Map(result.markers.map((m) => [m.markerHandle, m]));
  const errorsByHandle = new Map(
    result.errors.map((e) => [e.markerHandle, e.error])
  );
  let position = 0;
  for (const markerHandle of result.requested) {
    position++;
    const prefix = `[${position}/${total}] `;
    const marker = byHandle.get(markerHandle);
    if (marker) {
      records.push(
        prefix + formatMarkerInfoBody(marker, formatTimestamp).trimEnd()
      );
      continue;
    }
    const error = errorsByHandle.get(markerHandle);
    if (error !== undefined) {
      records.push(`${prefix}Marker ${markerHandle}: error: ${error}`);
    }
  }

  let output = `${contextHeader}\n\n${records.join('\n\n----------\n\n')}`;
  if (result.errors.length > 0) {
    const verb = result.errors.length === 1 ? 'was' : 'were';
    output += `\n\n${result.errors.length} of ${total} requested markers ${verb} not found.`;
  }
  const spread = result.rangeSpansThreadsWarning;
  if (spread) {
    const rangeList = spread.ranges.join(', ');
    const threadList = spread.threadHandles.join(', ');
    output +=
      `\n\nWarning: the range ${rangeList} covers markers in more than one thread ` +
      `(${threadList}). Handle ranges are numeric, so a range that runs past the end of ` +
      `the listing you were reading picks up unrelated markers. Re-run the listing and ` +
      `check the handles.`;
  }
  return output;
}

/**
 * Format one marker info record, below the context header.
 */
function formatMarkerInfoBody(
  result: MarkerInfoResult,
  formatTimestamp: (time: number) => string
): string {
  let output = `Marker ${result.markerHandle}: ${result.name}`;
  if (result.tooltipLabel) {
    output += ` - ${result.tooltipLabel}`;
  }
  output += '\n\n';

  // Basic info
  output += `Type: ${result.markerType ?? 'None'}\n`;
  output += `Category: ${result.category.name}\n`;

  const startStr = formatTimestamp(result.start);
  if (result.end !== null) {
    const endStr = formatTimestamp(result.end);
    const durationStr = formatDuration(result.duration!);
    output += `Time: ${startStr} - ${endStr} (${durationStr})\n`;
  } else {
    output += `Time: ${startStr} (instant)\n`;
  }

  output += `Thread: ${result.threadHandle} (${result.friendlyThreadName})\n`;

  // Marker data fields
  if (result.fields && result.fields.length > 0) {
    output += '\nFields:\n';
    for (const field of result.fields) {
      output += `  ${field.label}: ${field.formattedValue}\n`;
    }
  }

  // Schema description
  if (result.schema?.description) {
    output += '\nDescription:\n';
    output += `  ${result.schema.description}\n`;
  }

  // Stack trace (truncated to 20 frames)
  if (result.stack && result.stack.frames.length > 0) {
    output += '\nStack trace:\n';
    if (result.stack.capturedAt !== undefined) {
      output += `  Captured at: ${formatTimestamp(result.stack.capturedAt)}\n`;
    }

    for (let i = 0; i < result.stack.frames.length; i++) {
      const frame = result.stack.frames[i];
      output += `  [${i + 1}] ${frame.nameWithLibrary}\n`;
    }

    if (result.stack.truncated) {
      output += `\nUse 'profiler-cli marker stack ${result.markerHandle}' for the full stack trace.\n`;
    }
  }

  return output;
}

/**
 * Format a ThreadListResult as an aligned plain-text table.
 *
 * Unlike `profile info`, which nests threads under their process and only shows
 * the busiest ones, this is one row per thread so a whole profile's thread
 * inventory can be grepped. The selected thread is flagged with `*`.
 */
export function formatThreadListResult(
  result: WithContext<ThreadListResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  const threadCount = result.totalThreadCount;
  const processCount = result.processCount;
  const summary =
    `${threadCount} thread${threadCount === 1 ? '' : 's'} across ` +
    `${processCount} process${processCount === 1 ? '' : 'es'}`;

  if (result.threads.length === 0) {
    const reason =
      result.searchQuery !== undefined
        ? `No threads match '${result.searchQuery}' (${summary}).`
        : 'No threads in this profile.';
    return `${contextHeader}\n\n${reason}`;
  }

  const rows = result.threads.map((thread) => ({
    marker: thread.selected ? '*' : ' ',
    handle: thread.threadHandle,
    name: thread.name,
    process: thread.etld1
      ? `${thread.processName} (${thread.etld1})`
      : thread.processName,
    pid: thread.pid,
    cpu: `${thread.cpuMs.toFixed(3)}ms`,
    markers: thread.markerCount.toLocaleString('en-US'),
  }));

  const width = (
    header: string,
    pick: (row: (typeof rows)[number]) => string
  ): number => Math.max(header.length, ...rows.map((row) => pick(row).length));

  const wHandle = width('HANDLE', (r) => r.handle);
  const wName = width('NAME', (r) => r.name);
  const wProcess = width('PROCESS', (r) => r.process);
  const wPid = width('PID', (r) => r.pid);
  const wCpu = width('CPU', (r) => r.cpu);
  const wMarkers = width('MARKERS', (r) => r.markers);

  const lines = [
    `  ${'HANDLE'.padEnd(wHandle)}  ${'NAME'.padEnd(wName)}  ${'PROCESS'.padEnd(wProcess)}  ${'PID'.padStart(wPid)}  ${'CPU'.padStart(wCpu)}  ${'MARKERS'.padStart(wMarkers)}`,
  ];
  for (const row of rows) {
    lines.push(
      `${row.marker} ${row.handle.padEnd(wHandle)}  ${row.name.padEnd(wName)}  ${row.process.padEnd(wProcess)}  ${row.pid.padStart(wPid)}  ${row.cpu.padStart(wCpu)}  ${row.markers.padStart(wMarkers)}`
    );
  }

  const shown =
    result.threads.length === result.totalThreadCount
      ? `Threads (${summary})`
      : `Threads (${result.threads.length} of ${summary})`;
  const heading = `${shown}, sorted by ${result.sort}${
    result.searchQuery !== undefined ? `, matching '${result.searchQuery}'` : ''
  }:`;

  let output = `${contextHeader}\n\n${heading}\n${lines.join('\n')}\n`;
  if (result.hiddenByLimit > 0) {
    output +=
      `  + ${result.hiddenByLimit} more ` +
      `thread${result.hiddenByLimit === 1 ? '' : 's'} ` +
      `(use --limit 0 to see all)\n`;
  }
  output += '\n* = currently selected thread\n';
  return output;
}

/**
 * Format a ProfileInfoResult as plain text.
 */
export function formatProfileInfoResult(
  result: WithContext<ProfileInfoResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  let output = `${contextHeader}

Name: ${result.name}\n`;
  output += `Platform: ${result.platform}\n\n`;
  output += `This profile contains ${result.threadCount} threads across ${result.processCount} processes.\n`;

  if (result.processes.length === 0) {
    output += '\n(CPU time information not available)';
    return output;
  }

  let processesHeading: string;
  if (result.searchQuery !== undefined) {
    processesHeading = `Processes and threads matching '${result.searchQuery}':`;
  } else if (result.showAll) {
    processesHeading = 'All processes and threads by CPU usage:';
  } else {
    processesHeading = 'Top processes and threads by CPU usage:';
  }
  output += `\n${processesHeading}\n`;

  for (const process of result.processes) {
    // Format process timing information
    let timingInfo = '';
    if (process.startTime !== undefined && process.startTimeName) {
      if (process.endTime !== null && process.endTimeName !== null) {
        timingInfo = ` [${process.startTimeName} → ${process.endTimeName}]`;
      } else {
        timingInfo = ` [${process.startTimeName} → end]`;
      }
    }

    output += `  p-${process.processIndex}: ${process.name} [pid ${process.pid}]${timingInfo} - ${process.cpuMs.toFixed(3)}ms\n`;

    for (const thread of process.threads) {
      output += `    ${thread.threadHandle}: ${thread.name} [tid ${thread.tid}] - ${thread.cpuMs.toFixed(3)}ms\n`;
    }

    if (process.remainingThreads) {
      output += `    + ${process.remainingThreads.count} more threads with combined CPU time ${process.remainingThreads.combinedCpuMs.toFixed(3)}ms and max CPU time ${process.remainingThreads.maxCpuMs.toFixed(3)}ms (use --all to see all)\n`;
    }

    for (const counter of process.counters ?? []) {
      output += `    ${counter.counterHandle}: ${counter.label}${formatCounterStats(counter)}\n`;
    }
  }

  if (result.remainingProcesses) {
    output += `  + ${result.remainingProcesses.count} more processes with combined CPU time ${result.remainingProcesses.combinedCpuMs.toFixed(3)}ms and max CPU time ${result.remainingProcesses.maxCpuMs.toFixed(3)}ms (use --all to see all)\n`;
  }

  output += '\nCPU activity over time:\n';

  if (result.cpuActivity && result.cpuActivity.length > 0) {
    for (const activity of result.cpuActivity) {
      const indent = '  '.repeat(activity.depthLevel);
      const duration = activity.endTime - activity.startTime;
      const percentage =
        duration > 0 ? Math.round((activity.cpuMs / duration) * 100) : 0;
      output += `${indent}- ${percentage}% for ${activity.cpuMs.toFixed(1)}ms: [${activity.startTimeName} → ${activity.endTimeName}] (${activity.startTimeStr} - ${activity.endTimeStr})\n`;
    }
  } else {
    output += 'No significant activity.\n';
  }

  if (result.networkActivity) {
    output +=
      '\n' +
      formatProfileNetworkActivity(result.networkActivity).join('\n') +
      '\n';
  }

  return output;
}

function formatCpuCores(result: ProfileMetaResult): string | null {
  const { physicalCPUs, logicalCPUs } = result;
  if (physicalCPUs !== undefined && logicalCPUs !== undefined) {
    return `${physicalCPUs} physical, ${logicalCPUs} logical cores`;
  }
  if (physicalCPUs !== undefined) {
    return `${physicalCPUs} physical cores`;
  }
  if (logicalCPUs !== undefined) {
    return `${logicalCPUs} logical cores`;
  }
  return null;
}

/**
 * Format the sampling interval. Size profiles measure the "interval" in bytes,
 * everything else in time.
 */
function formatInterval(result: ProfileMetaResult): string {
  if (result.sampleUnits?.time === 'bytes') {
    return formatBytes(result.interval);
  }
  return formatDuration(result.interval, 4, 1);
}

/**
 * Format a ProfileMetaResult as plain text, grouped into the same sections the
 * web UI's "Profile Info" panel uses. Absent fields (and empty sections) are
 * skipped.
 */
export function formatProfileMetaResult(
  result: WithContext<ProfileMetaResult>
): string {
  const blocks: string[] = [];
  const pushSection = (heading: string, rows: string[]) => {
    if (rows.length) {
      blocks.push(`${heading}:\n` + rows.map((row) => `  ${row}`).join('\n'));
    }
  };

  // ===== Recording =====
  const recording: string[] = [];
  if (result.startTimeFormatted) {
    recording.push(`Started: ${result.startTimeFormatted}`);
  }
  if (result.durationMs !== undefined) {
    recording.push(`Duration: ${formatDuration(result.durationMs)}`);
  }
  if (result.endTimeFormatted) {
    recording.push(`Main process ended: ${result.endTimeFormatted}`);
  }
  recording.push(`Sampling interval: ${formatInterval(result)}`);
  if (result.bufferCapacityBytes !== undefined) {
    recording.push(
      `Buffer capacity: ${formatBytes(result.bufferCapacityBytes, 0)}`
    );
  }
  if (result.bufferDuration !== undefined) {
    recording.push(`Buffer duration: ${result.bufferDuration}s`);
  }
  if (result.symbolicated !== undefined) {
    recording.push(`Symbolicated: ${result.symbolicated ? 'yes' : 'no'}`);
  }
  if (result.features && result.features.length) {
    recording.push(`Features: ${result.features.join(', ')}`);
  }
  if (result.threadsFilter && result.threadsFilter.length) {
    recording.push(`Threads filter: ${result.threadsFilter.join(', ')}`);
  }
  pushSection('Recording', recording);

  // ===== Application =====
  const application: string[] = [];
  if (result.productAndVersion) {
    let name = result.productAndVersion;
    if (result.appBuildID) {
      name += ` (build ${result.appBuildID})`;
    }
    application.push(`Name: ${name}`);
  } else if (result.appBuildID) {
    application.push(`Build ID: ${result.appBuildID}`);
  }
  if (result.uptimeMs !== undefined) {
    application.push(`Uptime: ${formatDuration(result.uptimeMs)}`);
  }
  if (result.updateChannel) {
    application.push(`Update channel: ${result.updateChannel}`);
  }
  if (result.debug !== undefined) {
    application.push(`Build type: ${result.debug ? 'debug' : 'opt'}`);
  }
  if (result.sourceURL) {
    application.push(`Source URL: ${result.sourceURL}`);
  }
  if (result.arguments) {
    application.push(`Arguments: ${result.arguments}`);
  }
  if (result.extensions && result.extensions.length) {
    const names = result.extensions.map((ext) => ext.name).join(', ');
    application.push(`Extensions (${result.extensions.length}): ${names}`);
  }
  pushSection('Application', application);

  // ===== Platform =====
  const platform: string[] = [];
  if (result.device) {
    platform.push(`Device: ${result.device}`);
  }
  if (result.platform) {
    let os = result.platform;
    if (result.abi) {
      os += ` (${result.abi})`;
    }
    platform.push(`OS: ${os}`);
  } else if (result.abi) {
    platform.push(`ABI: ${result.abi}`);
  }
  const cpuCores = formatCpuCores(result);
  if (result.cpuName) {
    let cpu = result.cpuName;
    if (cpuCores) {
      cpu += ` (${cpuCores})`;
    }
    platform.push(`CPU: ${cpu}`);
  } else if (cpuCores) {
    platform.push(`CPU cores: ${cpuCores}`);
  }
  if (result.mainMemoryBytes !== undefined) {
    platform.push(`Memory: ${formatBytes(result.mainMemoryBytes)}`);
  }
  pushSection('Platform', platform);

  // ===== Import =====
  const importInfo: string[] = [];
  if (result.importedFrom) {
    importInfo.push(`Imported from: ${result.importedFrom}`);
  }
  if (result.fileName) {
    importInfo.push(`File name: ${result.fileName}`);
  }
  if (result.fileSize !== undefined) {
    importInfo.push(`File size: ${formatBytes(result.fileSize)}`);
  }
  pushSection('Import', importInfo);

  // ===== Extra =====
  if (result.extra) {
    for (const section of result.extra) {
      const rows = section.entries.map(
        (entry) => `${entry.label}: ${entry.formatted}`
      );
      pushSection(section.label, rows);
    }
  }

  const contextHeader = formatContextHeader(result.context);
  return `${contextHeader}\n\n${blocks.join('\n\n')}`;
}

function formatCounterStatInline(
  stat: CounterSummary['stats'][number]
): string {
  const value = stat.carbon
    ? `${stat.formattedValue} (${stat.carbon})`
    : stat.formattedValue;
  return `${stat.label}: ${value}`;
}

/** The ` - stat; stat [N samples]` trailer shared by counter list and profile info. */
function formatCounterStats(counter: CounterSummary): string {
  const stats =
    counter.stats.length > 0
      ? ` - ${counter.stats.map(formatCounterStatInline).join('; ')}`
      : '';
  return `${stats} [${counter.rangeSampleCount} samples]`;
}

/** `p-N Process Name` identifying the owning process. */
function formatCounterProcessName(counter: CounterSummary): string {
  return `p-${counter.processIndex} ${counter.processName}`;
}

/** The ` [p-N Process Name, pid X]` segment identifying the owning process. */
function formatCounterProcess(counter: CounterSummary): string {
  return ` [${formatCounterProcessName(counter)}, pid ${counter.pid}]`;
}

function formatCounterSummaryLine(counter: CounterSummary): string {
  return `  ${counter.counterHandle}: ${counter.label} (${counter.category})${formatCounterProcess(counter)}${formatCounterStats(counter)}`;
}

/**
 * Format a CounterListResult as plain text.
 */
export function formatCounterListResult(
  result: WithContext<CounterListResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  if (result.counters.length === 0) {
    return `${contextHeader}\n\nNo counters in this profile.`;
  }
  const blocks = result.counters.map((counter) => {
    const block = [formatCounterSummaryLine(counter)];
    if (counter.graph.length > 0) {
      block.push(`      ${counterSparkline(counter)}`);
    }
    return block.join('\n');
  });
  // Trailing blank line so the last counter's sparkline is separated from the
  // prompt, matching the blank lines between counters.
  return `${contextHeader}\n\nCounters (${result.counters.length}):\n${blocks.join('\n\n')}\n`;
}

const SPARKLINE_CHARS = '▁▂▃▄▅▆▇█';

/**
 * Render a compact sparkline of the values using block characters, scaled
 * between `min` (floor) and `max` (top). Values are clamped to that range; a
 * zero-width range renders at mid-height so it doesn't read as the floor.
 */
function renderSparkline(values: number[], min: number, max: number): string {
  if (values.length === 0) {
    return '';
  }
  const range = max - min;
  const lastIndex = SPARKLINE_CHARS.length - 1;
  if (range <= 0) {
    return SPARKLINE_CHARS[Math.floor(lastIndex / 2)].repeat(values.length);
  }
  return values
    .map((value) => {
      const clamped = Math.min(max, Math.max(min, value));
      const index = Math.round(((clamped - min) / range) * lastIndex);
      return SPARKLINE_CHARS[index];
    })
    .join('');
}

/**
 * Render a counter's sparkline, choosing the baseline per graph type so the
 * heights are meaningful: accumulated counters (e.g. Memory) are relative, so
 * they scale between their own min and max; rate counters are absolute and
 * anchored at zero, with percent counters (e.g. Process CPU) pinned to 0-100%.
 */
function counterSparkline(counter: CounterSummary): string {
  const { graph } = counter;
  if (graph.length === 0) {
    return '';
  }
  if (counter.graphType === 'line-accumulated') {
    return renderSparkline(graph, Math.min(...graph), Math.max(...graph));
  }
  if (counter.unit === 'percent') {
    return renderSparkline(graph, 0, 1);
  }
  return renderSparkline(graph, 0, Math.max(...graph));
}

/**
 * Format a CounterInfoResult as plain text.
 */
export function formatCounterInfoResult(
  result: WithContext<CounterInfoResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  const lines = [
    contextHeader,
    '',
    `Counter ${result.counterHandle}: ${result.label}`,
    `  Name: ${result.name}`,
    `  Category: ${result.category}`,
  ];
  if (result.description) {
    lines.push(`  Description: ${result.description}`);
  }
  lines.push(`  Unit: ${result.unit || '(none)'}`);
  lines.push(`  Graph type: ${result.graphType}`);
  lines.push(
    `  Process: ${formatCounterProcessName(result)} [pid ${result.pid}]`
  );
  lines.push(
    `  Main thread: ${result.mainThreadHandle} (${result.mainThreadName})`
  );
  lines.push(
    `  Samples: ${result.sampleCount} total, ${result.rangeSampleCount} in current range`
  );
  if (result.rangeStart !== null && result.rangeEnd !== null) {
    lines.push(
      `  Time span: ${formatDuration(result.rangeStart)} → ${formatDuration(result.rangeEnd)}`
    );
  }
  if (result.stats.length > 0) {
    lines.push('  Stats (current range):');
    for (const stat of result.stats) {
      const value = stat.carbon
        ? `${stat.formattedValue} (${stat.carbon})`
        : stat.formattedValue;
      lines.push(`    ${stat.label}: ${value}`);
    }
  }
  if (result.overTime.length > 0) {
    lines.push(`  ${result.label} over time:`);
    if (result.graph.length > 0) {
      lines.push(`    ${counterSparkline(result)}`);
      lines.push('');
    }
    // Build the columns first, then pad each to its widest cell so the values
    // line up in a column.
    const rows = result.overTime.map((bucket) => {
      const extras = [
        bucket.formattedDelta,
        bucket.formattedPercentage,
        bucket.carbon,
      ].filter((part) => part !== undefined);
      return {
        handles: `[${bucket.startTimeName} → ${bucket.endTimeName}]`,
        times: `(${bucket.startTimeStr} - ${bucket.endTimeStr})`,
        value: bucket.formattedValue,
        extras: extras.length > 0 ? `(${extras.join(', ')})` : '',
      };
    });
    const handlesWidth = Math.max(...rows.map((row) => row.handles.length));
    const timesWidth = Math.max(...rows.map((row) => row.times.length));
    const valueWidth = Math.max(...rows.map((row) => row.value.length));
    for (const row of rows) {
      lines.push(
        `    ${row.handles.padEnd(handlesWidth)}  ${row.times.padEnd(timesWidth)}  ${row.value.padEnd(valueWidth)}  ${row.extras}`.trimEnd()
      );
    }
  }
  return lines.join('\n');
}

/**
 * Helper function to format a call tree node recursively.
 *
 * This formatter uses a "stack fragment" approach for single-child chains:
 * - Root-level nodes always indent their children with tree symbols
 * - Single-child continuations are rendered without tree symbols (as stack fragments)
 * - Only nodes with multiple children use tree symbols to show branching
 */
function formatCallTreeNode(
  node: CallTreeNode,
  baseIndent: string,
  useTreeSymbol: boolean,
  isLastSibling: boolean,
  depth: number,
  lines: string[]
): void {
  const totalPct = node.totalPercentage.toFixed(1);
  const selfPct = node.selfPercentage.toFixed(1);
  const displayName = truncateFunctionName(
    node.nameWithLibrary,
    FUNC_NAME_WIDTH
  );

  // Build the line prefix
  let linePrefix: string;
  if (useTreeSymbol) {
    const symbol = isLastSibling ? '└─ ' : '├─ ';
    linePrefix = baseIndent + symbol;
  } else {
    linePrefix = baseIndent;
  }

  // Add function handle prefix if available
  const handlePrefix = node.functionHandle ? `${node.functionHandle}. ` : '';
  const inlineMark = inlineSuffix(node.inlineStatus);

  lines.push(
    `${linePrefix}${handlePrefix}${displayName}${inlineMark} [total: ${totalPct}%, self: ${selfPct}%]`
  );

  // Handle children and truncation
  const hasChildren = node.children && node.children.length > 0;
  const hasTruncatedChildren = node.childrenTruncated;

  if (hasChildren || hasTruncatedChildren) {
    // Calculate the base indent for children
    let childBaseIndent: string;
    if (useTreeSymbol) {
      // We used a tree symbol, so children need appropriate spine continuation
      const spine = isLastSibling ? '   ' : '│  ';
      childBaseIndent = baseIndent + spine;
    } else {
      // We didn't use a tree symbol (stack fragment), children keep the same base indent
      childBaseIndent = baseIndent;
    }

    if (hasChildren) {
      const hasMultipleChildren =
        node.children.length > 1 || !!hasTruncatedChildren;

      for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i];
        const isLast = i === node.children.length - 1 && !hasTruncatedChildren;

        // Children use tree symbols if:
        // - There are multiple children (branching), OR
        // - We're at root level (depth 0) - root children always get tree symbols
        const childUsesTreeSymbol = hasMultipleChildren || depth === 0;

        formatCallTreeNode(
          child,
          childBaseIndent,
          childUsesTreeSymbol,
          isLast,
          depth + 1,
          lines
        );
      }
    }

    // Show combined elision info if children were omitted or depth limit reached
    // Combine both types of elision into a single marker
    if (hasTruncatedChildren) {
      const truncPrefix = childBaseIndent + '└─ ';
      const truncInfo = node.childrenTruncated!;
      const combinedPct = truncInfo.combinedPercentage.toFixed(1);
      const maxPct = truncInfo.maxPercentage.toFixed(1);
      lines.push(
        `${truncPrefix}... (${truncInfo.count} more children: combined ${combinedPct}%, max ${maxPct}%)`
      );
    }
  }
}

/**
 * Helper function to format a call tree.
 */
function formatCallTree(
  tree: CallTreeNode,
  title: string,
  emptyMessage?: string
): string {
  const lines: string[] = [`${title} Call Tree:`];

  if (tree.hasInlinedFrames) {
    lines.push(INLINE_LEGEND);
    lines.push('');
  }

  // The root node is virtual, so format its children
  if (tree.children && tree.children.length > 0) {
    for (let i = 0; i < tree.children.length; i++) {
      const child = tree.children[i];
      const isLast = i === tree.children.length - 1;
      // Root-level nodes don't use tree symbols (they are the starting points)
      formatCallTreeNode(child, '', false, isLast, 0, lines);
    }
  } else if (emptyMessage) {
    lines.push(emptyMessage);
  }

  return lines.join('\n');
}

function formatSamplesPreamble(result: {
  context: SessionContext;
  activeFilters?: FilterEntry[];
  ephemeralFilters?: SampleFilterSpec[];
  activeOnly?: boolean;
  search?: string;
  friendlyThreadName: string;
  callTreeSummaryStrategy: CallTreeSummaryStrategy;
}): string {
  const contextHeader = formatContextHeader(
    result.context,
    result.activeFilters,
    result.ephemeralFilters
  );
  const strategy = result.callTreeSummaryStrategy;
  const isTiming = strategy === 'timing';
  const dataSourceNote = isTiming ? '' : `Data source: ${strategy}\n\n`;
  // Idle samples only exist in the timing table, so the note would be
  // meaningless under an allocation strategy.
  const activeOnlyNote =
    result.activeOnly && isTiming
      ? 'Note: active samples only (idle excluded) — use --include-idle to include idle samples.\n\n'
      : '';
  const filtersParts: string[] = [
    ...(result.activeFilters?.map((f) => `[${f.index}] ${f.description}`) ??
      []),
    ...(result.ephemeralFilters?.map((f) => `[~] ${describeSpec(f)}`) ?? []),
  ];
  const filtersNote =
    filtersParts.length > 0 ? `Filters: ${filtersParts.join(', ')}\n\n` : '';
  return `${contextHeader}\n\nThread: ${result.friendlyThreadName}\n\n${dataSourceNote}${activeOnlyNote}${filtersNote}`;
}

/**
 * Format a ThreadSamplesResult as plain text.
 */
export function formatThreadSamplesResult(
  result: WithContext<ThreadSamplesResult>
): string {
  let output = formatSamplesPreamble(result);

  if (result.search && result.topFunctionsByTotal.length === 0) {
    output +=
      `No samples matched call tree search "${result.search}".\n` +
      'Tip: --search keeps samples with a matching frame anywhere in the stack.\n' +
      '     Use comma to require multiple terms (all must appear), e.g. --search "foo,bar".\n' +
      '     "|" is treated as a literal character, not OR.\n';
    return output;
  }

  output +=
    formatCategoryBreakdown(
      `Categories (${Math.round(result.categoryBreakdown.totalSamples)} running samples)`,
      result.categoryBreakdown,
      'No samples in the current view.'
    ).join('\n') + '\n\n';

  const { weightType } = result;
  const weightNoun = weightHeadingNoun(weightType);

  output += `Top Functions (by total ${weightNoun}):\n`;
  output +=
    '  (For a call tree starting from these functions, use: profiler-cli thread samples-top-down)\n\n';
  for (const func of result.topFunctionsByTotal) {
    const totalCount = formatWeight(func.totalSamples, weightType);
    const totalPct = func.totalPercentage.toFixed(1);
    const displayName = truncateFunctionName(
      func.nameWithLibrary,
      FUNC_NAME_WIDTH
    );
    output += `  ${func.functionHandle}. ${displayName} - total: ${totalCount} (${totalPct}%)\n`;
  }

  output += '\n';

  output += `Top Functions (by self ${weightNoun}):\n`;
  output +=
    '  (For a call tree showing what calls these functions, use: profiler-cli thread samples-bottom-up)\n\n';
  for (const func of result.topFunctionsBySelf) {
    const selfCount = formatWeight(func.selfSamples, weightType);
    const selfPct = func.selfPercentage.toFixed(1);
    const displayName = truncateFunctionName(
      func.nameWithLibrary,
      FUNC_NAME_WIDTH
    );
    output += `  ${func.functionHandle}. ${displayName} - self: ${selfCount} (${selfPct}%)\n`;
  }

  output += '\n';

  // Heaviest stack
  const stack = result.heaviestStack;
  const heaviestSelf =
    weightType === 'samples'
      ? `${stack.selfSamples.toFixed(1)} samples`
      : formatWeight(stack.selfSamples, weightType);
  output += `Heaviest stack (${heaviestSelf}, ${stack.frameCount} frames):\n`;

  if (stack.hasInlinedFrames) {
    output += `  ${INLINE_LEGEND}\n\n`;
  }

  if (stack.frames.length === 0) {
    output += '  (empty)\n';
  } else if (stack.frameCount <= 200) {
    // Show all frames
    for (let i = 0; i < stack.frames.length; i++) {
      output += formatHeaviestStackFrame(stack.frames[i], i, weightType);
    }
  } else {
    // Show first 100
    for (let i = 0; i < 100; i++) {
      output += formatHeaviestStackFrame(stack.frames[i], i, weightType);
    }

    // Show placeholder for skipped frames
    const skippedCount = stack.frameCount - 200;
    output += `  ... (${skippedCount} frames skipped)\n`;

    // Show last 100
    for (let i = stack.frameCount - 100; i < stack.frameCount; i++) {
      output += formatHeaviestStackFrame(stack.frames[i], i, weightType);
    }
  }

  return output;
}

function formatHeaviestStackFrame(
  frame: ThreadSamplesResult['heaviestStack']['frames'][number],
  i: number,
  weightType: WeightType
): string {
  const displayName = truncateFunctionName(
    frame.nameWithLibrary,
    FUNC_NAME_WIDTH
  );
  const inlineMark = inlineSuffix(frame.inlineStatus);
  const totalCount = formatWeight(frame.totalSamples, weightType);
  const totalPct = frame.totalPercentage.toFixed(1);
  const selfCount = formatWeight(frame.selfSamples, weightType);
  const selfPct = frame.selfPercentage.toFixed(1);
  return `  ${i + 1}. ${displayName}${inlineMark} - total: ${totalCount} (${totalPct}%), self: ${selfCount} (${selfPct}%)\n`;
}

/**
 * Format a ThreadSamplesTopDownResult as plain text.
 */
export function formatThreadSamplesTopDownResult(
  result: WithContext<ThreadSamplesTopDownResult>
): string {
  let output = formatSamplesPreamble(result);

  // Top-down call tree
  const topDownEmpty = result.search
    ? `No samples matched call tree search "${result.search}".\n` +
      'Tip: use comma to require multiple terms (all must appear), e.g. --search "foo,bar".\n' +
      '     "|" is treated as a literal character, not OR.'
    : undefined;
  output += formatCallTree(result.regularCallTree, 'Top-Down', topDownEmpty);

  return output;
}

/**
 * Format a ThreadSamplesBottomUpResult as plain text.
 */
export function formatThreadSamplesBottomUpResult(
  result: WithContext<ThreadSamplesBottomUpResult>
): string {
  let output = formatSamplesPreamble(result);

  // Bottom-up call tree (inverted tree shows callers)
  if (result.invertedCallTree) {
    const bottomUpEmpty = result.search
      ? `No samples matched call tree search "${result.search}".\n` +
        'Tip: use comma to require multiple terms (all must appear), e.g. --search "foo,bar".\n' +
        '     "|" is treated as a literal character, not OR.'
      : undefined;
    output += formatCallTree(
      result.invertedCallTree,
      'Bottom-Up',
      bottomUpEmpty
    );
  } else {
    output += 'Bottom-Up Call Tree:\n  (unable to create bottom-up tree)';
  }

  return output;
}

/**
 * Format a ThreadMarkersResult as plain text.
 */
export function formatThreadMarkersResult(
  result: WithContext<ThreadMarkersResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  const lines: string[] = [contextHeader, ''];

  // Check if filters are active
  const hasFilters = result.filters !== undefined;
  const filterSuffix =
    hasFilters && result.filteredMarkerCount !== result.totalMarkerCount
      ? ` (filtered from ${result.totalMarkerCount})`
      : '';

  // When zoomed, show the in-view count against this thread's full-range total.
  const zoomSuffix =
    result.fullRangeMarkerCount !== undefined
      ? ` in view (of ${result.fullRangeMarkerCount} in the full range)`
      : '';

  lines.push(
    `Markers in thread ${result.threadHandle} (${result.friendlyThreadName}) — ${result.filteredMarkerCount} markers${filterSuffix}${zoomSuffix}`
  );
  lines.push('Legend: ✓ = has stack trace, ✗ = no stack trace\n');

  if (result.filteredMarkerCount === 0) {
    if (hasFilters) {
      lines.push('No markers match the specified filters.');
    } else {
      lines.push('No markers in this thread.');
    }
    return lines.join('\n');
  }

  // Flat list mode: one row per marker in chronological order
  if (result.flatMarkers) {
    const formatTimestamp = createTimestampFormatter(result.context);
    for (const m of result.flatMarkers) {
      const stackIndicator = m.hasStack ? '✓' : '✗';
      const startStr = `t=${formatTimestamp(m.start)}`;
      const durationStr =
        m.duration !== undefined ? formatDuration(m.duration) : 'instant';
      const labelSuffix = m.label !== m.name ? `  ${m.label}` : '';
      lines.push(
        `  ${m.handle.padEnd(8)}  ${m.name.padEnd(30)}  ${startStr.padEnd(14)}  ${durationStr.padEnd(10)}  ${stackIndicator}${labelSuffix}`
      );
    }
    // Truncating a chronological list silently would hide the tail of the
    // timeline, so always say how much was dropped and how to get it back.
    const omitted = result.filteredMarkerCount - result.flatMarkers.length;
    if (omitted > 0) {
      lines.push(
        `\n  ... (${omitted} more markers omitted: showing the first ${result.flatMarkers.length} of ${result.filteredMarkerCount})`,
        '  Use --limit 0 to list all of them, or --limit <N> for a larger window.'
      );
    }
    return lines.join('\n');
  }

  // Handle custom grouping if present
  if (result.customGroups && result.customGroups.length > 0) {
    formatMarkerGroupsForDisplay(lines, result.customGroups, 0);
  } else {
    // Default aggregation by marker name
    const W_STAT_NAME = 25;
    const W_STAT_COUNT = 5;
    lines.push('By Name (top 15):');
    const topTypes = result.byType.slice(0, 15);
    for (const stats of topTypes) {
      let line = `  ${stats.markerName.padEnd(W_STAT_NAME)} ${stats.count.toString().padStart(W_STAT_COUNT)} markers`;

      if (stats.durationStats) {
        const { min, avg, max } = stats.durationStats;
        line += `  (interval: min=${formatDuration(min)}, avg=${formatDuration(avg)}, max=${formatDuration(max)})`;
      } else {
        line += '  (instant)';
      }

      lines.push(line);

      // Show top markers with handles (for easy inspection)
      if (!stats.subGroups && stats.topMarkers.length > 0) {
        const handleList = stats.topMarkers
          .slice(0, 3)
          .map((m) => {
            const stackIndicator = m.hasStack ? '✓' : '✗';
            const handleWithIndicator = `${m.handle} ${stackIndicator}`;
            if (m.duration !== undefined) {
              return `${handleWithIndicator} (${formatDuration(m.duration)})`;
            }
            return handleWithIndicator;
          })
          .join(', ');
        lines.push(`    Examples: ${handleList}`);
      }

      // Show sub-groups if present (from auto-grouping)
      if (stats.subGroups && stats.subGroups.length > 0) {
        if (stats.subGroupKey) {
          lines.push(`    Grouped by ${stats.subGroupKey}:`);
        }
        formatMarkerGroupsForDisplay(lines, stats.subGroups, 2);
      }
    }

    if (result.byType.length > 15) {
      // This list is capped at 15 by the formatter, not by --limit, so point at
      // what does show the rest rather than leaving a dead end.
      lines.push(
        `  ... (${result.byType.length - 15} more marker names: showing the top 15 of ${result.byType.length})`,
        '  Use --json for every marker name, or --search <term> to narrow to one.'
      );
    }

    lines.push('');

    // Aggregate by category
    lines.push('By Category:');
    for (const stats of result.byCategory) {
      lines.push(
        `  ${stats.categoryName.padEnd(W_STAT_NAME)} ${stats.count.toString().padStart(W_STAT_COUNT)} markers (${stats.percentage.toFixed(1)}%)`
      );
    }

    lines.push('');

    // Frequency analysis for top markers
    lines.push('Frequency Analysis:');
    const topRateTypes = result.byType
      .filter((s) => s.rateStats && s.rateStats.markersPerSecond > 0)
      .slice(0, 5);

    for (const stats of topRateTypes) {
      if (!stats.rateStats) {
        continue;
      }
      const { markersPerSecond, minGap, avgGap, maxGap } = stats.rateStats;
      lines.push(
        `  ${stats.markerName}: ${markersPerSecond.toFixed(1)} markers/sec (interval: min=${formatDuration(minGap)}, avg=${formatDuration(avgGap)}, max=${formatDuration(maxGap)})`
      );
    }

    lines.push('');
  }

  lines.push(
    'Use --search <term>, --category <name>, --min-duration <ms>, --max-duration <ms>, --has-stack, --limit <N>, --group-by <keys>, --auto-group, or --top-n <N> to filter/group markers, or m-<N> handles to inspect individual markers or zoom into their time range (profiler-cli zoom push m-<N>).'
  );

  return lines.join('\n');
}

/**
 * Helper function to format marker groups hierarchically.
 */
function formatMarkerGroupsForDisplay(
  lines: string[],
  groups: MarkerGroupData[],
  baseIndent: number
): void {
  for (const group of groups) {
    const indent = '  '.repeat(baseIndent);
    let line = `${indent}${group.groupName}: ${group.count} markers`;

    if (group.durationStats) {
      const { avg, max } = group.durationStats;
      line += ` (avg=${formatDuration(avg)}, max=${formatDuration(max)})`;
    }

    lines.push(line);

    // Show top markers if no sub-groups
    if (!group.subGroups && group.topMarkers.length > 0) {
      const handleList = group.topMarkers
        .slice(0, 3)
        .map((m) => {
          const stackIndicator = m.hasStack ? '✓' : '✗';
          const handleWithIndicator = `${m.handle} ${stackIndicator}`;
          if (m.duration !== undefined) {
            return `${handleWithIndicator} (${formatDuration(m.duration)})`;
          }
          return handleWithIndicator;
        })
        .join(', ');
      lines.push(`${indent}  Examples: ${handleList}`);
    }

    // Recursively format sub-groups
    if (group.subGroups && group.subGroups.length > 0) {
      formatMarkerGroupsForDisplay(lines, group.subGroups, baseIndent + 1);
    }
  }
}

/**
 * Format a ThreadFunctionsResult as plain text.
 */
export function formatThreadFunctionsResult(
  result: WithContext<ThreadFunctionsResult>
): string {
  const contextHeader = formatContextHeader(
    result.context,
    result.activeFilters,
    result.ephemeralFilters
  );
  const lines: string[] = [contextHeader, ''];

  // Check if filters are active
  const hasFilters = result.filters !== undefined;
  const filterSuffix =
    hasFilters && result.filteredFunctionCount !== result.totalFunctionCount
      ? ` (filtered from ${result.totalFunctionCount})`
      : '';

  lines.push(
    `Functions in thread ${result.threadHandle} (${result.friendlyThreadName}) — ${result.filteredFunctionCount} functions${filterSuffix}\n`
  );

  const { weightType } = result;
  const isTiming = result.callTreeSummaryStrategy === 'timing';

  if (!isTiming) {
    lines.push(`Data source: ${result.callTreeSummaryStrategy}\n`);
  }

  if (result.activeOnly && isTiming) {
    lines.push(
      'Note: active samples only (idle excluded) — use --include-idle to include idle samples.\n'
    );
  }

  if (result.filteredFunctionCount === 0) {
    if (hasFilters) {
      lines.push('No functions match the specified filters.');
      if (result.filters?.searchString) {
        lines.push(
          'Tip: --search matches as a substring of the full function name (including library prefix).'
        );
      }
    } else {
      lines.push('No functions in this thread.');
    }
    return lines.join('\n');
  }

  // Show active filters if any
  const filterParts: string[] = [];
  if (hasFilters && result.filters) {
    if (result.filters.searchString) {
      filterParts.push(`search: "${result.filters.searchString}"`);
    }
    if (result.filters.minSelf !== undefined) {
      filterParts.push(`min-self: ${result.filters.minSelf}%`);
    }
    if (result.filters.limit !== undefined) {
      filterParts.push(`limit: ${result.filters.limit}`);
    }
  }
  if (result.activeFilters) {
    for (const f of result.activeFilters) {
      filterParts.push(`[${f.index}] ${f.description}`);
    }
  }
  if (result.ephemeralFilters) {
    for (const f of result.ephemeralFilters) {
      filterParts.push(`[~] ${describeSpec(f)}`);
    }
  }
  if (filterParts.length > 0) {
    lines.push(`Filters: ${filterParts.join(', ')}\n`);
  }

  lines.push(`Functions (by self ${weightHeadingNoun(weightType)}):`);
  for (const func of result.functions) {
    const selfCount = formatWeight(func.selfSamples, weightType);
    const totalCount = formatWeight(func.totalSamples, weightType);
    const displayName = truncateFunctionName(
      func.nameWithLibrary,
      FUNC_NAME_WIDTH
    );

    // Format percentages: show dual percentages when zoomed
    let selfPctStr: string;
    let totalPctStr: string;
    if (
      func.fullSelfPercentage !== undefined &&
      func.fullTotalPercentage !== undefined
    ) {
      // Zoomed: show both view and full percentages
      selfPctStr = `${func.selfPercentage.toFixed(1)}% of view, ${func.fullSelfPercentage.toFixed(1)}% of full`;
      totalPctStr = `${func.totalPercentage.toFixed(1)}% of view, ${func.fullTotalPercentage.toFixed(1)}% of full`;
    } else {
      // Not zoomed: show single percentage
      selfPctStr = `${func.selfPercentage.toFixed(1)}%`;
      totalPctStr = `${func.totalPercentage.toFixed(1)}%`;
    }

    lines.push(
      `  ${func.functionHandle}. ${displayName} - self: ${selfCount} (${selfPctStr}), total: ${totalCount} (${totalPctStr})`
    );
  }

  if (result.filteredFunctionCount > result.functions.length) {
    const omittedCount = result.filteredFunctionCount - result.functions.length;
    lines.push(
      `\n  ... (${omittedCount} more functions omitted: showing the first ${result.functions.length} of ${result.filteredFunctionCount})`,
      '  Use --limit 0 to list all of them, or --limit <N> for a larger window.'
    );
  }

  lines.push('');
  lines.push(
    'Use --search <term>, --min-self <percent>, or --limit <N> (0 = no limit) to filter functions, or f-<N> handles to inspect individual functions.'
  );

  return lines.join('\n');
}

const STARTED_BEFORE_SUFFIX = ' (started before recording)';
const IN_FLIGHT_SUFFIX = ' (in flight at end)';
const REDIRECT_SUFFIX = ' (redirect)';
const CANCELED_SUFFIX = ' (canceled)';

/**
 * Status-derived suffix for a summary request. STATUS_STOP is the normal
 * completed request (no suffix); in-flight is handled separately via
 * `incomplete`. Redirect / cancel legs are surfaced but flagged so they aren't
 * mistaken for slow completed requests.
 */
function networkStatusSuffix(request: NetworkSummaryRequest): string {
  switch (request.status) {
    case 'STATUS_REDIRECT':
      return REDIRECT_SUFFIX;
    case 'STATUS_CANCEL':
      return CANCELED_SUFFIX;
    default:
      return '';
  }
}

/**
 * Middle-truncate a URL keeping the host (which carries the signal) and the
 * tail of the path (bare filenames like "channel" are useless on their own).
 */
function truncateNetworkUrl(url: string, maxLen: number = 70): string {
  if (url.length <= maxLen) {
    return url;
  }
  let host = '';
  let rest = url;
  try {
    const parsed = new URL(url);
    host = parsed.host;
    rest = parsed.pathname + parsed.search;
  } catch {
    // Not a parseable URL; fall through to a raw middle-truncation.
  }
  if (host === '') {
    const keep = Math.max(0, maxLen - 3);
    const head = Math.ceil(keep / 2);
    const tail = Math.floor(keep / 2);
    return url.slice(0, head) + '...' + url.slice(url.length - tail);
  }
  const budget = maxLen - host.length;
  if (budget <= 4) {
    return host.length > maxLen ? host.slice(0, maxLen - 3) + '...' : host;
  }
  if (rest.length <= budget) {
    return host + rest;
  }
  const keep = budget - 3;
  const head = Math.ceil(keep / 2);
  const tail = Math.floor(keep / 2);
  return host + rest.slice(0, head) + '...' + rest.slice(rest.length - tail);
}

/**
 * Render a thread-scoped network-activity section (used by `thread info`).
 * Returns the lines; the caller joins and places them.
 */
function formatThreadNetworkActivity(summary: ThreadNetworkSummary): string[] {
  const lines: string[] = [];
  const incompletePart =
    summary.incompleteCount > 0
      ? `, ${summary.incompleteCount} still in flight at end of recording`
      : '';
  lines.push(
    `Network activity: ${summary.requestCount} completed requests${incompletePart}`
  );

  const pct = Math.round(summary.inFlightPercentage);
  const cacheParts: string[] = [];
  if (summary.cacheHit > 0) {
    cacheParts.push(`${summary.cacheHit} hit`);
  }
  if (summary.cacheMiss > 0) {
    cacheParts.push(`${summary.cacheMiss} miss`);
  }
  if (summary.cacheUnknown > 0) {
    cacheParts.push(`${summary.cacheUnknown} unknown`);
  }
  const cacheStr =
    cacheParts.length > 0 ? `; cache: ${cacheParts.join(' / ')}` : '';
  lines.push(
    `  In flight ${pct}% of the thread's range (${formatDuration(summary.inFlightMs)} of ${formatDuration(summary.rangeDurationMs)}), peak ${summary.peakConcurrency} concurrent${cacheStr}; ${summary.errorCount} failed`
  );

  if (summary.slowest.length > 0) {
    lines.push('  Slowest requests:');
    for (const request of summary.slowest) {
      const size =
        request.transferSizeKB !== undefined
          ? `${request.transferSizeKB.toFixed(1)}KB`
          : '';
      const suffix =
        (request.incomplete ? IN_FLIGHT_SUFFIX : '') +
        networkStatusSuffix(request) +
        (request.startedBeforeRecording ? STARTED_BEFORE_SUFFIX : '');
      const parts = [
        `    ${request.markerHandle}`,
        formatDuration(request.durationMs),
        truncateNetworkUrl(request.url, 60),
        size,
      ].filter((part) => part !== '');
      lines.push(parts.join('  ') + suffix);
    }
  }
  return lines;
}

/**
 * Render a profile-wide network-activity section (used by `profile info`).
 * Returns the lines; the caller joins and places them.
 */
function formatProfileNetworkActivity(
  summary: ProfileNetworkSummary
): string[] {
  const lines: string[] = [];
  const incompletePart =
    summary.incompleteCount > 0
      ? `, ${summary.incompleteCount} still in flight at end of recording`
      : '';
  lines.push(
    `Network activity: ${summary.requestCount} completed requests (deduped across processes)${incompletePart}`
  );

  const pct = Math.round(summary.inFlightPercentage);
  lines.push(
    `  In flight ${pct}% of the profile (${formatDuration(summary.inFlightMs)} of ${formatDuration(summary.rangeDurationMs)}), peak ${summary.peakConcurrency} concurrent; ${summary.errorCount} failed`
  );

  if (summary.slowest.length > 0) {
    lines.push('  Slowest requests:');
    for (const request of summary.slowest) {
      const size =
        request.transferSizeKB !== undefined
          ? `${request.transferSizeKB.toFixed(1)}KB`
          : '';
      const suffix =
        (request.incomplete ? IN_FLIGHT_SUFFIX : '') +
        networkStatusSuffix(request) +
        (request.startedBeforeRecording ? STARTED_BEFORE_SUFFIX : '');
      const parts = [
        `    ${request.markerHandle}`,
        formatDuration(request.durationMs),
        truncateNetworkUrl(request.url, 60),
        `[${request.threadHandle}]`,
        size,
      ].filter((part) => part !== '');
      lines.push(parts.join('  ') + suffix);
    }
  }

  if (summary.byThread.length > 0) {
    // requestCount covers started requests (completed and still in flight) but
    // excludes redirect and cancel legs, so this reads lower than
    // `thread network`'s total for the same thread.
    const parts = summary.byThread.map(
      (thread) =>
        `${thread.threadHandle} ${thread.threadName} (${thread.requestCount} started reqs, ${formatDuration(thread.inFlightMs)} in flight)`
    );
    lines.push(`  By thread: ${parts.join(', ')}`);
  }

  return lines;
}

function formatNetworkPhases(phases: NetworkPhaseTimings): string {
  const parts: string[] = [];
  if (phases.dns !== undefined) {
    parts.push(`DNS=${formatDuration(phases.dns)}`);
  }
  if (phases.tcp !== undefined) {
    parts.push(`TCP=${formatDuration(phases.tcp)}`);
  }
  if (phases.tls !== undefined) {
    parts.push(`TLS=${formatDuration(phases.tls)}`);
  }
  if (phases.ttfb !== undefined) {
    parts.push(`TTFB=${formatDuration(phases.ttfb)}`);
  }
  if (phases.download !== undefined) {
    parts.push(`DL=${formatDuration(phases.download)}`);
  }
  if (phases.mainThread !== undefined) {
    parts.push(`wait=${formatDuration(phases.mainThread)}`);
  }
  return parts.join('  ');
}

export function formatThreadNetworkResult(
  result: WithContext<ThreadNetworkResult>
): string {
  const lines: string[] = [formatContextHeader(result.context), ''];

  // Not totalRequestCount + incompleteCount: redirect/cancel legs are in neither.
  const totalCandidates = result.totalCandidateCount;
  const filterSuffix =
    result.filters !== undefined &&
    result.filteredRequestCount !== totalCandidates
      ? ` (filtered from ${totalCandidates})`
      : '';

  const truncated = result.requests.length < result.filteredRequestCount;
  const sortLabel =
    result.sort === 'duration' ? 'slowest first' : 'chronological';
  const countStr = truncated
    ? `${result.requests.length} of ${result.filteredRequestCount} requests (${sortLabel})`
    : `${result.filteredRequestCount} requests (${sortLabel})`;

  lines.push(
    `Network requests in thread ${result.threadHandle} (${result.friendlyThreadName}) — ${countStr}${filterSuffix}`
  );
  if (result.incompleteCount > 0) {
    lines.push(
      `${result.incompleteCount} request(s) did not complete during the recording (in flight at end).`
    );
  }
  lines.push('');

  // Summary
  const s = result.summary;
  lines.push('Summary:');
  // Lead with the wall-clock metric
  lines.push(
    `  In flight: ${formatDuration(s.inFlightMs)} of ${formatDuration(s.rangeDurationMs)} (${Math.round(s.inFlightPercentage)}%), peak ${s.peakConcurrency} concurrent`
  );
  lines.push(
    `  Cache: ${s.cacheHit} hit, ${s.cacheMiss} miss, ${s.cacheUnknown} unknown`
  );

  const pt = s.phaseTotals;
  const hasPhaseTotals =
    pt.dns !== undefined ||
    pt.tcp !== undefined ||
    pt.tls !== undefined ||
    pt.ttfb !== undefined ||
    pt.download !== undefined ||
    pt.mainThread !== undefined;

  if (hasPhaseTotals) {
    lines.push('  Phase totals (summed across concurrent requests):');
    if (pt.dns !== undefined) {
      lines.push(`    DNS:              ${formatDuration(pt.dns)}`);
    }
    if (pt.tcp !== undefined) {
      lines.push(`    TCP connect:      ${formatDuration(pt.tcp)}`);
    }
    if (pt.tls !== undefined) {
      lines.push(`    TLS:              ${formatDuration(pt.tls)}`);
    }
    if (pt.ttfb !== undefined) {
      lines.push(`    TTFB:             ${formatDuration(pt.ttfb)}`);
    }
    if (pt.download !== undefined) {
      lines.push(`    Download:         ${formatDuration(pt.download)}`);
    }
    if (pt.mainThread !== undefined) {
      lines.push(`    Main thread wait: ${formatDuration(pt.mainThread)}`);
    }
  }

  lines.push('');

  if (result.requests.length === 0) {
    lines.push('No network requests match the specified filters.');
    return lines.join('\n');
  }

  for (const req of result.requests) {
    const url = req.url.length > 100 ? req.url.slice(0, 97) + '...' : req.url;
    let status: string;
    if (req.incomplete) {
      status = 'in flight';
    } else if (req.status === 'STATUS_REDIRECT') {
      status = 'redirect';
    } else if (req.status === 'STATUS_CANCEL') {
      status = 'canceled';
    } else if (req.httpStatus !== undefined) {
      status = String(req.httpStatus);
    } else {
      status = '???';
    }
    if (req.startedBeforeRecording) {
      status += ' (started before recording)';
    }
    const version = req.httpVersion !== undefined ? `  ${req.httpVersion}` : '';
    const cache =
      req.cacheStatus !== undefined ? `  cache=${req.cacheStatus}` : '';
    const size =
      req.transferSizeKB !== undefined
        ? `  size=${req.transferSizeKB.toFixed(1)}KB`
        : '';

    lines.push(`  ${req.markerHandle}  ${url}`);
    lines.push(
      `    ${status}${version}${cache}${size}  duration=${formatDuration(req.duration)}`
    );

    const phaseStr = formatNetworkPhases(req.phases);
    if (phaseStr) {
      lines.push(`    Phases: ${phaseStr}`);
    }

    lines.push('');
  }

  if (truncated) {
    lines.push(
      `Use --limit 0 to show all requests, --limit <N> for a different window, or --sort start for chronological order.`
    );
  } else {
    lines.push(
      'Use --search <term>, --min-duration <ms>, --max-duration <ms>, --limit <N>, or --sort start|duration to filter and order.'
    );
  }

  return lines.join('\n');
}

export function formatFunctionAnnotateResult(
  result: WithContext<FunctionAnnotateResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  const out: string[] = [];
  const RULER = '─'.repeat(80);

  out.push(contextHeader, '');
  out.push(`Function ${result.functionHandle}: ${result.name}`);
  out.push(`Thread: ${result.friendlyThreadName} (${result.threadHandle})`, '');
  const { weightType } = result;
  const weightNoun = weightHeadingNoun(weightType);
  // Wider columns for byte sizes, which read as "123.4KB" rather than "1234".
  const W_SELF = weightType === 'bytes' ? 9 : 6;
  const W_TOTAL = weightType === 'bytes' ? 10 : 7;
  out.push(
    `Self ${weightNoun}: ${formatWeightWithUnit(result.totalSelfSamples, weightType)}, ` +
      `Total ${weightNoun}: ${formatWeightWithUnit(result.totalTotalSamples, weightType)}`
  );
  out.push(`Mode: ${result.mode}`);
  if (result.callTreeSummaryStrategy !== 'timing') {
    out.push(`Data source: ${result.callTreeSummaryStrategy}`);
  }

  for (const w of result.warnings) {
    out.push('', `Warning: ${w}`);
  }

  // Source annotation
  const src = result.srcAnnotation;
  if (src) {
    const fileSuffix =
      src.totalFileLines !== null ? ` (${src.totalFileLines} lines)` : '';
    out.push('', `Source file: ${src.filename}${fileSuffix}`);
    out.push(
      `  ${formatWeight(src.samplesWithLineInfo, weightType)} of ` +
        `${formatWeightWithUnit(src.samplesWithFunction, weightType)} have line number information`
    );
    out.push(`  Showing: ${src.contextMode}`, '');

    const W_LINE = 5;

    out.push(
      `${'Line'.padStart(W_LINE)}  ${'Self'.padStart(W_SELF)}  ${'Total'.padStart(W_TOTAL)}  Source`
    );
    out.push(RULER);

    const showGaps = src.contextMode !== 'full file';
    let prevLine: number | null = null;
    for (const line of src.lines) {
      if (showGaps && prevLine !== null && line.lineNumber > prevLine + 1) {
        out.push(' '.repeat(W_LINE + 2) + '...');
      }
      prevLine = line.lineNumber;

      const selfStr =
        line.selfSamples !== 0
          ? formatWeight(line.selfSamples, weightType).padStart(W_SELF)
          : ' '.repeat(W_SELF);
      const totalStr =
        line.totalSamples !== 0
          ? formatWeight(line.totalSamples, weightType).padStart(W_TOTAL)
          : ' '.repeat(W_TOTAL);
      const srcText = line.sourceText !== null ? `  ${line.sourceText}` : '';
      out.push(
        `${String(line.lineNumber).padStart(W_LINE)}  ${selfStr}  ${totalStr}${srcText}`
      );
    }
  }

  // Assembly annotations
  for (const asm of result.asmAnnotations) {
    out.push('', `Compilation ${asm.compilationIndex}:`);
    out.push(`  Name: ${asm.symbolName}`);
    out.push(`  Address: 0x${asm.symbolAddress.toString(16)}`);
    if (asm.functionSize !== null) {
      out.push(`  Function size: ${asm.functionSize} bytes`);
    }
    out.push(`  Native symbols: ${asm.nativeSymbolCount}`);

    if (asm.fetchError !== null) {
      out.push(`  (Assembly unavailable: ${asm.fetchError})`);
      continue;
    }

    out.push('');
    out.push(
      `  ${'Address'.padEnd(18)}${'Self'.padStart(W_SELF)}  ${'Total'.padStart(W_TOTAL)}  Instruction`
    );
    out.push('  ' + '─'.repeat(70));

    for (const instr of asm.instructions) {
      const addrStr = `0x${instr.address.toString(16)}`.padEnd(18);
      const selfStr =
        instr.selfSamples !== 0
          ? formatWeight(instr.selfSamples, weightType).padStart(W_SELF)
          : ' '.repeat(W_SELF);
      const totalStr =
        instr.totalSamples !== 0
          ? formatWeight(instr.totalSamples, weightType).padStart(W_TOTAL)
          : ' '.repeat(W_TOTAL);
      out.push(`  ${addrStr}${selfStr}  ${totalStr}  ${instr.decodedString}`);
    }
  }

  if (
    result.srcAnnotation &&
    result.srcAnnotation.contextMode !== 'full file'
  ) {
    out.push(
      '',
      `Tip: use --context file to show the full source file, or --context <N> for more context lines.`
    );
  }

  return out.join('\n');
}

export function formatProfileLogsResult(
  result: WithContext<ProfileLogsResult>
): string {
  const lines: string[] = [formatContextHeader(result.context), ''];

  const { filters } = result;
  const isFiltered =
    filters !== undefined &&
    (filters.thread !== undefined ||
      filters.module !== undefined ||
      filters.level !== undefined ||
      filters.search !== undefined ||
      filters.limit !== undefined);

  const shown = result.entries.length;
  const total = result.totalCount;

  if (total === 0) {
    lines.push(
      isFiltered
        ? 'No log entries match the specified filters.'
        : 'No Log markers found in this profile.'
    );
    return lines.join('\n');
  }

  if (isFiltered && shown < total) {
    lines.push(
      `Showing the first ${shown} of ${total} log entries — ${total - shown} omitted by --limit ${shown}.`,
      'Use --limit 0 to print all of them, or --limit <N> for a larger window.'
    );
  } else if (isFiltered) {
    lines.push(`${total} log entries (filtered)`);
  } else {
    lines.push(`${total} log entries`);
  }
  lines.push('');

  for (const entry of result.entries) {
    lines.push(entry);
  }

  return lines.join('\n');
}

/** How many threads the "Matches by thread" breakdown lists before truncating. */
const PROFILE_MARKERS_THREADS_SHOWN = 10;

/**
 * Format a ProfileMarkersResult as plain text: `thread markers --list` rows
 * prefixed with their thread, followed by a per-thread breakdown.
 */
export function formatProfileMarkersResult(
  result: WithContext<ProfileMarkersResult>
): string {
  const lines: string[] = [formatContextHeader(result.context), ''];

  const isFiltered = result.filters !== undefined;
  // `--limit` on its own truncates the rows but selects nothing, so the set
  // below is every marker in the profile rather than a set of matches.
  const { limit, ...selectingFilters } = result.filters ?? {};
  const isSelected = Object.values(selectingFilters).some(
    (v) => v !== undefined
  );
  const shown = result.markers.length;
  const total = result.totalCount;

  if (total === 0) {
    lines.push(
      isFiltered
        ? `No markers match the specified filters (searched ${result.searchedThreadCount} threads).`
        : 'No markers found in this profile.'
    );
    return lines.join('\n');
  }

  const threadSuffix = `across ${result.matchingThreadCount} of ${result.searchedThreadCount} threads`;
  if (shown < total) {
    lines.push(`Showing ${shown} of ${total} markers ${threadSuffix}`);
  } else {
    lines.push(`${total} markers ${threadSuffix}`);
  }
  lines.push('Legend: ✓ = has stack trace, ✗ = no stack trace\n');

  const formatTimestamp = createTimestampFormatter(result.context);
  for (const m of result.markers) {
    const stackIndicator = m.hasStack ? '✓' : '✗';
    const startStr = `t=${formatTimestamp(m.start)}`;
    const durationStr =
      m.duration !== undefined ? formatDuration(m.duration) : 'instant';
    const labelSuffix = m.label !== m.name ? `  ${m.label}` : '';
    lines.push(
      `  ${m.threadHandle.padEnd(6)}  ${m.handle.padEnd(8)}  ${m.name.padEnd(30)}  ${startStr.padEnd(14)}  ${durationStr.padEnd(10)}  ${stackIndicator}${labelSuffix}`
    );
  }

  // With a single matching thread the breakdown only repeats the thread
  // handle already on every row, so it is left out.
  if (result.byThread.length > 1) {
    // Nothing was "matched" unless something selected these markers, so an
    // unfiltered browse gets a plain heading. Say "exact counts" whenever rows
    // were capped: the counts are computed over every marker in the set, not
    // over the rows above.
    const heading = isSelected ? 'Matches by thread' : 'Markers by thread';
    lines.push(
      '',
      shown < total ? `${heading} (exact counts):` : `${heading}:`
    );
    for (const t of result.byThread.slice(0, PROFILE_MARKERS_THREADS_SHOWN)) {
      const who = `${t.threadName} (${t.processName}, pid ${t.pid})`;
      lines.push(
        `  ${t.threadHandle.padEnd(6)}  ${who.padEnd(50)}  ${t.count}`
      );
    }
    const omitted = result.byThread.length - PROFILE_MARKERS_THREADS_SHOWN;
    if (omitted > 0) {
      lines.push(
        `  ... and ${omitted} more ${omitted === 1 ? 'thread' : 'threads'}; --json lists them all`
      );
    }
  }

  lines.push('');
  if (result.maxRowsClamped !== undefined) {
    lines.push(
      `Rows were capped at ${result.maxRowsClamped}, the most this command can return; the counts above are exact. Narrow with --search/--thread.`
    );
  }
  lines.push(
    'Use --thread <handle> to restrict the sweep, or "marker info m-<N>" to inspect one marker.'
  );

  return lines.join('\n');
}

export function formatThreadPageLoadResult(
  result: WithContext<ThreadPageLoadResult>
): string {
  const lines: string[] = [formatContextHeader(result.context), ''];

  if (result.navigationTotal === 0) {
    lines.push(
      'No page load markers found in this thread.',
      'Try a different thread or check that the profile includes a web page load.'
    );
    return lines.join('\n');
  }

  const navLabel =
    result.navigationTotal > 1
      ? `  [Navigation ${result.navigationIndex} of ${result.navigationTotal}]`
      : '';

  lines.push(
    `Page Load Summary — ${result.friendlyThreadName} (${result.threadHandle})${navLabel}`
  );
  lines.push('');

  if (result.url) {
    lines.push(`  URL: ${result.url}`);
    lines.push('');
  }

  // ── Navigation Timing ──────────────────────────────────────────────────────

  lines.push('──── Navigation Timing ────');
  lines.push('');

  const milestones = result.milestones;

  if (milestones.length === 0) {
    lines.push('  No navigation timing data available.');
  } else {
    const TIMELINE_WIDTH = 60;
    // Axis max = largest non-TTFI milestone. TTFI is shown with ▶ if it
    // exceeds this, since it's post-load and can dwarf everything else.
    const nonTtfiMilestones = milestones.filter((m) => m.name !== 'TTFI');
    const axisMax =
      nonTtfiMilestones.length > 0
        ? Math.max(...nonTtfiMilestones.map((m) => m.timeMs))
        : milestones[milestones.length - 1].timeMs;

    // Label column: name (right-aligned) + space + handle (left-aligned)
    const maxLabelLen = Math.max(...milestones.map((m) => m.name.length));
    const labelWidth = Math.max(maxLabelLen, 3);
    const maxHandleLen = Math.max(
      ...milestones.map((m) => m.markerHandle.length)
    );
    // Total prefix width before the bar: labelWidth + 1 (space) + maxHandleLen + 2 (gap)
    const prefixWidth = labelWidth + 1 + maxHandleLen + 2;

    // Time header line
    const startLabel = '0ms';
    const endLabel = `${Math.round(axisMax)}ms`;
    const padding = TIMELINE_WIDTH - startLabel.length - endLabel.length;
    lines.push(
      `  ${' '.repeat(prefixWidth)}${startLabel}${' '.repeat(Math.max(0, padding))}${endLabel}`
    );

    // Axis line
    lines.push(`  ${' '.repeat(prefixWidth)}${'─'.repeat(TIMELINE_WIDTH)}`);

    // One row per milestone
    for (const m of milestones) {
      const label = m.name.padStart(labelWidth);
      const handle = m.markerHandle.padEnd(maxHandleLen);
      let bar: string;
      if (m.timeMs > axisMax) {
        bar = '─'.repeat(TIMELINE_WIDTH) + '▶';
      } else {
        const pos =
          axisMax > 0
            ? Math.round((m.timeMs / axisMax) * TIMELINE_WIDTH)
            : TIMELINE_WIDTH;
        // Clamp to TIMELINE_WIDTH - 1 so │ always fits within the axis width
        const drawPos = Math.min(pos, TIMELINE_WIDTH - 1);
        bar = '─'.repeat(Math.max(0, drawPos)) + '│';
      }
      lines.push(`  ${label} ${handle}  ${bar}  ${formatDuration(m.timeMs)}`);
    }
  }

  lines.push('');

  // ── Resources ─────────────────────────────────────────────────────────────

  lines.push(`──── Resources (${result.resourceCount} requests) ────`);
  lines.push('');

  if (result.resourceCount === 0) {
    lines.push('  No network requests recorded during page load.');
  } else {
    if (result.resourceAvgMs !== null) {
      lines.push(`  Avg duration:  ${formatDuration(result.resourceAvgMs)}`);
    }
    if (result.resourceMaxMs !== null) {
      lines.push(`  Max duration:  ${formatDuration(result.resourceMaxMs)}`);
    }
    lines.push('');

    if (result.resourcesByType.length > 0) {
      const W_RTYPE = 8;
      const W_RCOUNT = 4;
      const W_PCT = 5;
      lines.push('  By type:');
      for (const t of result.resourcesByType) {
        const countStr = String(t.count).padStart(W_RCOUNT);
        const pctStr = t.percentage.toFixed(1).padStart(W_PCT);
        lines.push(`    ${t.type.padEnd(W_RTYPE)}  ${countStr}  (${pctStr}%)`);
      }
      lines.push('');
    }

    if (result.topResources.length > 0) {
      const W_NUM = 3;
      const W_DUR = 7;
      const W_FILE = 50;
      lines.push('  Top 10 longest:');
      result.topResources.forEach((r, idx) => {
        const num = String(idx + 1).padStart(W_NUM);
        const dur = formatDuration(r.durationMs).padStart(W_DUR);
        const file = r.filename.padEnd(W_FILE);
        lines.push(
          `  ${num}.  ${dur}   ${file}  ${r.resourceType}  ${r.markerHandle}`
        );
      });
    }
  }

  lines.push('');

  // ── CPU Categories ─────────────────────────────────────────────────────────

  lines.push(`──── CPU Categories (${result.totalSamples} samples) ────`);
  lines.push('');

  if (result.categories.length === 0) {
    lines.push('  No sample data available during page load.');
  } else {
    const maxCount = result.categories[0].count;

    lines.push(
      ...formatBarRows(
        result.categories.map((cat) => ({
          label: cat.name,
          count: cat.count,
          percentage: cat.percentage,
          barRatio: maxCount > 0 ? cat.count / maxCount : 0,
        }))
      )
    );
  }

  lines.push('');

  // ── Jank ──────────────────────────────────────────────────────────────────

  lines.push(`──── Jank (${result.jankTotal} periods) ────`);
  lines.push('');

  if (result.jankTotal === 0) {
    lines.push('  No jank detected during page load.');
  } else {
    const shown = result.jankPeriods.length;
    result.jankPeriods.forEach((jank, idx) => {
      lines.push(
        `  Jank ${idx + 1} (${jank.markerHandle})   at ${formatDuration(jank.startMs)}   ${formatDuration(jank.durationMs)} duration   [${jank.startHandle} → ${jank.endHandle}]`
      );

      if (jank.topFunctions.length > 0) {
        lines.push('    Top functions:');
        for (const fn of jank.topFunctions) {
          const name = truncateFunctionName(fn.name, 60);
          lines.push(`      ${name.padEnd(60)}  ${fn.sampleCount} samples`);
        }
      }

      if (jank.categories.length > 0) {
        const catStr = jank.categories
          .map((c) => `${c.name}: ${c.count}`)
          .join('  ');
        lines.push(`    Categories: ${catStr}`);
      }

      lines.push('');
    });

    if (shown < result.jankTotal) {
      lines.push(
        `  Showing ${shown} of ${result.jankTotal} jank periods. Use --jank-limit <N> or --jank-limit 0 to show more.`
      );
    }
  }

  return lines.join('\n');
}

export function formatThreadSelectResult(
  result: WithContext<ThreadSelectResult>
): string {
  const count = result.threadNames.length;
  // Only the context carries process names, so fall back if it disagrees.
  const names =
    result.context.selectedThreads.length === count
      ? result.context.selectedThreads.map(formatThreadAndProcess).join('; ')
      : result.threadNames.join(', ');
  if (count === 1) {
    return `Selected thread: ${result.threadHandle} (${names})`;
  }
  return `Selected ${count} threads: ${result.threadHandle} (${names})`;
}

function describeSourceMapLocation(sourceMap: SourceMapLocation): string {
  switch (sourceMap.kind) {
    case 'url':
      return sourceMap.url;
    case 'inline': {
      const mediaType = sourceMap.mediaType ?? 'unknown media type';
      return `inline data: URL, ${mediaType}, ${formatBytes(sourceMap.byteLength)}`;
    }
    default:
      throw assertExhaustiveCheck(sourceMap);
  }
}

/** One `src-N  filename  (sourceMapURL: ...)` line, shared by sources and ambiguous. */
function formatSourceEntry(entry: SourceEntry): string {
  return `  ${entry.sourceHandle}  ${entry.filename}  (sourceMapURL: ${describeSourceMapLocation(entry.sourceMap)})`;
}

export function formatSourceMapSourcesResult(
  result: WithContext<SourceMapSourcesResult>
): string {
  const contextHeader = formatContextHeader(result.context);
  if (result.sources.length === 0) {
    return `${contextHeader}\n\nNo sources with a source map URL in this profile.`;
  }
  const lines = result.sources.map(formatSourceEntry);
  return `${contextHeader}\n\nSources with source maps (${result.sources.length}):\n${lines.join('\n')}`;
}

const APPLY_SOURCE_MAP_AMBIGUOUS_HEADERS: Record<
  Extract<ApplySourceMapResult, { type: 'sourcemap-ambiguous' }>['reason'],
  string
> = {
  'multiple-matches':
    'The source map matches more than one source. Re-run with --to <src-N> to pick one:',
  'no-matches':
    'The source map does not match any source in this profile. Re-run with --to <src-N> to apply it to one of these anyway:',
};

const APPLY_SOURCE_MAP_ERROR_MESSAGES: Record<
  Extract<ApplySourceMapResult, { type: 'sourcemap-error' }>['error'],
  string
> = {
  'invalid-source-map':
    'The file is not a valid source map (invalid JSON, or not a source map).',
  'no-eligible-sources':
    'No sources in this profile carry a source map URL, so nothing to apply to.',
  'symbolication-failed': 'Source map symbolication failed.',
};

export function formatApplySourceMapResult(
  result: WithContext<ApplySourceMapResult>
): string {
  switch (result.type) {
    case 'sourcemap-applied':
      return `Applied source map to ${result.filename} (${result.sourceHandle}). Re-run thread commands to see de-minified names.`;
    case 'sourcemap-unchanged':
      return `Source map applied to ${result.filename} (${result.sourceHandle}) but nothing changed (no stack positions mapped).`;
    case 'sourcemap-ambiguous': {
      const lines = result.candidates.map(formatSourceEntry);
      return [APPLY_SOURCE_MAP_AMBIGUOUS_HEADERS[result.reason], ...lines].join(
        '\n'
      );
    }
    case 'sourcemap-error':
      return `Error: ${APPLY_SOURCE_MAP_ERROR_MESSAGES[result.error]}`;
    default:
      throw assertExhaustiveCheck(result);
  }
}

/**
 * Format a StrategySelectResult as plain text.
 */
export function formatStrategySelectResult(
  result: WithContext<StrategySelectResult>
): string {
  return (
    `Data source: ${result.strategy}\n` +
    `Available in ${result.threadHandle}: ${result.availableStrategies.join(', ')}`
  );
}

/**
 * Format a ProfileSaveResult as plain text.
 */
export function formatProfileSaveResult(
  result: WithContext<ProfileSaveResult>
): string {
  const FORMAT_NAMES: Record<ProfileSaveResult['format'], string> = {
    json: 'JSON',
    'json-gz': 'gzipped JSON',
    jslb: 'JSON slabs',
    'jslb-gz': 'gzipped JSON slabs',
  };
  return `Saved profile to ${result.path} (${FORMAT_NAMES[result.format]}, ${formatBytes(result.bytes)}).`;
}
