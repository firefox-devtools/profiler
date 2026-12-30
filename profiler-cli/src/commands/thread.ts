/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `profiler-cli thread` command.
 */

import type { Command } from 'commander';
import { parseEphemeralFilters, parseLimitArg } from '../utils/parse';
import {
  addGlobalOptions,
  addImplementationOption,
  addSampleFilterOptions,
  addStrategyOption,
  parseIntArg,
  parseFloatArg,
  parseOptionalImplementationArg,
  parseOptionalStrategyArg,
  runCommand,
} from './shared';
import type {
  CallTreeScoringStrategy,
  MarkerFilterOptions,
  FunctionFilterOptions,
  ThreadListOptions,
  ThreadListSort,
} from '../protocol';

const VALID_THREAD_LIST_SORTS: ThreadListSort[] = [
  'cpu',
  'index',
  'markers',
  'name',
];

const VALID_SCORING_STRATEGIES: CallTreeScoringStrategy[] = [
  'exponential-0.95',
  'exponential-0.9',
  'exponential-0.8',
  'harmonic-0.1',
  'harmonic-0.5',
  'harmonic-1.0',
  'percentage-only',
];

function addSamplesOptions(cmd: Command): Command {
  return addImplementationOption(
    addStrategyOption(
      addSampleFilterOptions(
        addGlobalOptions(cmd)
          .option('--thread <handle>', 'Thread handle (e.g. t-0)')
          .option('--include-idle', 'Include idle samples in percentages')
          .option(
            '--search <term>',
            'Keep samples containing this substring in any frame. Comma-separates multiple terms, all must match (AND).'
          )
          .option('--limit <N>', 'Limit the number of results shown')
      )
    )
  );
}

function addCallTreeOptions(cmd: Command): Command {
  return addSamplesOptions(cmd)
    .option('--max-lines <N>', 'Maximum nodes in call tree (default: 100)')
    .option(
      '--scoring <name>',
      `Call tree scoring strategy: ${VALID_SCORING_STRATEGIES.join(', ')}`
    );
}

function parseCallTreeOptions(opts: {
  maxLines?: unknown;
  scoring?: string;
}):
  | { maxNodes?: number; scoringStrategy?: CallTreeScoringStrategy }
  | undefined {
  if (opts.maxLines === undefined && opts.scoring === undefined) {
    return undefined;
  }
  const result: {
    maxNodes?: number;
    scoringStrategy?: CallTreeScoringStrategy;
  } = {};
  if (opts.maxLines !== undefined) {
    result.maxNodes = parseIntArg('--max-lines', String(opts.maxLines), 1);
  }
  if (opts.scoring !== undefined) {
    if (!(VALID_SCORING_STRATEGIES as string[]).includes(opts.scoring)) {
      throw new Error(
        `--scoring must be one of: ${VALID_SCORING_STRATEGIES.join(', ')}`
      );
    }
    result.scoringStrategy = opts.scoring as CallTreeScoringStrategy;
  }
  return result;
}

/** Add the flags and action of `thread list` to its command. */
function addThreadListCommand(cmd: Command, sessionDir: string): Command {
  return addGlobalOptions(
    cmd
      .description(
        'List all threads as a flat table (handle, name, process, pid, CPU, markers)'
      )
      .option(
        '--sort <order>',
        `Sort by: ${VALID_THREAD_LIST_SORTS.join(', ')} (default: cpu)`
      )
      .option(
        '--search <term>',
        'Filter by thread name, process name, eTLD+1, pid or tid'
      )
      .option('--limit <N>', 'Show at most N threads (default: all, 0 = all)')
      .addHelpText(
        'after',
        `
Columns: thread handle, thread name, owning process (with its eTLD+1 when known),
pid, CPU time, and marker count. "*" marks the currently selected thread.

CPU time and marker count always cover the whole profile, never the current zoom,
so the table stays a stable inventory to navigate from. This means a row's marker
count can exceed what "thread markers --thread <handle>" reports, since that
command follows the committed range.

All threads are listed by default; pass --limit to shorten the table.

Examples:
  profiler-cli thread list                     All threads, busiest first
  profiler-cli thread list --sort markers      By marker count instead of CPU
  profiler-cli thread list --sort name         By process name, then thread name
  profiler-cli thread list --search Compositor Only matching threads
  profiler-cli thread list --limit 10          First 10 rows only

Use "profile info" instead when you want threads grouped under their process, with
process lifetimes, counters, and CPU activity over time.`
      )
  ).action(async (opts) => {
    const threadListOptions: ThreadListOptions = {};

    if (opts.sort !== undefined) {
      if (!(VALID_THREAD_LIST_SORTS as string[]).includes(opts.sort)) {
        throw new Error(
          `--sort must be one of: ${VALID_THREAD_LIST_SORTS.join(', ')}`
        );
      }
      threadListOptions.sort = opts.sort as ThreadListSort;
    }
    if (opts.search !== undefined) {
      threadListOptions.searchString = opts.search;
    }
    if (opts.limit !== undefined) {
      threadListOptions.limit = parseIntArg(
        '--limit',
        opts.limit,
        0,
        '--limit must be a non-negative integer (0 = show all)'
      );
    }

    await runCommand(
      sessionDir,
      { command: 'thread', subcommand: 'list', threadListOptions },
      opts
    );
  });
}

export function registerThreadCommand(
  program: Command,
  sessionDir: string,
  interactive: boolean
): void {
  const prefix = interactive ? '' : 'profiler-cli ';
  const thread = program.command('thread').description('Thread-level commands');

  // thread list
  addThreadListCommand(thread.command('list'), sessionDir);

  // thread info
  addGlobalOptions(
    thread
      .command('info')
      .description('Print detailed thread information')
      .option('--thread <handle>', 'Thread handle (e.g. t-0)')
  ).action(async (opts) => {
    await runCommand(
      sessionDir,
      { command: 'thread', subcommand: 'info', thread: opts.thread },
      opts
    );
  });

  // thread select
  addGlobalOptions(
    thread
      .command('select [handle]')
      .description('Select a thread (e.g. t-0, t-1)')
      .option('--thread <handle>', 'Thread handle')
  ).action(async (handleArg: string | undefined, opts) => {
    const threadHandle = handleArg ?? opts.thread;
    await runCommand(
      sessionDir,
      { command: 'thread', subcommand: 'select', thread: threadHandle },
      opts
    );
  });

  // thread samples
  addSamplesOptions(
    thread
      .command('samples')
      .description('Show hot functions list for a thread')
  ).action(async (opts) => {
    const sampleFilters = parseEphemeralFilters(opts);
    await runCommand(
      sessionDir,
      {
        command: 'thread',
        subcommand: 'samples',
        thread: opts.thread,
        includeIdle: opts.includeIdle || undefined,
        search: opts.search,
        strategy: parseOptionalStrategyArg(opts.strategy),
        implementation: parseOptionalImplementationArg(opts.implementation),
        sampleFilters: sampleFilters.length ? sampleFilters : undefined,
      },
      opts
    );
  });

  // thread samples-top-down
  addCallTreeOptions(
    thread
      .command('samples-top-down')
      .description('Show top-down call tree (where CPU time is spent)')
  ).action(async (opts) => {
    const sampleFilters = parseEphemeralFilters(opts);
    await runCommand(
      sessionDir,
      {
        command: 'thread',
        subcommand: 'samples-top-down',
        thread: opts.thread,
        includeIdle: opts.includeIdle || undefined,
        search: opts.search,
        strategy: parseOptionalStrategyArg(opts.strategy),
        implementation: parseOptionalImplementationArg(opts.implementation),
        callTreeOptions: parseCallTreeOptions(opts),
        sampleFilters: sampleFilters.length ? sampleFilters : undefined,
      },
      opts
    );
  });

  // thread samples-bottom-up
  addCallTreeOptions(
    thread
      .command('samples-bottom-up')
      .description('Show bottom-up call tree (what calls hot functions)')
  ).action(async (opts) => {
    const sampleFilters = parseEphemeralFilters(opts);
    await runCommand(
      sessionDir,
      {
        command: 'thread',
        subcommand: 'samples-bottom-up',
        thread: opts.thread,
        includeIdle: opts.includeIdle || undefined,
        search: opts.search,
        strategy: parseOptionalStrategyArg(opts.strategy),
        implementation: parseOptionalImplementationArg(opts.implementation),
        callTreeOptions: parseCallTreeOptions(opts),
        sampleFilters: sampleFilters.length ? sampleFilters : undefined,
      },
      opts
    );
  });

  // thread markers
  addGlobalOptions(
    thread
      .command('markers')
      .description('List markers with aggregated statistics')
      .option('--thread <handle>', 'Thread handle (e.g. t-0)')
      .option(
        '--search <term>',
        'Filter markers. A bare term matches the marker name, category, payload ' +
          'type and payload field values; "field:value" narrows to one field, ' +
          '"-field:value" excludes, comma separates terms (OR). See "search syntax" below'
      )
      .option(
        '--category <name>',
        'Filter by category name (case-insensitive substring match)'
      )
      .option(
        '--min-duration <ms>',
        'Filter by minimum duration in milliseconds'
      )
      .option(
        '--max-duration <ms>',
        'Filter by maximum duration in milliseconds'
      )
      .option('--has-stack', 'Show only markers with stack traces')
      .option('--limit <N>', 'Limit the number of results shown (0 = no limit)')
      .option(
        '--group-by <keys>',
        'Group by up to 3 comma-separated keys: type, name, category, or field:<payload-key> (e.g. "type,field:eventType")'
      )
      .option(
        '--auto-group',
        'Automatically determine grouping based on field variance'
      )
      .option(
        '--top-n <N>',
        'Number of top markers to include per group in JSON output (default: 5)'
      )
      .option('--list', 'Show a flat chronological list of individual markers')
      .addHelpText(
        'after',
        `
--search syntax (as on profiler.firefox.com's marker search box):

  bare term      matches the marker name, category, payload type AND every
                 payload field value -- so "--search FAIL" also hits messages
                 containing "Failed"
  field:value    narrows to one field
  -field:value   excludes; a bare "-term" is NOT a negation, the "-" is literal
  a,b            comma separates: positives OR'd, then exclusions applied

  "field" is the payload key from "marker info <handle> --json" fields[].key, not
  the label that "marker info" prints (Glean: "id:abi", not "metric:abi"). An
  unrecognized field is not an error -- the term is just matched literally.

  "name:" is not a name-only filter: "name" is also a payload key on Text and
  TextStack markers, so it matches their detail text too.

Examples:
  ${prefix}thread markers --search "eventType:keydown"
  ${prefix}thread markers --search "-name:CompositorScreenshot"
  ${prefix}thread markers --search "name:DOMEvent,-eventType:keydown"
  ${prefix}thread markers --list
  ${prefix}thread markers --list --json    # individual rows in flatMarkers`
      )
  ).action(async (opts) => {
    let markerFilters: MarkerFilterOptions | undefined;

    if (
      opts.search !== undefined ||
      opts.minDuration !== undefined ||
      opts.maxDuration !== undefined ||
      opts.category !== undefined ||
      opts.hasStack ||
      opts.limit !== undefined ||
      opts.groupBy !== undefined ||
      opts.autoGroup ||
      opts.topN !== undefined ||
      opts.list
    ) {
      markerFilters = {};
      if (opts.search !== undefined) {
        markerFilters.searchString = opts.search;
      }
      if (opts.category !== undefined) {
        markerFilters.category = opts.category;
      }
      if (opts.hasStack) {
        markerFilters.hasStack = true;
      }
      if (opts.autoGroup) {
        markerFilters.autoGroup = true;
      }
      if (opts.groupBy !== undefined) {
        markerFilters.groupBy = opts.groupBy;
      }
      if (opts.list) {
        markerFilters.list = true;
      }

      if (opts.minDuration !== undefined) {
        markerFilters.minDuration = parseFloatArg(
          '--min-duration',
          opts.minDuration,
          0,
          Infinity,
          '--min-duration must be a positive number (in milliseconds)'
        );
      }
      if (opts.maxDuration !== undefined) {
        markerFilters.maxDuration = parseFloatArg(
          '--max-duration',
          opts.maxDuration,
          0,
          Infinity,
          '--max-duration must be a positive number (in milliseconds)'
        );
      }
      markerFilters.limit = parseLimitArg('--limit', opts.limit);
      if (opts.topN !== undefined) {
        markerFilters.topN = parseIntArg('--top-n', opts.topN, 1);
      }
    }

    await runCommand(
      sessionDir,
      {
        command: 'thread',
        subcommand: 'markers',
        thread: opts.thread,
        markerFilters,
      },
      opts
    );
  });

  // thread network
  addGlobalOptions(
    thread
      .command('network')
      .description('Show network requests with timing phases')
      .option('--thread <handle>', 'Thread handle (e.g. t-0)')
      .option('--search <term>', 'Filter by URL substring')
      .option(
        '--min-duration <ms>',
        'Filter by minimum total request duration in milliseconds'
      )
      .option(
        '--max-duration <ms>',
        'Filter by maximum total request duration in milliseconds'
      )
      .option('--limit <N>', 'Max requests to show (default: 20, 0 = no limit)')
      .option(
        '--sort <order>',
        'Sort requests by "duration" (default, slowest first) or "start" (chronological)'
      )
  ).action(async (opts) => {
    const networkFilters: {
      searchString?: string;
      minDuration?: number;
      maxDuration?: number;
      limit?: number;
      sort?: 'start' | 'duration';
    } = {};

    if (opts.search !== undefined) {
      networkFilters.searchString = opts.search;
    }
    if (opts.sort !== undefined) {
      if (opts.sort !== 'start' && opts.sort !== 'duration') {
        throw new Error('--sort must be "start" or "duration"');
      }
      networkFilters.sort = opts.sort;
    }
    if (opts.minDuration !== undefined) {
      networkFilters.minDuration = parseFloatArg(
        '--min-duration',
        opts.minDuration,
        0,
        Infinity,
        '--min-duration must be a positive number (in milliseconds)'
      );
    }
    if (opts.maxDuration !== undefined) {
      networkFilters.maxDuration = parseFloatArg(
        '--max-duration',
        opts.maxDuration,
        0,
        Infinity,
        '--max-duration must be a positive number (in milliseconds)'
      );
    }
    if (opts.limit !== undefined) {
      networkFilters.limit = parseLimitArg('--limit', opts.limit) ?? 0;
    } else {
      networkFilters.limit = 20;
    }

    await runCommand(
      sessionDir,
      {
        command: 'thread',
        subcommand: 'network',
        thread: opts.thread,
        networkFilters,
      },
      opts
    );
  });

  // thread page-load
  addGlobalOptions(
    thread
      .command('page-load')
      .description(
        'Show page load summary: navigation timing, resources, CPU categories, and jank'
      )
      .option('--thread <handle>', 'Thread handle (e.g. t-0)')
      .option(
        '--navigation <N>',
        'Select which navigation to show (1-based, default: last completed)'
      )
      .option(
        '--jank-limit <N>',
        'Max jank periods to show (default: 10, 0 = show all)'
      )
  ).action(async (opts) => {
    const pageLoadOptions: { navigationIndex?: number; jankLimit?: number } =
      {};

    if (opts.navigation !== undefined) {
      pageLoadOptions.navigationIndex = parseIntArg(
        '--navigation',
        opts.navigation,
        1,
        '--navigation must be a positive integer (1-based index)'
      );
    }
    if (opts.jankLimit !== undefined) {
      // `collectPageLoad` does `jankLimit ?? 10`, so forwarding `undefined`
      // here would silently reinstate that default; 0 is its show-all sentinel.
      pageLoadOptions.jankLimit =
        parseLimitArg('--jank-limit', opts.jankLimit) ?? 0;
    }

    await runCommand(
      sessionDir,
      {
        command: 'thread',
        subcommand: 'page-load',
        thread: opts.thread,
        pageLoadOptions,
      },
      opts
    );
  });

  // thread functions
  addImplementationOption(
    addStrategyOption(
      addSampleFilterOptions(
        addGlobalOptions(
          thread
            .command('functions')
            .description('List all functions with CPU percentages')
            .option('--thread <handle>', 'Thread handle (e.g. t-0)')
            .option('--search <term>', 'Filter by substring')
            .option(
              '--min-self <percent>',
              'Filter by minimum self time percentage'
            )
            .option(
              '--limit <N>',
              'Limit the number of results shown (0 = no limit)'
            )
            .option('--include-idle', 'Include idle samples in percentages')
        )
      )
    )
  ).action(async (opts) => {
    let functionFilters: FunctionFilterOptions | undefined;

    if (
      opts.search !== undefined ||
      opts.minSelf !== undefined ||
      opts.limit !== undefined
    ) {
      functionFilters = {};
      if (opts.search !== undefined) {
        functionFilters.searchString = opts.search;
      }
      if (opts.minSelf !== undefined) {
        functionFilters.minSelf = parseFloatArg(
          '--min-self',
          opts.minSelf,
          0,
          100,
          '--min-self must be a number between 0 and 100 (percentage)'
        );
      }
      functionFilters.limit = parseLimitArg('--limit', opts.limit);
    }

    const sampleFilters = parseEphemeralFilters(opts);

    await runCommand(
      sessionDir,
      {
        command: 'thread',
        subcommand: 'functions',
        thread: opts.thread,
        includeIdle: opts.includeIdle || undefined,
        strategy: parseOptionalStrategyArg(opts.strategy),
        implementation: parseOptionalImplementationArg(opts.implementation),
        functionFilters,
        sampleFilters: sampleFilters.length ? sampleFilters : undefined,
      },
      opts
    );
  });
}
