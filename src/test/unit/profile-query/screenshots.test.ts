/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ProfileQuerier } from 'firefox-profiler/profile-query';
import { INTERVAL } from 'firefox-profiler/app-logic/constants';
import { getProfileRootRange } from 'firefox-profiler/selectors/profile';
import {
  getProfileWithRawMarkers,
  type TestDefinedRawMarker,
} from '../../fixtures/profiles/processed-profile';
import { storeWithProfile } from '../../fixtures/stores';
import type { MarkerPayload, MarkerSchema } from 'firefox-profiler/types';

// A 1x1 PNG.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// Deliberately unlike CompositorScreenshot, so that nothing can rely on its
// marker name, payload type or field keys.
const filmStripSchema: MarkerSchema = {
  name: 'FilmStrip',
  display: ['marker-chart', 'timeline-screenshots'],
  fields: [
    {
      key: 'picture',
      label: 'Picture',
      format: { type: 'screenshot-data-url', sizeFieldForAspectRatio: 'dims' },
    },
    { key: 'dims', label: 'Dimensions', format: 'screenshot-size' },
  ],
};

function frame(
  name: string,
  startTime: number,
  endTime: number,
  dims = { width: 800, height: 600 }
): TestDefinedRawMarker {
  return {
    name,
    startTime,
    endTime,
    phase: INTERVAL,
    data: { type: 'FilmStrip', dims } as unknown as MarkerPayload,
  };
}

function setup(
  markers: TestDefinedRawMarker[] = defaultFrames(),
  ...otherThreads: TestDefinedRawMarker[][]
) {
  const profile = getProfileWithRawMarkers(
    [
      ...markers,
      {
        name: 'NotAScreenshot',
        startTime: 0,
        endTime: 50,
        phase: INTERVAL,
      },
    ],
    ...otherThreads
  );
  profile.meta.markerSchema = [...profile.meta.markerSchema, filmStripSchema];
  const pictureIndex = profile.shared.stringArray.length;
  profile.shared.stringArray.push(`data:image/png;base64,${PNG_BASE64}`);
  for (const thread of profile.threads) {
    for (const data of thread.markers.data as any[]) {
      if (data?.type === 'FilmStrip') {
        data.picture = pictureIndex;
      }
    }
  }
  const store = storeWithProfile(profile);
  const querier = new ProfileQuerier(
    store,
    getProfileRootRange(store.getState())
  );
  return { querier };
}

function defaultFrames(): TestDefinedRawMarker[] {
  return [
    frame('FilmStrip left', 0, 10),
    frame('FilmStrip left', 10, 30),
    frame('FilmStrip left', 30, 100, { width: 1000, height: 600 }),
    frame('FilmStrip right', 5, 40),
    frame('FilmStrip right', 40, 100),
  ];
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'profiler-screenshots-'));
}

describe('ProfileQuerier screenshots', function () {
  it('lists the frames of each window, found through the marker schema', async function () {
    const { querier } = setup();
    const result = await querier.screenshotList({});

    expect(result.profileHasScreenshots).toBe(true);
    expect(
      result.windows.map(({ window, frames }) => ({
        name: window.name,
        frameCount: window.frameCount,
        size: window.size,
        frames: frames.map(({ start, duration, size }) => ({
          start,
          duration,
          size,
        })),
      }))
    ).toEqual([
      {
        name: 'FilmStrip left',
        frameCount: 3,
        size: { width: 800, height: 600 },
        frames: [
          { start: 0, duration: 10, size: { width: 800, height: 600 } },
          { start: 10, duration: 20, size: { width: 800, height: 600 } },
          { start: 30, duration: 70, size: { width: 1000, height: 600 } },
        ],
      },
      {
        name: 'FilmStrip right',
        frameCount: 2,
        size: { width: 800, height: 600 },
        frames: [
          { start: 5, duration: 35, size: { width: 800, height: 600 } },
          { start: 40, duration: 60, size: { width: 800, height: 600 } },
        ],
      },
    ]);
  });

  it('limits the listed frames per window but keeps the full count', async function () {
    const { querier } = setup();
    const result = await querier.screenshotList({}, 1);
    expect(
      result.windows.map(({ window, frames }) => [
        window.frameCount,
        frames.length,
      ])
    ).toEqual([
      [3, 1],
      [2, 1],
    ]);
  });

  it('narrows the frames to those on screen during --range', async function () {
    const { querier } = setup();
    const result = await querier.screenshotList({ range: '12ms,35ms' });
    expect(
      result.windows.map(({ window, frames }) => [
        window.name,
        frames.map((f) => f.start),
      ])
    ).toEqual([
      ['FilmStrip left', [10, 30]],
      ['FilmStrip right', [5]],
    ]);
  });

  it('applies --range inside the current zoom', async function () {
    const { querier } = setup();
    await querier.pushViewRange('0ms,20ms');
    const result = await querier.screenshotList({ range: '15ms,60ms' });
    expect(
      result.windows.map(({ frames }) => frames.map((f) => f.start))
    ).toEqual([[10], [5]]);
  });

  it('finds the frame of each window on screen --at a time', async function () {
    const { querier } = setup();
    const result = await querier.screenshotList({ at: '35ms' });
    expect(
      result.windows.map(({ window, frames }) => [
        window.name,
        frames.map((f) => f.start),
      ])
    ).toEqual([
      ['FilmStrip left', [30]],
      ['FilmStrip right', [5]],
    ]);
  });

  it('keeps the windows matching --search', async function () {
    const { querier } = setup();
    const result = await querier.screenshotList({ search: 'RIGHT' });
    expect(result.windows.map(({ window }) => window.name)).toEqual([
      'FilmStrip right',
    ]);
  });

  it('summarizes the windows with frames in the view in profile info', async function () {
    const { querier } = setup();
    await querier.pushViewRange('50ms,60ms');
    const { screenshots } = await querier.profileInfo();
    expect(
      screenshots.map(({ name, frameCount, start, end }) => ({
        name,
        frameCount,
        start,
        end,
      }))
    ).toEqual([
      { name: 'FilmStrip left', frameCount: 1, start: 30, end: 100 },
      { name: 'FilmStrip right', frameCount: 1, start: 40, end: 100 },
    ]);
  });

  describe('save', function () {
    let tempDir: string;
    beforeEach(() => {
      tempDir = makeTempDir();
    });
    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('writes the decoded image of a frame, named after its time and handle', async function () {
      const { querier } = setup();
      const { windows } = await querier.screenshotList({});
      const handle = windows[0].frames[1].markerHandle;
      const outPath = path.join(tempDir, `0.010s-${handle}.png`);

      const result = await querier.screenshotSave([handle], {}, tempDir);

      expect(fs.readFileSync(outPath)).toEqual(
        Buffer.from(PNG_BASE64, 'base64')
      );
      expect(result.windows).toEqual([
        {
          window: expect.objectContaining({ name: 'FilmStrip left' }),
          files: [
            {
              path: outPath,
              markerHandle: handle,
              start: 10,
              mimeType: 'image/png',
              bytes: Buffer.from(PNG_BASE64, 'base64').byteLength,
              size: { width: 800, height: 600 },
            },
          ],
        },
      ]);
    });

    it('writes every frame of a --range into a new directory, named by time', async function () {
      const { querier } = setup();
      const outDir = path.join(tempDir, 'frames');

      await querier.screenshotSave([], { range: '0ms,8ms' }, outDir);

      const { windows } = await querier.screenshotList({});
      const [left, right] = windows.map(({ frames }) => frames);
      expect(fs.readdirSync(outDir).sort()).toEqual([
        `0.000s-${left[0].markerHandle}.png`,
        `0.005s-${right[0].markerHandle}.png`,
      ]);
    });

    it('pads the seconds in file names so that they sort by time', async function () {
      const { querier } = setup([
        frame('FilmStrip left', 9500, 10200),
        frame('FilmStrip left', 10200, 10500),
      ]);

      await querier.screenshotSave([], { all: true }, tempDir);

      expect(
        fs
          .readdirSync(tempDir)
          .sort()
          .map((name) => name.replace(/-m-\d+/, ''))
      ).toEqual(['09.500s.png', '10.200s.png']);
    });

    it('saves a frame from the marker handle of merged threads', async function () {
      const { querier } = setup(defaultFrames(), [
        { name: 'Other', startTime: 0, endTime: 10, phase: INTERVAL },
      ]);
      const markers = await querier.threadMarkers('t-0,t-1', {
        searchString: 'FilmStrip left',
        list: true,
      });
      const handle = markers.flatMarkers![1].handle;

      const result = await querier.screenshotSave([handle], {}, tempDir);

      expect(result.windows).toEqual([
        {
          window: expect.objectContaining({
            name: 'FilmStrip left',
            threadHandle: 't-0,t-1',
          }),
          files: [
            expect.objectContaining({
              path: path.join(tempDir, `0.010s-${handle}.png`),
              markerHandle: handle,
              start: 10,
            }),
          ],
        },
      ]);
      expect(fs.readdirSync(tempDir)).toEqual([`0.010s-${handle}.png`]);
    });

    it('rejects a marker that is not a screenshot', async function () {
      const { querier } = setup();
      const markers = await querier.threadMarkers(undefined, {
        searchString: 'NotAScreenshot',
        list: true,
      });
      const handle = markers.flatMarkers![0].handle;

      await expect(
        querier.screenshotSave([handle], {}, tempDir)
      ).rejects.toThrow(`${handle} is not a screenshot`);
    });
  });
});
