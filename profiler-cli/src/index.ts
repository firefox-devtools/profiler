/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * CLI entry point for profiler-cli (Profiler CLI).
 *
 * Usage:
 *   profiler-cli load <PATH> [--session <id>]          Start a new daemon and load a profile
 *   profiler-cli load <PATH> --with-samply             Same, symbolicating through "samply load"
 *   profiler-cli profile info [--session <id>]         Print profile summary
 *   profiler-cli thread info [--thread <handle>]       Print thread information
 *   profiler-cli thread samples [--thread <handle>]    Show thread call tree and top functions
 *   profiler-cli stop [<id>] [--all]                   Stop the daemon
 *   profiler-cli session list                          List all running sessions
 *   profiler-cli session use <id>                      Switch the current session
 *   profiler-cli -i [<command>]                        Interactive prompt, optionally running <command> first
 *
 * Build:
 *   yarn build-cli
 *
 * Run:
 *   profiler-cli <command>                              (if profiler-cli is in PATH)
 *   ./profiler-cli/dist/profiler-cli.js <command>  (direct invocation)
 */

import * as path from 'path';
import * as os from 'os';
import { Command } from 'commander';
import guideText from '../guide.txt';
import schemasText from '../schemas.txt';
import { startDaemon } from './daemon';
import { startNewDaemon, stopDaemon, sendCommand } from './client';
import { listSessions, loadSessionMetadata } from './session';
import { formatOutput } from './output';
import {
  addGlobalOptions,
  addSessionOption,
  runCommand,
} from './commands/shared';
import { VERSION } from './constants';
import { registerProfileCommand } from './commands/profile';
import { registerThreadCommand } from './commands/thread';
import { registerMarkerCommand } from './commands/marker';
import { registerFunctionCommand } from './commands/function';
import { registerCounterCommand } from './commands/counter';
import { registerScreenshotCommand } from './commands/screenshot';
import { registerStrategyCommand } from './commands/strategy';
import { registerZoomCommand } from './commands/zoom';
import { registerFilterCommand } from './commands/filter';
import { registerSourcemapCommand } from './commands/sourcemap';
import { registerSessionCommand } from './commands/session';
import { selfUpdate } from './self-update';
import { runRepl, type ReplState } from './repl';

// Read session directory from environment (only place this is read)
const SESSION_DIR =
  process.env.PROFILER_CLI_SESSION_DIR ||
  path.join(os.homedir(), '.profiler-cli');

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);

  // Daemon escape hatch: spawned internally by startNewDaemon(), never shown in --help
  if (rawArgs.includes('--daemon')) {
    const daemonIdx = rawArgs.indexOf('--daemon');
    const profilePath = rawArgs.find(
      (a, i) => i > daemonIdx && !a.startsWith('-')
    );
    const sessionIdx = rawArgs.indexOf('--session');
    const sessionId = sessionIdx !== -1 ? rawArgs[sessionIdx + 1] : undefined;
    const symbolServerIdx = rawArgs.indexOf('--symbol-server');
    const symbolServerUrl =
      symbolServerIdx !== -1 ? rawArgs[symbolServerIdx + 1] : undefined;
    const withSamply = rawArgs.includes('--with-samply');
    if (!profilePath) {
      console.error('Error: Profile path required for daemon mode');
      process.exit(1);
    }
    await startDaemon(
      SESSION_DIR,
      profilePath,
      sessionId,
      symbolServerUrl,
      withSamply
    );
    return;
  }

  if (rawArgs[0] === '-i' || rawArgs[0] === '--interactive') {
    const state: ReplState = {
      sessionId: undefined,
      ownedSessionIds: new Set(),
    };
    await runRepl(
      state,
      rawArgs.slice(1),
      async (args) => {
        await createProgram(state).parseAsync(args, { from: 'user' });
      },
      (sessionId) => stopDaemon(SESSION_DIR, sessionId),
      (sessionId) => {
        const metadata = loadSessionMetadata(SESSION_DIR, sessionId);
        if (metadata) {
          try {
            // The daemon cleans up its session files when it gets SIGTERM.
            process.kill(metadata.pid, 'SIGTERM');
          } catch {
            // The daemon is already gone.
          }
        }
      }
    );
    return;
  }

  try {
    await createProgram().parseAsync(process.argv);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}

/**
 * Build the commander program with all commands registered. `repl` is passed
 * when running inside the interactive prompt, which builds a fresh program for
 * every line.
 */
function createProgram(repl?: ReplState): Command {
  const program = addSessionOption(new Command());
  if (repl) {
    // Throw instead of exiting on --help and on parse errors. This must be set
    // before the subcommands are added, because they copy it when created.
    program.exitOverride();
  }
  program.hook('preAction', (rootCommand, actionCommand) => {
    if (rootCommand.opts().interactive && !repl) {
      throw new Error('-i/--interactive must be the first argument.');
    }
    if (actionCommand.opts().session === undefined) {
      // "load" without --session starts a new session, so the prompt's pinned
      // session does not apply to it.
      const replSessionId =
        actionCommand.name() === 'load' ? undefined : repl?.sessionId;
      actionCommand.setOptionValue(
        'session',
        rootCommand.opts().session ?? replSessionId
      );
    }
  });
  program
    .name('profiler-cli')
    .description('Profiler CLI — query Firefox profiles from the terminal')
    .version(VERSION, '-V, --version', 'Print the version number')
    .helpOption('-h, --help', 'Show help')
    .option(
      '-i, --interactive',
      'Start an interactive prompt (must be the first argument); a command given after it runs first'
    )
    .addHelpCommand('help [command]', 'Show help for a command')
    .addHelpText(
      'after',
      `
Examples:
  profiler-cli load profile.json.gz
  profiler-cli -i load profile.json.gz
  profiler-cli load profile.json --with-samply
  profiler-cli profile info
  profiler-cli thread list
  profiler-cli thread info
  profiler-cli thread samples
  profiler-cli thread functions --search GC --min-self 1
  profiler-cli thread markers --search DOMEvent --category Graphics
  profiler-cli profile markers --search CompositorScreenshot
  profiler-cli counter list
  profiler-cli counter info c-0
  profiler-cli screenshot list
  profiler-cli screenshot save --range m-158 -o ./frames
  profiler-cli zoom push 2.7,3.1
  profiler-cli filter push --excludes-function f-184
  profiler-cli sourcemap sources
  profiler-cli sourcemap apply bundle.js.map
  profiler-cli status
  profiler-cli permalink
  profiler-cli stop --all
  profiler-cli self-update`
    );

  // Unknown commands
  program.on('command:*', (operands: string[]) => {
    const hint = repl ? 'Type "help"' : 'Run "profiler-cli --help"';
    throw new Error(
      `Unknown command '${operands[0]}'. ${hint} for a list of commands.`
    );
  });

  // profiler-cli load <path>
  addGlobalOptions(
    program
      .command('load <path>')
      .description('Load a profile and start a daemon session')
      .option(
        '--symbol-server <url>',
        'Symbol server URL for symbolication (overrides URL param and default Mozilla server)'
      )
      .option(
        '--with-samply',
        'Serve the profile through "samply load" and use its symbol server for the lifetime of the session (samply from PROFILER_CLI_SAMPLY_PATH, PATH, or ~/.mozbuild/samply)'
      )
  ).action(async (profilePath: string, opts) => {
    console.log(`Loading profile from ${profilePath}...`);
    const sessionId = await startNewDaemon(
      SESSION_DIR,
      profilePath,
      opts.session,
      opts.symbolServer,
      opts.withSamply ?? false
    );
    console.log(`Session started: ${sessionId}`);
    if (repl) {
      repl.sessionId = sessionId;
      repl.ownedSessionIds.add(sessionId);
    }
    const { result: status } = await sendCommand(
      SESSION_DIR,
      { command: 'status' },
      sessionId
    );
    console.log(formatOutput(status, opts.json ?? false));
  });

  // profiler-cli status
  addGlobalOptions(
    program
      .command('status')
      .description(
        'Show session status (selected thread, zoom ranges, filters)'
      )
  ).action(async (opts) => {
    await runCommand(SESSION_DIR, { command: 'status' }, opts);
  });

  // profiler-cli permalink
  addGlobalOptions(
    program
      .command('permalink')
      .description(
        'Print a profiler.firefox.com URL for the current view of an already published profile'
      )
      .option('--short', 'Shorten the URL through share.firefox.dev')
  ).action(async (opts) => {
    await runCommand(
      SESSION_DIR,
      { command: 'permalink', short: opts.short ?? false },
      opts
    );
  });

  // profiler-cli stop [id]
  addGlobalOptions(
    program
      .command('stop [id]')
      .description(
        'Stop the current session, a specific session, or all with --all'
      )
      .option('--all', 'Stop all running sessions')
  ).action(async (idArg: string | undefined, opts) => {
    if (opts.all) {
      const sessionIds = listSessions(SESSION_DIR);
      // Settled, so one session that refuses to stop does not hide the others.
      const results = await Promise.allSettled(
        sessionIds.map((id: string) => stopDaemon(SESSION_DIR, id))
      );
      const failures = results.filter((r) => r.status === 'rejected');
      for (const failure of failures) {
        console.error(
          `Error: ${failure.reason instanceof Error ? failure.reason.message : failure.reason}`
        );
      }
      if (repl) {
        // Sessions that failed to stop stay owned, so "exit" tries again.
        sessionIds.forEach((id, i) => {
          if (results[i].status === 'fulfilled') {
            repl.ownedSessionIds.delete(id);
            if (repl.sessionId === id) {
              repl.sessionId = undefined;
            }
          }
        });
      }
      if (failures.length !== 0) {
        throw new Error(
          `Could not stop ${failures.length} of ${sessionIds.length} sessions.`
        );
      }
    } else {
      const sessionId = idArg ?? opts.session;
      await stopDaemon(SESSION_DIR, sessionId);
      if (repl && sessionId !== undefined) {
        repl.ownedSessionIds.delete(sessionId);
        if (repl.sessionId === sessionId) {
          repl.sessionId = undefined;
        }
      }
    }
  });

  // profiler-cli guide
  program
    .command('guide')
    .description('Show detailed usage guide (commands, patterns, tips)')
    .action(() => {
      console.log(guideText);
    });

  // profiler-cli schemas
  program
    .command('schemas')
    .description('Show JSON output schemas for all commands')
    .action(() => {
      console.log(schemasText);
    });

  // profiler-cli self-update
  program
    .command('self-update')
    .description(
      'Update profiler-cli through npm, or from Firefox CI if it was installed by "./mach bootstrap"'
    )
    .option('--force', 'Reinstall even if this is already the latest version')
    .action(async (opts) => {
      await selfUpdate(SESSION_DIR, { force: opts.force ?? false });
    });

  registerProfileCommand(program, SESSION_DIR, repl !== undefined);
  registerThreadCommand(program, SESSION_DIR, repl !== undefined);
  registerMarkerCommand(program, SESSION_DIR, repl !== undefined);
  registerFunctionCommand(program, SESSION_DIR);
  registerCounterCommand(program, SESSION_DIR);
  registerScreenshotCommand(program, SESSION_DIR);
  registerStrategyCommand(program, SESSION_DIR);
  registerZoomCommand(program, SESSION_DIR);
  registerFilterCommand(program, SESSION_DIR);
  registerSourcemapCommand(program, SESSION_DIR);
  registerSessionCommand(program, SESSION_DIR, (sessionId) => {
    if (repl) {
      repl.sessionId = sessionId;
    }
  });

  return program;
}

main().catch((error) => {
  console.error(`Fatal error: ${error}`);
  process.exit(1);
});
