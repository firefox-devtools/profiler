/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Integration tests for `marker info` accepting several handles. These run
 * through the real command layer: the single-vs-multi routing, the `--json`
 * shape it selects, and the exit code are only observable from outside.
 */

import {
  createTestContext,
  cleanupTestContext,
  cli,
  cliFail,
  type CliTestContext,
} from './utils';

import type {
  MarkerInfoResult,
  MarkerInfoMultiResult,
  WithContext,
} from '../../protocol';

const FIXTURE = 'src/test/fixtures/upgrades/processed-1.json';

describe('marker info with several handles', () => {
  let ctx: CliTestContext;

  // Every test here only reads from the session, so they can share one daemon
  // instead of paying for a profile load each.
  beforeAll(async () => {
    ctx = await createTestContext();
    // The fixture thread has three markers, so its handles are m-0-0, m-0-1
    // and m-0-2. They resolve without listing the markers first.
    await cli(ctx, ['load', FIXTURE]);
  });

  afterAll(async () => {
    await cleanupTestContext(ctx);
  });

  async function markerInfoJson(args: string[]) {
    const result = await cli(ctx, ['marker', 'info', ...args, '--json']);
    return JSON.parse(result.stdout);
  }

  it('returns the single-marker shape for one handle', async () => {
    const parsed: WithContext<MarkerInfoResult> = await markerInfoJson([
      'm-0-0',
    ]);

    expect(parsed.type).toBe('marker-info');
    expect(parsed.markerHandle).toBe('m-0-0');
    expect(parsed).not.toHaveProperty('markers');
  });

  it('returns the single-marker shape for the legacy --marker flag', async () => {
    const parsed: WithContext<MarkerInfoResult> = await markerInfoJson([
      '--marker',
      'm-0-0',
    ]);

    expect(parsed.type).toBe('marker-info');
    expect(parsed.markerHandle).toBe('m-0-0');
  });

  it.each([['m-0-0,'], [',m-0-0'], ['m-0-0..m-0-0'], ['m-0-0..0'], [' m-0-0']])(
    'returns the single-marker shape for %p, which means one marker',
    async (spec) => {
      const parsed: WithContext<MarkerInfoResult> = await markerInfoJson([
        spec,
      ]);

      expect(parsed.type).toBe('marker-info');
      expect(parsed.markerHandle).toBe('m-0-0');
    }
  );

  it('returns the multi shape for several handles', async () => {
    const parsed: WithContext<MarkerInfoMultiResult> = await markerInfoJson([
      'm-0-0',
      'm-0-1',
    ]);

    expect(parsed.type).toBe('marker-info-multi');
    expect(parsed.requested).toEqual(['m-0-0', 'm-0-1']);
    expect(parsed.markers.map((m) => m.markerHandle)).toEqual([
      'm-0-0',
      'm-0-1',
    ]);
    expect(parsed.errors).toEqual([]);
  });

  it('returns the multi shape for a range', async () => {
    const parsed: WithContext<MarkerInfoMultiResult> = await markerInfoJson([
      'm-0-0..m-0-2',
    ]);

    expect(parsed.type).toBe('marker-info-multi');
    expect(parsed.requested).toEqual(['m-0-0', 'm-0-1', 'm-0-2']);
  });

  it('prints one record per handle in text mode', async () => {
    const result = await cli(ctx, ['marker', 'info', 'm-0-0', 'm-0-1']);

    expect(result.stdout).toContain('[1/2] Marker m-0-0:');
    expect(result.stdout).toContain('[2/2] Marker m-0-1:');
    expect(result.stdout).toContain('----------');
    // The session banner is printed once, not per record.
    const banners = result.stdout
      .split('\n')
      .filter((line) => line.startsWith('[Thread:'));
    expect(banners).toHaveLength(1);
  });

  it('reports an unknown handle per handle, keeps the rest, and exits 1', async () => {
    const result = await cliFail(ctx, [
      'marker',
      'info',
      'm-0-0',
      'm-0-9999',
      'm-0-1',
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('[1/3] Marker m-0-0:');
    expect(result.stdout).toContain(
      '[2/3] Marker m-0-9999: error: Marker m-0-9999 not found'
    );
    expect(result.stdout).toContain('[3/3] Marker m-0-1:');
    expect(result.stdout).toContain('1 of 3 requested markers was not found.');
  });

  it('fails the whole command on a malformed spec', async () => {
    const result = await cliFail(ctx, ['marker', 'info', 'm-0-0', 'bogus']);

    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).toContain(
      'Invalid marker handle bogus'
    );
    // Nothing was printed for the valid handle.
    expect(result.stdout).not.toContain('Marker m-0-0:');
  });

  it('fails the whole command on a reversed range', async () => {
    const result = await cliFail(ctx, ['marker', 'info', 'm-0-2..m-0-0']);

    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).toContain(
      'end m-0-0 is before start m-0-2'
    );
  });

  it('still requires a handle', async () => {
    const result = await cliFail(ctx, ['marker', 'info']);

    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).toContain(
      'marker handle required for marker info'
    );
  });

  it('rejects specs that expand to nothing', async () => {
    // `specs` is non-empty here, so the emptiness only shows up after
    // expansion; without that check the command prints just the context
    // header and exits 0.
    for (const args of [
      ['marker', 'info', ''],
      ['marker', 'info', ','],
    ]) {
      const result = await cliFail(ctx, args);
      expect({ args, exitCode: result.exitCode }).toEqual({
        args,
        exitCode: 1,
      });
      expect(result.stdout + result.stderr).toContain(
        'marker handle required for marker info'
      );
    }
  });

  it('rejects an absurdly wide range instead of expanding it', async () => {
    const result = await cliFail(ctx, ['marker', 'info', 'm-0-0..m-0-999998']);

    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).toContain('more than the maximum of');
  });

  it('tells the user that marker stack does not take ranges', async () => {
    const result = await cliFail(ctx, ['marker', 'stack', 'm-0-0..m-0-1']);

    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).toContain(
      'marker stack takes a single handle'
    );
    // "Unknown marker m-0-0..m-0-1" would read like a bad handle instead of
    // unsupported syntax, so the range must be rejected before lookup.
    expect(result.stdout + result.stderr).not.toContain('Unknown marker');
  });

  it('still accepts a single handle for marker stack', async () => {
    // m-0-1 is the fixture's Reflow marker, the one with a stack.
    const result = await cli(ctx, ['marker', 'stack', 'm-0-1']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('m-0-1');
  });

  it('accepts marker stack spellings that mean a single handle', async () => {
    // These expand to exactly m-0-1, so the expansion is what gets looked up;
    // passing the raw spec through would fail as an unknown marker.
    for (const spec of ['m-0-1..m-0-1', 'm-0-1,', ',m-0-1']) {
      const result = await cli(ctx, ['marker', 'stack', spec]);

      expect({ spec, exitCode: result.exitCode }).toEqual({
        spec,
        exitCode: 0,
      });
      expect(result.stdout).toContain('m-0-1');
    }
  });

  it('rejects a marker stack spec that expands to nothing', async () => {
    const result = await cliFail(ctx, ['marker', 'stack', ',']);

    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).toContain(
      'marker stack requires a marker handle'
    );
  });
});
