/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Integration tests for `screenshot list` and `screenshot save`.
 */

import { readFile } from 'fs/promises';
import { join } from 'path';
import {
  createTestContext,
  cleanupTestContext,
  cli,
  type CliTestContext,
} from './utils';

import type { ScreenshotListResult, WithContext } from '../../protocol';

// Has one window with two screenshots.
const PROFILE = 'src/test/fixtures/upgrades/processed-3.json';

describe('profiler-cli screenshot', () => {
  let ctx: CliTestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
  });

  afterEach(async () => {
    await cleanupTestContext(ctx);
  });

  it('screenshot list shows the frames of each window with handles', async () => {
    await cli(ctx, ['load', PROFILE]);

    const result = await cli(ctx, ['screenshot', 'list']);
    expect(result.stdout).toContain(
      '"CompositorScreenshot 42" on t-0 (Parent Process): 2 frames, 1280×1000'
    );
    expect(result.stdout).toMatch(/m-1\s+t=0\.006s\s+6ms/);
    expect(result.stdout).toMatch(/m-2\s+t=0\.012s\s+2ms/);
  });

  it('marker info points at screenshot save for a screenshot', async () => {
    await cli(ctx, ['load', PROFILE]);
    await cli(ctx, ['screenshot', 'list']);

    const marker = await cli(ctx, ['marker', 'info', 'm-1']);
    expect(marker.stdout).toContain(
      "'profiler-cli screenshot save m-1 -o <dir>'"
    );
  });

  it('screenshot save writes the frame of a handle into the --output directory', async () => {
    await cli(ctx, ['load', PROFILE]);
    const list = JSON.parse(
      (await cli(ctx, ['screenshot', 'list', '--json'])).stdout
    ) as WithContext<ScreenshotListResult>;
    const handle = list.windows[0].frames[0].markerHandle;
    const outDir = join(ctx.sessionDir, 'frames');

    await cli(ctx, ['screenshot', 'save', handle, '-o', outDir]);
    const outPath = join(outDir, `0.006000s-${handle}.jpg`);

    // The JPEG start-of-image marker.
    expect([...(await readFile(outPath)).subarray(0, 2)]).toEqual([0xff, 0xd8]);
  });
});
