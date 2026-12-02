/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Multi-session tests.
 */

import { access, writeFile } from 'fs/promises';
import { join } from 'path';
import {
  createTestContext,
  cleanupTestContext,
  cli,
  cliFail,
  type CliTestContext,
} from './utils';

describe('profiler-cli multiple concurrent sessions', () => {
  let ctx: CliTestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await cleanupTestContext(ctx);
  });

  it('can run multiple sessions with explicit IDs', async () => {
    const session1 = 'test-session-1';
    const session2 = 'test-session-2';

    // Start two sessions
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-1.json',
      '--session',
      session1,
    ]);
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-2.json',
      '--session',
      session2,
    ]);

    // Query session1 explicitly
    const result1 = await cli(ctx, ['profile', 'info', '--session', session1]);
    expect(result1.stdout).toContain('This profile contains');

    // Query current session (should be session2, the last loaded)
    const result2 = await cli(ctx, ['profile', 'info']);
    expect(result2.stdout).toContain('This profile contains');

    // Stop all sessions (mix of positional arg and --session flag)
    await cli(ctx, ['stop', session1]);
    await cli(ctx, ['stop', '--session', session2]);
  });

  it('accepts --session before, between, and after subcommands', async () => {
    const loaded = await cli(ctx, [
      '--session',
      'target-session',
      'load',
      'src/test/fixtures/upgrades/processed-1.json',
    ]);
    expect(loaded.stdout).toContain('Session started: target-session');

    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-2.json',
      '--session',
      'current-session',
    ]);

    const expected = await cli(ctx, [
      'profile',
      'info',
      '--session',
      'target-session',
      '--json',
    ]);
    for (const args of [
      ['--session', 'target-session', 'profile', 'info'],
      ['profile', '--session', 'target-session', 'info'],
      ['--session=target-session', 'profile', 'info'],
      [
        '--session',
        'missing-session',
        'profile',
        'info',
        '--session',
        'target-session',
      ],
    ]) {
      const result = await cli(ctx, [...args, '--json']);
      expect(JSON.parse(result.stdout)).toEqual(JSON.parse(expected.stdout));
    }

    const missing = await cliFail(ctx, [
      '--session',
      'missing-session',
      'profile',
      'info',
    ]);
    expect(missing.stderr).toContain('missing-session');

    await cli(ctx, ['--session', 'target-session', 'stop']);
    const sessions = await cli(ctx, ['session', 'list']);
    expect(sessions.stdout).not.toContain('target-session');
    expect(sessions.stdout).toContain('current-session');
  });

  it('session list shows running sessions and marks the current one', async () => {
    // Start two sessions
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-1.json',
      '--session',
      'session-a',
    ]);
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-2.json',
      '--session',
      'session-b',
    ]);

    // List sessions — session-b was loaded last, so it should be current
    const result = await cli(ctx, ['session', 'list']);

    expect(result.stdout).toContain('Found 2 running sessions');
    expect(result.stdout).toContain('session-a');
    expect(result.stdout).toContain('session-b');
    expect(result.stdout).toMatch(/\* session-b/);

    // Clean up
    await cli(ctx, ['stop', '--all']);
  });

  it('session use switches the current session', async () => {
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-1.json',
      '--session',
      'session-a',
    ]);
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-2.json',
      '--session',
      'session-b',
    ]);

    // session-b is current; switch to session-a
    const switchResult = await cli(ctx, ['session', 'use', 'session-a']);
    expect(switchResult.stdout).toContain('Switched to session session-a');

    // session list should now mark session-a as current
    const listResult = await cli(ctx, ['session', 'list']);
    expect(listResult.stdout).toMatch(/\* session-a/);

    await cli(ctx, ['stop', '--all']);
  });

  it('stop --all stops all sessions', async () => {
    // Start multiple sessions
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-1.json',
      '--session',
      'session-1',
    ]);
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-2.json',
      '--session',
      'session-2',
    ]);

    // Stop all
    await cli(ctx, ['stop', '--all']);

    // Verify no sessions
    const result = await cli(ctx, ['session', 'list']);
    expect(result.stdout).toContain('Found 0 running sessions');
  });

  it('session use with unknown id fails', async () => {
    const result = await cliFail(ctx, ['session', 'use', 'does-not-exist']);
    expect(result.exitCode).not.toBe(0);
    const output = String(result.stdout || '') + String(result.stderr || '');
    expect(output).toContain('does-not-exist');
  });

  it('session use causes unqualified commands to target the switched session', async () => {
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-1.json',
      '--session',
      'session-a',
    ]);
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-2.json',
      '--session',
      'session-b',
    ]);

    // Switch to session-a (session-b is current)
    await cli(ctx, ['session', 'use', 'session-a']);

    // Unqualified stop should stop session-a
    await cli(ctx, ['stop']);

    // session-a is gone; session-b is still running
    await cliFail(ctx, ['profile', 'info', '--session', 'session-a']);
    const result = await cli(ctx, [
      'profile',
      'info',
      '--session',
      'session-b',
    ]);
    expect(result.exitCode).toBe(0);

    await cli(ctx, ['stop', '--all']);
  });

  it('reusing a live explicit session id fails without replacing the daemon', async () => {
    const sessionId = 'shared-session';

    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-1.json',
      '--session',
      sessionId,
    ]);

    const secondLoad = await cliFail(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-2.json',
      '--session',
      sessionId,
    ]);

    expect(secondLoad.exitCode).not.toBe(0);
    const output =
      String(secondLoad.stdout || '') + String(secondLoad.stderr || '');
    expect(output).toContain(`Session ${sessionId} is already running`);

    const result = await cli(ctx, ['profile', 'info', '--session', sessionId]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('This profile contains');
  });

  it('a failed load frees its session id and keeps the previous session current', async () => {
    await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-1.json',
      '--session',
      'session-a',
    ]);

    const badProfile = join(ctx.sessionDir, 'not-a-profile.json');
    await writeFile(badProfile, 'not a profile', 'utf-8');
    const failedLoad = await cliFail(ctx, [
      'load',
      badProfile,
      '--session',
      'session-b',
    ]);
    expect(failedLoad.stderr).toContain('Profile load failed');

    const sessions = await cli(ctx, ['session', 'list']);
    expect(sessions.stdout).toContain('Found 1 running sessions');
    expect(sessions.stdout).toMatch(/\* session-a/);
    expect(sessions.stdout).not.toContain('session-b');

    const retry = await cli(ctx, [
      'load',
      'src/test/fixtures/upgrades/processed-2.json',
      '--session',
      'session-b',
    ]);
    expect(retry.exitCode).toBe(0);
  });

  it('session list cleans up stale session metadata files', async () => {
    const staleSessionId = 'stale-session';
    const metadataPath = join(ctx.sessionDir, `${staleSessionId}.json`);
    const socketPath = join(ctx.sessionDir, `${staleSessionId}.sock`);
    const currentPath = join(ctx.sessionDir, 'current.txt');

    if (process.platform !== 'win32') {
      // Named pipes on Windows are not filesystem files
      await writeFile(socketPath, '', 'utf-8');
    }
    await writeFile(currentPath, staleSessionId, 'utf-8');
    await writeFile(
      metadataPath,
      JSON.stringify({
        id: staleSessionId,
        socketPath,
        logPath: join(ctx.sessionDir, `${staleSessionId}.log`),
        pid: 999999,
        profilePath: '/tmp/does-not-exist.json',
        createdAt: '2026-04-11T00:00:00.000Z',
        buildHash: 'stale-build',
      }),
      'utf-8'
    );

    const result = await cli(ctx, ['session', 'list']);

    expect(result.stdout).toContain('Cleaned up 1 stale sessions.');
    expect(result.stdout).toContain('Found 0 running sessions');

    await expect(access(metadataPath)).rejects.toThrow();
    await expect(access(socketPath)).rejects.toThrow();
    await expect(access(currentPath)).rejects.toThrow();
  });
});
