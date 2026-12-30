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
  sessionDir: string,
  interactive: boolean
): void {
  const prefix = interactive ? '' : 'profiler-cli ';
  const marker = program
    .command('marker')
    .description('Inspect individual markers')
    .addHelpText(
      'after',
      `
To list or search markers:
  ${prefix}thread markers --list
  ${prefix}thread markers --search <term> --list
  ${prefix}profile markers --limit 20
  ${prefix}profile markers --search <term>`
    );

  const hints = [
    {
      name: 'list',
      hint: `Use "${prefix}thread markers --list" to list markers in a thread, or "${prefix}profile markers --limit 20" across threads. Add --search <term> to either command to filter markers.`,
    },
    {
      name: 'search',
      hint: `Use "${prefix}thread markers --search <term> --list" to search markers in a thread, or "${prefix}profile markers --search <term>" across threads.`,
    },
  ];
  for (const { name, hint } of hints) {
    marker
      .command(name, { hidden: true })
      .description(hint)
      .allowUnknownOption()
      .allowExcessArguments()
      .action(() => {
        throw new Error(hint);
      });
  }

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
    let markerHandle = handleArg ?? opts.marker;
    // Expanding with the real grammar keeps this from being a second, drifting
    // definition of it. A range reaching the daemon would come back as "Unknown
    // marker m-1..m-3", which reads like a bad handle rather than bad syntax.
    // The expansion is also what gets sent on, so spellings that normalise to
    // one handle (`m-2..m-2`, `m-2,`) work rather than failing as unknown.
    if (typeof markerHandle === 'string') {
      const expanded = expandMarkerHandleSpecs([markerHandle]);
      if (expanded.length !== 1) {
        throw new Error(
          expanded.length === 0
            ? `marker stack requires a marker handle.`
            : `marker stack takes a single handle; ranges and lists are only supported by 'marker info'.`
        );
      }
      markerHandle = expanded[0];
    }
    await runCommand(
      sessionDir,
      { command: 'marker', subcommand: 'stack', marker: markerHandle },
      opts
    );
  });
}
