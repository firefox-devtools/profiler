/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  createTestContext,
  cleanupTestContext,
  cli,
  cliFail,
  type CliTestContext,
} from './utils';

describe('marker command discoverability', function () {
  let ctx: CliTestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await cleanupTestContext(ctx);
  });

  it.each([
    {
      args: ['marker', 'list'],
      threadHint: 'thread markers --list',
      profileHint: 'profile markers --limit 20',
    },
    {
      args: ['marker', 'search', 'Paint'],
      threadHint: 'thread markers --search <term> --list',
      profileHint: 'profile markers --search <term>',
    },
    {
      args: ['marker', 'list', '--search', 'Paint'],
      threadHint: 'thread markers --list',
      profileHint: 'profile markers --limit 20',
    },
  ])(
    'points $args to the marker queries',
    async ({ args, threadHint, profileHint }) => {
      const result = await cliFail(ctx, args);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain(threadHint);
      expect(result.stderr).toContain(profileHint);
    }
  );

  it('keeps the search option discoverable in the list hint', async () => {
    const result = await cliFail(ctx, ['marker', 'list', '--search', 'Paint']);
    expect(result.stderr).toContain('Add --search <term> to either command');
  });

  it('still suggests info for a misspelled marker command', async () => {
    const result = await cliFail(ctx, ['marker', 'inf']);
    expect(result.stderr).toContain('Did you mean info?');
  });

  it('omits the executable prefix from interactive marker hints', async () => {
    const result = await cli(ctx, ['-i'], {
      input:
        'marker list\nmarker search Paint\nmarker --help\nthread markers --help\nprofile markers --help\nexit\n',
    });
    expect(result.stderr).toContain('Use "thread markers --list"');
    expect(result.stderr).toContain(
      'Use "thread markers --search <term> --list"'
    );
    expect(result.stderr).not.toContain('"profiler-cli');
    expect(result.stdout).toContain('  thread markers --list');
    expect(result.stdout).toContain('  thread markers --list --json');
    expect(result.stdout).toContain('  profile markers --limit 20');
    expect(result.stdout).not.toContain('  profiler-cli thread markers');
    expect(result.stdout).not.toContain('  profiler-cli profile markers');
  });

  it.each([
    {
      args: ['marker', '--help'],
      hints: ['thread markers --list', 'profile markers --limit 20'],
    },
    {
      args: ['thread', 'markers', '--help'],
      hints: ['thread markers --list --json', 'flatMarkers', 'up to 3'],
    },
    {
      args: ['profile', 'markers', '--help'],
      hints: ['no --list needed', 'profile markers --limit 20'],
    },
  ])('documents the marker list in $args', async ({ args, hints }) => {
    const result = await cli(ctx, args);
    expect(result.exitCode).toBe(0);
    for (const hint of hints) {
      expect(result.stdout).toContain(hint);
    }
  });
});
