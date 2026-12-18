/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `profiler-cli marker` command.
 */

import type { Command } from 'commander';
import { expandMarkerHandleSpecs } from 'firefox-profiler/profile-query/marker-map';
import { addGlobalOptions, runCommand } from './shared';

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
          '(e.g. m-0-1234, m-0-1234 m-0-1240, m-0-1234..m-0-1240)'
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
      result.errors.length > 0
    ) {
      process.exitCode = 1;
    }
  });

  addGlobalOptions(
    marker
      .command('stack [handle]')
      .description('Show full stack trace for a marker (e.g. m-0-1234)')
      .option('--marker <handle>', 'Marker handle')
  ).action(async (handleArg: string | undefined, opts) => {
    await runCommand(
      sessionDir,
      {
        command: 'marker',
        subcommand: 'stack',
        marker: expandSingleMarkerHandle(handleArg ?? opts.marker, 'stack'),
      },
      opts
    );
  });

  addGlobalOptions(
    marker
      .command('select [handle]')
      .description(
        'Select a marker and its thread, as clicking it in the marker chart does (e.g. m-0-1234). ' +
          'Later permalinks open the marker chart with it selected.'
      )
      .option('--marker <handle>', 'Marker handle')
  ).action(async (handleArg: string | undefined, opts) => {
    await runCommand(
      sessionDir,
      {
        command: 'marker',
        subcommand: 'select',
        marker: expandSingleMarkerHandle(handleArg ?? opts.marker, 'select'),
      },
      opts
    );
  });
}

/**
 * Expand a single handle spec here, so that a range fails as bad syntax rather
 * than as an unknown marker, and spellings like `m-0-2,` resolve to one handle.
 */
function expandSingleMarkerHandle(
  spec: string | undefined,
  subcommand: 'stack' | 'select'
): string | undefined {
  if (spec === undefined) {
    return undefined;
  }
  const expanded = expandMarkerHandleSpecs([spec]);
  if (expanded.length !== 1) {
    throw new Error(
      expanded.length === 0
        ? `marker ${subcommand} requires a marker handle.`
        : `marker ${subcommand} takes a single handle; ranges and lists are only supported by 'marker info'.`
    );
  }
  return expanded[0];
}
