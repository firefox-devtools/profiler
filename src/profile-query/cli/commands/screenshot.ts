/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `profiler-cli screenshot` command.
 */

import type { Command } from 'commander';
import { addGlobalOptions, type CommandContext } from './shared';
import { parseLimitArg } from 'firefox-profiler/profile-query/cli/parse';

const DEFAULT_FRAME_LIMIT = 20;

function addSelectionOptions(command: Command): Command {
  return command
    .option(
      '--range <range>',
      'Only frames on screen during a range, with the "zoom push" syntax (e.g. 2.7,3.1 or m-0-158)'
    )
    .option(
      '--at <time>',
      'Only the frame on screen at a time, one per window (e.g. 2.5, 2500ms or ts-6)'
    )
    .option(
      '--search <text>',
      'Only windows whose screenshot marker name contains this text'
    );
}

export function registerScreenshotCommand(
  program: Command,
  ctx: CommandContext
): void {
  const screenshot = program
    .command('screenshot')
    .description('List screenshots and save them as image files');

  addGlobalOptions(
    addSelectionOptions(
      screenshot
        .command('list')
        .description(
          'List the screenshot frames of the current view (m-T-N handles), grouped by window'
        )
        .option(
          '--limit <N>',
          `Frames to show per window (default: ${DEFAULT_FRAME_LIMIT}, 0 = no limit)`
        )
    )
  ).action(async (opts) => {
    const limit =
      opts.limit === undefined
        ? DEFAULT_FRAME_LIMIT
        : parseLimitArg('--limit', opts.limit);
    await ctx.run(
      {
        command: 'screenshot',
        subcommand: 'list',
        options: { range: opts.range, at: opts.at, search: opts.search },
        limit,
      },
      opts
    );
  });

  const { fileSystem } = ctx;
  if (fileSystem === null) {
    return;
  }

  addGlobalOptions(
    addSelectionOptions(
      screenshot
        .command('save [handles...]')
        .description(
          'Save screenshots as image files into the --output directory, ' +
            'named "<time>-<m-T-N>.<ext>". Pass marker handles (e.g. m-0-88, ' +
            'm-0-88..m-0-92), or select frames with --range or --at, or pass ' +
            '--all to save every frame of the current view.'
        )
        .requiredOption(
          '-o, --output <dir>',
          'Directory to write the images into, created when missing'
        )
        .option('--all', 'Save every frame of the current view')
    )
  ).action(async (markers: string[], opts) => {
    // Resolved here: the daemon runs with a different cwd.
    const dir = fileSystem.resolvePath(opts.output);
    await ctx.run(
      {
        command: 'screenshot',
        subcommand: 'save',
        markers,
        options: {
          range: opts.range,
          at: opts.at,
          search: opts.search,
          all: opts.all,
        },
        dir,
      },
      opts
    );
  });
}
