/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The web app's build gives commander shims instead of the Node built-ins it
// imports, see commanderNodeShimsPlugin in scripts/lib/esbuild-plugins.mjs.
// Jest would run it with the real ones, so they're mapped the same way here.
jest.mock('node:events', () =>
  jest.requireActual('firefox-profiler/utils/node-shims/events')
);
jest.mock('node:process', () =>
  jest.requireActual('firefox-profiler/utils/node-shims/process')
);
jest.mock('node:util', () =>
  jest.requireActual('firefox-profiler/utils/node-shims/util')
);
jest.mock('node:fs', () =>
  jest.requireActual('firefox-profiler/utils/node-shims/unsupported')
);
jest.mock('node:path', () =>
  jest.requireActual('firefox-profiler/utils/node-shims/unsupported')
);
jest.mock('node:child_process', () =>
  jest.requireActual('firefox-profiler/utils/node-shims/unsupported')
);
// The query layer has dependencies that need the real Node built-ins, so it's
// replaced to only test the command line parsing.
jest.mock('firefox-profiler/profile-query', () => ({
  ProfileQuerier: class {},
}));
jest.mock('firefox-profiler/profile-query/cli/execute', () => ({
  executeClientCommand: async (_querier: unknown, command: unknown) => command,
}));
jest.mock('firefox-profiler/profile-query/cli/output', () => ({
  formatOutput: (command: unknown) => JSON.stringify(command),
}));
jest.mock('firefox-profiler/selectors/profile', () => ({
  getProfileRootRange: () => ({ start: 0, end: 1 }),
}));
jest.mock('firefox-profiler/selectors/chat', () => ({
  getChatConversationId: () => 0,
}));

import { runProfilerCliCommand } from 'firefox-profiler/app-logic/profile-chat/pq-browser-executor';

describe('runProfilerCliCommand with the Node shims of the web app', function () {
  function setup() {
    return { getState: () => ({}), dispatch: () => {} } as any;
  }

  it('parses commands', async function () {
    const { text, isError } = await runProfilerCliCommand(
      setup(),
      'thread select t-1'
    );
    expect(isError).toBe(false);
    expect(JSON.parse(text)).toEqual({
      command: 'thread',
      subcommand: 'select',
      thread: 't-1',
    });
  });

  it('returns help output', async function () {
    const store = setup();
    expect(await runProfilerCliCommand(store, 'help')).toEqual({
      text: expect.stringContaining('Usage: profiler-cli'),
      isError: false,
    });
    expect(await runProfilerCliCommand(store, 'thread --help')).toEqual({
      text: expect.stringContaining('Usage: profiler-cli thread'),
      isError: false,
    });
  });

  it('reports usage errors', async function () {
    const store = setup();
    expect(await runProfilerCliCommand(store, 'nosuchcommand')).toEqual({
      text: "error: unknown command 'nosuchcommand'",
      isError: true,
    });
    expect(await runProfilerCliCommand(store, 'thread samples --nope')).toEqual(
      { text: "error: unknown option '--nope'", isError: true }
    );
  });
});
