/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Integration tests for `marker select`.
 */

import {
  createTestContext,
  cleanupTestContext,
  cli,
  cliFail,
  type CliTestContext,
} from './utils';

// Selects t-2 on load, and has a screenshot marker m-0-4 on t-0.
const PROFILE = 'src/test/fixtures/upgrades/processed-3.json';

describe('profiler-cli marker select', () => {
  let ctx: CliTestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
    await cli(ctx, ['load', PROFILE]);
  });

  afterEach(async () => {
    await cleanupTestContext(ctx);
  });

  it('selects the marker and its thread for later commands', async () => {
    const select = await cli(ctx, ['marker', 'select', 'm-0-4']);
    expect(select.stdout).toContain(
      'Selected marker: m-0-4 CompositorScreenshot 42 t=0.006s (6ms)'
    );
    expect(select.stdout).toContain('Selected thread: t-0');

    const status = await cli(ctx, ['status']);
    expect(status.stdout).toContain('Selected thread: t-0');
    expect(status.stdout).toContain('Selected marker: m-0-4');
  });

  it('rejects a range', async () => {
    const result = await cliFail(ctx, ['marker', 'select', 'm-0-1..m-0-3']);
    expect(result.stdout + result.stderr).toContain(
      'marker select takes a single handle'
    );
  });
});
