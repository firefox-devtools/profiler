/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `profiler-cli marker` command.
 */

import type { Command } from 'commander';
import { expandMarkerHandleSpecs } from 'firefox-profiler/profile-query/marker-map';
import {
  addGlobalOptions,
  parseFloatArg,
  parseIntArg,
  runCommand,
} from './shared';

export function registerMarkerCommand(
  program: Command,
  sessionDir: string
): void {
  const marker = program.command('marker').description('Marker-level commands');

  addGlobalOptions(
    marker
      .command('info [handles...]')
      .description(
        'Show detailed marker information for one or more markers ' +
          '(e.g. m-1234, m-1234 m-1240, m-1234..m-1240)'
      )
      .option(
        '--marker <handle,...>',
        'Marker handle(s) or range(s); a range covers at most 256 handles'
      )
  ).action(async (handleArgs: string[], opts) => {
    const specs = (handleArgs.length > 0 ? handleArgs : [opts.marker]).filter(
      (spec): spec is string => spec !== undefined
    );

    const result = await runCommand(
      sessionDir,
      { command: 'marker', subcommand: 'info', markers: specs },
      opts
    );
    if (
      typeof result !== 'string' &&
      result.type === 'marker-info-multi' &&
      (result.errors.length > 0 || result.rangeSpansThreadsWarning)
    ) {
      process.exitCode = 1;
    }
  });

  addGlobalOptions(
    marker
      .command('stack [handle]')
      .description('Show full stack trace for a marker (e.g. m-1234)')
      .option('--marker <handle>', 'Marker handle')
  ).action(async (handleArg: string | undefined, opts) => {
    const markerHandle = singleMarkerHandle('stack', handleArg ?? opts.marker);
    await runCommand(
      sessionDir,
      { command: 'marker', subcommand: 'stack', marker: markerHandle },
      opts
    );
  });

  addGlobalOptions(
    marker
      .command('cause [handle]')
      .description(
        'Show the causal links of a marker: the trigger(s) that caused it, ' +
          'the effects it caused, and the causal interval it is nested in ' +
          '(e.g. m-1234)'
      )
      .option('--marker <handle>', 'Marker handle')
  ).action(async (handleArg: string | undefined, opts) => {
    const markerHandle = singleMarkerHandle('cause', handleArg ?? opts.marker);
    await runCommand(
      sessionDir,
      { command: 'marker', subcommand: 'cause', marker: markerHandle },
      opts
    );
  });

  addGlobalOptions(
    marker
      .command('critical-path [handle]')
      .description(
        'Walk causal links backward from the end of a marker, across ' +
          'threads, and show the critical path to it as running and waiting ' +
          'segments (e.g. m-1234), including the work that ran on a thread ' +
          'between a trigger and its effect and so delayed it. Needs a ' +
          'profile recorded with causal markers.'
      )
      .option('--marker <handle>', 'Marker handle')
      .option(
        '--from <handle>',
        'Start marker: show the path from the start of this marker, and ' +
          'only follow work that it caused'
      )
      .option(
        '--max-depth <n>',
        'Maximum number of steps to follow (default: 100000)'
      )
      .option(
        '--causal',
        'Only show the chain of causes: report the time an effect waited ' +
          'for a busy thread as a duration, without the work that ran'
      )
      .option(
        '--max-segments <n>',
        'List only the last <n> segments, the ones closest to the marker; ' +
          '0 lists all of them (default: 200)'
      )
      .option(
        '--min-slack <ms>',
        'Follow the trigger of an effect, not the work that kept its thread ' +
          'busy, when the effect was ready for no more than <ms> ' +
          'milliseconds before the thread was free (default: 0)'
      )
  ).action(async (handleArg: string | undefined, opts) => {
    const markerHandle = singleMarkerHandle(
      'critical-path',
      handleArg ?? opts.marker
    );
    const maxDepth =
      opts.maxDepth !== undefined
        ? parseIntArg('--max-depth', String(opts.maxDepth), 1)
        : undefined;
    await runCommand(
      sessionDir,
      {
        command: 'marker',
        subcommand: 'critical-path',
        marker: markerHandle,
        maxDepth,
        causal: opts.causal ? true : undefined,
        from:
          opts.from !== undefined
            ? singleMarkerHandle('critical-path --from', opts.from)
            : undefined,
        maxSegments:
          opts.maxSegments !== undefined
            ? parseIntArg('--max-segments', String(opts.maxSegments), 0)
            : undefined,
        minSlack:
          opts.minSlack !== undefined
            ? parseFloatArg('--min-slack', String(opts.minSlack), 0)
            : undefined,
      },
      opts
    );
  });
}

/**
 * Validate the handle argument of a command that takes exactly one marker.
 * Expanding with the real grammar keeps this from being a second, drifting
 * definition of it. A range reaching the daemon would come back as "Unknown
 * marker m-1..m-3", which reads like a bad handle rather than bad syntax. The
 * expansion is also what gets sent on, so spellings that normalise to one handle
 * (`m-2..m-2`, `m-2,`) work rather than failing as unknown.
 */
function singleMarkerHandle(
  subcommand: string,
  markerHandle: string | undefined
): string | undefined {
  if (typeof markerHandle !== 'string') {
    return undefined;
  }
  const expanded = expandMarkerHandleSpecs([markerHandle]);
  if (expanded.length !== 1) {
    throw new Error(
      expanded.length === 0
        ? `marker ${subcommand} requires a marker handle.`
        : `marker ${subcommand} takes a single handle; ranges and lists are only supported by 'marker info'.`
    );
  }
  return expanded[0];
}
