/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import { processGeckoProfile } from '../../profile-logic/process-profile';
import { attemptToUpgradeProcessedProfileThroughMutation } from '../../profile-logic/processed-profile-versioning';
import { sanitizePII } from '../../profile-logic/sanitize';
import { createGeckoProfile } from '../fixtures/profiles/gecko-profile';
import {
  getProfileWithMarkers,
  getProfileFromTextSamples,
  addTabInformationToProfile,
  markTabIdsAsPrivateBrowsing,
  addMarkersToThreadWithCorrespondingSamples,
  addInnerWindowIdToStacks,
  getNetworkMarkers,
  compositorScreenshotMarkerSchema,
} from '../fixtures/profiles/processed-profile';
import { ensureExists } from '../../utils/types';
import {
  computeCombinedMarkerSchemaList,
  computeMarkerSchemaByName,
  correlateIPCMarkers,
  deriveMarkersFromRawMarkerTable,
} from '../../profile-logic/marker-data';
import {
  addPIICategoriesToMarkerSchema,
  extensionTextMarkerSchema,
} from '../../profile-logic/marker-schema';
import {
  getTimeRangeForThread,
  computeTimeColumnForRawSamplesTable,
} from '../../profile-logic/profile-data';
import {
  callTreeFromProfile,
  formatTree,
} from 'firefox-profiler/test/fixtures/utils';
import {
  base64StringToBytes,
  bytesToBase64,
} from 'firefox-profiler/utils/base64';
import { ValueSummaryReader } from 'devtools-reps';
import { StringTable } from 'firefox-profiler/utils/string-table';
import {
  finishRawJsAllocationsTableBuilder,
  getEmptyRawJsAllocationsTable,
} from 'firefox-profiler/profile-logic/data-structures';
import { FrameFlag } from 'firefox-profiler/types';
import type {
  MarkerSchemaByName,
  Profile,
  RawThread,
  RemoveProfileInformation,
} from 'firefox-profiler/types';

describe('sanitizePII', function () {
  function upgradeProfileWithoutPIIAnnotations(profile: Profile): Profile {
    profile.meta.preprocessedProfileVersion = 71;
    profile.meta.markerSchema = profile.meta.markerSchema.map((schema) => ({
      ...schema,
      fields: schema.fields.map((field) => {
        const fieldWithoutPII = { ...field };
        delete fieldWithoutPII.containsPII;
        return fieldWithoutPII;
      }),
    }));
    return ensureExists(
      attemptToUpgradeProcessedProfileThroughMutation(profile, {})
    );
  }

  function setup(
    piiConfig: Partial<RemoveProfileInformation>,
    originalProfile = processGeckoProfile(createGeckoProfile()),
    extraMarkerSchemas: MarkerSchemaByName = {}
  ) {
    const defaultsPii: RemoveProfileInformation = {
      shouldRemoveThreads: new Set(),
      shouldRemoveCounters: new Set(),
      shouldRemoveThreadsWithScreenshots: new Set(),
      shouldRemoveUrls: false,
      shouldRedactLogSecrets: false,
      shouldFilterToCommittedRange: null,
      shouldRemoveExtensions: false,
      shouldRemovePreferenceValues: false,
      shouldRemovePrivateBrowsingData: false,
      shouldRemoveArgumentValues: false,
    };

    const PIIToRemove: RemoveProfileInformation = {
      ...defaultsPii,
      ...piiConfig,
    };

    const derivedMarkerInfoForAllThreads = originalProfile.threads.map(
      (thread) => {
        const ipcCorrelations = correlateIPCMarkers(
          originalProfile.threads,
          originalProfile.shared
        );
        const timeRangeForThread = getTimeRangeForThread(
          thread,
          originalProfile.meta.interval
        );
        return deriveMarkersFromRawMarkerTable(
          thread.markers,
          originalProfile.shared.stringArray,
          thread.tid || 0,
          timeRangeForThread,
          ipcCorrelations
        );
      }
    );

    const additionalMarkerSchemas: MarkerSchemaByName = {
      FileIO: {
        name: 'FileIO',
        display: ['marker-chart', 'marker-table', 'timeline-fileio'],
        fields: [
          {
            key: 'operation',
            label: 'Operation',
            format: 'string',
          },
          {
            key: 'source',
            label: 'Source',
            format: 'string',
          },
          {
            key: 'filename',
            label: 'Filename',
            format: 'file-path',
          },
          {
            key: 'threadId',
            label: 'Thread ID',
            format: 'string',
          },
        ],
      },
      Url: {
        name: 'Url',
        tableLabel: '{marker.name} - {marker.data.url}',
        display: ['marker-chart', 'marker-table'],
        fields: [
          {
            key: 'url',
            format: 'url',
          },
        ],
      },
      HostResolver: {
        name: 'HostResolver',
        tableLabel: '{marker.name} - {marker.data.host}',
        display: ['marker-chart', 'marker-table'],
        fields: [
          {
            key: 'host',
            format: 'sanitized-string',
          },
          {
            key: 'originSuffix',
            format: 'sanitized-string',
          },
          {
            key: 'flags',
            format: 'string',
          },
        ],
      },
      CompositorScreenshot: compositorScreenshotMarkerSchema,
      ...extraMarkerSchemas,
    };
    const markerSchemaByName = computeMarkerSchemaByName(
      computeCombinedMarkerSchemaList([
        ...originalProfile.meta.markerSchema,
        ...Object.values(additionalMarkerSchemas),
      ])
    );

    // Mirror what the `getTracedValuesBuffer` selector hands to `sanitizePII`
    // in the app, instead of pretending that no thread has a buffer.
    const tracedValuesBuffers = originalProfile.threads.map((thread) =>
      thread.tracedValuesBuffer
        ? base64StringToBytes(thread.tracedValuesBuffer)
        : undefined
    );

    const sanitizedProfile = sanitizePII(
      originalProfile,
      derivedMarkerInfoForAllThreads,
      tracedValuesBuffers,
      PIIToRemove,
      markerSchemaByName
    ).profile;

    return {
      sanitizedProfile,
      originalProfile,
    };
  }

  // Mirrors what Firefox emits now: the schema declares `name` as a unique
  // string, so the payload holds a string table index.
  const uniqueStringTextSchema: MarkerSchemaByName = {
    Text: addPIICategoriesToMarkerSchema({
      name: 'Text',
      tableLabel: '{marker.name} — {marker.data.name}',
      display: ['marker-chart', 'marker-table'],
      fields: [{ key: 'name', label: 'Details', format: 'unique-string' }],
    }),
  };

  const extensionTextMarkerSchemaByName: MarkerSchemaByName = {
    ExtensionText: extensionTextMarkerSchema,
  };

  function setupWithUniqueStringTextMarkers(
    piiConfig: Partial<RemoveProfileInformation>,
    markers: Array<[string, string]>
  ) {
    const profile = getProfileWithMarkers(
      markers.map(([markerName, text]) => [
        markerName,
        0,
        1,
        { type: 'Text', name: text },
      ])
    );
    // The fixtures use their own schema, where Text holds its text inline, so
    // both the schema and the payloads are replaced here.
    profile.meta.markerSchema = [uniqueStringTextSchema.Text];
    const stringTable = StringTable.withBackingArray(
      profile.shared.stringArray
    );
    profile.threads[0].markers.data = markers.map(([, text]) => ({
      type: 'Text',
      name: stringTable.indexForString(text),
    }));

    const { sanitizedProfile } = setup(
      piiConfig,
      profile,
      uniqueStringTextSchema
    );
    const { stringArray } = sanitizedProfile.shared;
    return sanitizedProfile.threads[0].markers.data.map((data) => {
      if (!data || data.type !== 'Text') {
        throw new Error('Expected a Text marker');
      }
      if (typeof data.name !== 'number') {
        throw new Error(
          'Expected the text to be an index into the string table'
        );
      }
      return stringArray[data.name];
    });
  }

  it('should sanitize the URLs inside text markers holding a unique string', function () {
    // URLs are removed from the whole string table, so nothing else is needed.
    expect(
      setupWithUniqueStringTextMarkers({ shouldRemoveUrls: true }, [
        [
          'Text marker',
          'onBeforeRequest https://profiler.firefox.com/ by extension',
        ],
      ])
    ).toEqual(['onBeforeRequest https://<URL> by extension']);
  });

  it('should not alter other references to a sanitized unique string', function () {
    const extensionId = 'formautofill@mozilla.org';
    const profile = getProfileWithMarkers([
      [
        'ExtensionParent',
        0,
        1,
        {
          type: 'ExtensionText',
          name: 'api_call: runtime.onUpdateAvailable.addListener',
          extensionId,
        },
      ],
      ['SomeOtherMarker', 0, 1, { type: 'Text', name: extensionId }],
    ]);
    const markerSchemaByName: MarkerSchemaByName = {
      ExtensionText: {
        name: 'ExtensionText',
        display: ['marker-chart', 'marker-table'],
        fields: [
          {
            key: 'extensionId',
            format: 'unique-string',
            containsPII: ['extension-id'],
          },
        ],
      },
      Text: uniqueStringTextSchema.Text,
    };
    profile.meta.markerSchema = Object.values(markerSchemaByName);
    const stringTable = StringTable.withBackingArray(
      profile.shared.stringArray
    );
    const extensionIdIndex = stringTable.indexForString(extensionId);
    profile.threads[0].markers.data = [
      {
        type: 'ExtensionText',
        name: 'api_call: runtime.onUpdateAvailable.addListener',
        extensionId: extensionIdIndex,
      } as any,
      { type: 'Text', name: extensionIdIndex },
    ];

    const { sanitizedProfile } = setup(
      { shouldRemoveExtensions: true },
      profile,
      markerSchemaByName
    );

    const { stringArray } = sanitizedProfile.shared;
    const [sanitized, untouched] = sanitizedProfile.threads[0].markers.data;
    expect((sanitized as any).extensionId).toBeUndefined();
    expect(stringArray[(untouched as any).name]).toBe(extensionId);
  });

  it('should sanitize the threads if they are provided', function () {
    const { originalProfile, sanitizedProfile } = setup({
      shouldRemoveThreads: new Set([0, 2]),
    });
    // There are 3 threads in the beginning.
    expect(originalProfile.threads.length).toEqual(3);
    // First and last threads are removed and now there are only 1 thread.
    expect(sanitizedProfile.threads.length).toEqual(1);
  });

  it('should sanitize counters if they are provided', function () {
    const { originalProfile, sanitizedProfile } = setup({
      shouldRemoveCounters: new Set([0]),
    });

    expect(ensureExists(originalProfile.counters).length).toEqual(1);
    // The counter should be deleted now.
    expect(ensureExists(sanitizedProfile.counters).length).toEqual(0);
  });

  it('should not sanitize counters if shouldRemoveCounters is not provided', function () {
    const { originalProfile, sanitizedProfile } = setup({});

    expect(ensureExists(originalProfile.counters).length).toEqual(1);
    // The counter should still be there.
    expect(ensureExists(sanitizedProfile.counters).length).toEqual(1);
  });

  it('should sanitize counters if its thread is deleted', function () {
    const { originalProfile, sanitizedProfile } = setup({
      shouldRemoveThreads: new Set([0]),
    });

    if (ensureExists(originalProfile.counters)[0].mainThreadIndex !== 0) {
      throw new Error(
        'This test assumes the the counters mainThreadIndex is 0'
      );
    }

    expect(ensureExists(originalProfile.counters).length).toEqual(1);
    // The counter was for the first thread, it should be deleted now.
    expect(ensureExists(sanitizedProfile.counters).length).toEqual(0);
  });

  it('should not sanitize counters if its thread is not deleted', function () {
    const { originalProfile, sanitizedProfile } = setup({
      shouldRemoveThreads: new Set([1, 2]),
    });

    if (ensureExists(originalProfile.counters)[0].mainThreadIndex !== 0) {
      throw new Error(
        'This test assumes the the counters mainThreadIndex is 0'
      );
    }

    expect(ensureExists(originalProfile.counters).length).toEqual(1);
    // The counter was for the first thread, it should not be deleted now.
    expect(ensureExists(sanitizedProfile.counters).length).toEqual(1);
  });

  it('should sanitize the counter range if range is filtered', function () {
    const originalProfile = processGeckoProfile(createGeckoProfile());
    const timeRangeForThread = getTimeRangeForThread(
      originalProfile.threads[0],
      originalProfile.meta.interval
    );
    // Make sure that the original time range is 0-7.
    expect(timeRangeForThread).toEqual({ start: 0, end: 7 });
    const sanitizedRange = { start: 3, end: 5 };
    const { sanitizedProfile } = setup(
      {
        shouldFilterToCommittedRange: sanitizedRange,
      },
      originalProfile
    );

    if (ensureExists(originalProfile.counters)[0].mainThreadIndex !== 0) {
      throw new Error(
        'This test assumes the the counters mainThreadIndex is 0'
      );
    }

    // Make sure the meta data contains the new profile range
    expect(sanitizedProfile.meta.profilingStartTime).toEqual(
      sanitizedRange.start
    );
    expect(sanitizedProfile.meta.profilingEndTime).toEqual(sanitizedRange.end);

    // Make sure that we still have the same number of counters.
    expect(ensureExists(originalProfile.counters).length).toEqual(1);
    expect(ensureExists(sanitizedProfile.counters).length).toEqual(1);
    const counterSamples = ensureExists(sanitizedProfile.counters)[0].samples;

    // Make sure that all the table fields are consistent.
    const counterSampleTimes =
      computeTimeColumnForRawSamplesTable(counterSamples);
    expect(counterSampleTimes).toHaveLength(counterSamples.length);
    expect(counterSamples.count).toHaveLength(counterSamples.length);
    expect(counterSamples.number).toHaveLength(counterSamples.length);

    // Make sure that all the samples are between the sanitized time range.
    for (
      let sampleIndex = 0;
      sampleIndex < counterSamples.length;
      sampleIndex++
    ) {
      // We are using inclusive range, so we need to add 1 and subtract 1 to the
      // start and end ranges.
      expect(counterSampleTimes[sampleIndex]).toBeGreaterThanOrEqual(
        sanitizedRange.start - 1
      );
      expect(counterSampleTimes[sampleIndex]).toBeLessThanOrEqual(
        sanitizedRange.end + 1
      );
    }
  });

  it('should remove threads starting after the range if range is filtered', function () {
    const originalProfile = processGeckoProfile(createGeckoProfile());
    const timeRangeForFirstThread = getTimeRangeForThread(
      originalProfile.threads[0],
      originalProfile.meta.interval
    );

    // Make sure that the original time range is 0-7.
    expect(timeRangeForFirstThread).toEqual({ start: 0, end: 7 });

    const { sanitizedProfile } = setup(
      {
        shouldFilterToCommittedRange: timeRangeForFirstThread,
      },
      originalProfile
    );

    function isInTimeRange(thread: RawThread) {
      return (
        thread.registerTime < timeRangeForFirstThread.end &&
        (!thread.unregisterTime ||
          thread.unregisterTime > timeRangeForFirstThread.start)
      );
    }
    const expectedThreadCount =
      originalProfile.threads.filter(isInTimeRange).length;
    expect(expectedThreadCount).toEqual(2);
    expect(sanitizedProfile.threads.length).toEqual(expectedThreadCount);
    expect(sanitizedProfile.threads.every(isInTimeRange)).toBeTruthy();
  });

  it('should remove threads ending before the range if range is filtered', function () {
    const originalProfile = processGeckoProfile(createGeckoProfile());
    const timeRangeForLastThread = getTimeRangeForThread(
      originalProfile.threads[2],
      originalProfile.meta.interval
    );

    // Make sure that the original time range is 0-7.
    expect(timeRangeForLastThread).toEqual({ start: 1000, end: 1007 });

    const { sanitizedProfile } = setup(
      {
        shouldFilterToCommittedRange: timeRangeForLastThread,
      },
      originalProfile
    );

    function isInTimeRange(thread: RawThread) {
      return (
        thread.registerTime < timeRangeForLastThread.end &&
        (!thread.unregisterTime ||
          thread.unregisterTime > timeRangeForLastThread.start)
      );
    }
    const expectedThreadCount =
      originalProfile.threads.filter(isInTimeRange).length;
    expect(expectedThreadCount).toEqual(1);
    expect(sanitizedProfile.threads.length).toEqual(expectedThreadCount);
    expect(sanitizedProfile.threads.every(isInTimeRange)).toBeTruthy();
  });

  it('should keep empty threads that were already empty', function () {
    const originalProfile = processGeckoProfile(createGeckoProfile());

    // Remove all the markers and samples from one thread of the original profile.
    const { markers, samples } = originalProfile.threads[1];
    markers.data = [];
    markers.name = [];
    markers.startTime = [];
    markers.endTime = [];
    markers.phase = [];
    markers.category = [];
    markers.length = 0;
    samples.stack = [];
    samples.time = [];
    samples.threadCPUDelta = [];
    samples.eventDelay = [];
    samples.length = 0;

    const { sanitizedProfile } = setup(
      {
        shouldRemoveUrls: true,
      },
      originalProfile
    );

    // Verify that the empty thread has not been sanitized out.
    expect(sanitizedProfile.threads.length).toEqual(
      originalProfile.threads.length
    );
  });

  it('should sanitize profiler overhead if its thread is deleted', function () {
    const { originalProfile, sanitizedProfile } = setup({
      shouldRemoveThreads: new Set([0]),
    });
    expect(ensureExists(originalProfile.profilerOverhead).length).toEqual(1);
    // The counter was for the first thread, it should be deleted now.
    expect(ensureExists(sanitizedProfile.profilerOverhead).length).toEqual(0);
  });

  it('should not sanitize profiler overhead if its thread is not deleted', function () {
    const { originalProfile, sanitizedProfile } = setup({
      shouldRemoveThreads: new Set([1, 2]),
    });

    expect(ensureExists(originalProfile.profilerOverhead).length).toEqual(1);
    expect(ensureExists(sanitizedProfile.profilerOverhead).length).toEqual(1);
  });

  it('should sanitize the screenshots if they are provided', function () {
    const { originalProfile, sanitizedProfile } = setup({
      shouldRemoveThreadsWithScreenshots: new Set([0, 1, 2]),
    });

    // Checking if we have screenshot markers just in case.
    {
      let screenshotMarkerFound = false;
      for (const thread of originalProfile.threads) {
        for (const data of thread.markers.data) {
          if (data && data.type === 'CompositorScreenshot') {
            screenshotMarkerFound = true;
            break;
          }
        }
      }
      expect(screenshotMarkerFound).toEqual(true);
    }

    {
      let screenshotMarkerFound = false;
      for (const thread of sanitizedProfile.threads) {
        for (const data of thread.markers.data) {
          if (data && data.type === 'CompositorScreenshot') {
            screenshotMarkerFound = true;
            break;
          }
        }
      }
      expect(screenshotMarkerFound).toEqual(false);
    }
  });

  it('should sanitize the screenshots of any marker type shown in a screenshot track', function () {
    const profile = getProfileWithMarkers([
      ['MyScreenshot', 0, 1, { type: 'MyScreenshot', url: 0 } as any],
      ['Other', 0, 1],
    ]);
    const { sanitizedProfile } = setup(
      { shouldRemoveThreadsWithScreenshots: new Set([0]) },
      profile,
      {
        MyScreenshot: {
          name: 'MyScreenshot',
          display: ['marker-chart', 'timeline-screenshots'],
          fields: [],
        },
      }
    );

    const { markers } = sanitizedProfile.threads[0];
    expect(markers.length).toBe(1);
    expect(sanitizedProfile.shared.stringArray[markers.name[0]]).toBe('Other');
  });

  it('should sanitize the pages information', function () {
    const { originalProfile, sanitizedProfile } = setup({
      shouldRemoveUrls: true,
    });

    // Checking to make sure that we have a http{,s} URI in the pages array.
    const pageUrl = ensureExists(originalProfile.pages).find((page) =>
      page.url.includes('http')
    );
    if (pageUrl === undefined) {
      throw new Error(
        "There should be an http URL in the 'pages' array in this profile."
      );
    }

    for (const page of ensureExists(sanitizedProfile.pages)) {
      expect(page.url.includes(pageUrl.url)).toBe(false);
    }
  });

  it('should keep the chrome URIs inside the pages array', function () {
    const { originalProfile, sanitizedProfile } = setup({
      shouldRemoveUrls: true,
    });

    // Checking to make sure that we have a chrome URI in the pages array.
    const chromePageUrl = ensureExists(originalProfile.pages).find((page) =>
      page.url.includes('chrome://')
    );
    if (chromePageUrl === undefined) {
      throw new Error(
        "There should be a chrome URL in the 'pages' array in this profile."
      );
    }

    let includesChromeUrl = false;
    for (const page of ensureExists(sanitizedProfile.pages)) {
      if (page.url.includes(chromePageUrl.url)) {
        includesChromeUrl = true;
        break;
      }
    }
    expect(includesChromeUrl).toBe(true);
  });

  it('should sanitize the favicons in the pages information', function () {
    const profile = processGeckoProfile(createGeckoProfile());
    // Add some favicons to check later
    ensureExists(profile.pages)[1].favicon =
      'data:image/png;base64,mock-base64-image-data';

    const { originalProfile, sanitizedProfile } = setup(
      { shouldRemoveUrls: true },
      profile
    );

    // Checking to make sure that we have favicons in the original profile pages array.
    const pageUrl = ensureExists(originalProfile.pages).find(
      (page) => page.favicon
    );
    if (pageUrl === undefined) {
      throw new Error(
        "There should be a favicon in the 'pages' array in this profile."
      );
    }

    for (const page of ensureExists(sanitizedProfile.pages)) {
      expect(page.favicon).toBe(null);
    }
  });

  it('should sanitize all the URLs inside network markers', function () {
    const originalProfile = getProfileWithMarkers(
      getNetworkMarkers({
        uri: 'https://example.com',
        payload: { RedirectURI: 'https://redirect.example.com' },
      })
    );
    const originalMarkerData = originalProfile.threads[0].markers.data;
    const { sanitizedProfile } = setup(
      { shouldRemoveUrls: true },
      originalProfile
    );

    const markers = sanitizedProfile.threads[0].markers;
    expect(markers.data[0]).toEqual({
      ...originalMarkerData[0],
      URI: 'https://<URL>',
    });
    expect(markers.data[1]).toEqual({
      ...originalMarkerData[1],
      URI: 'https://<URL>',
      RedirectURI: 'https://<URL>',
    });
    expect(
      markers.name.map((name) => sanitizedProfile.shared.stringArray[name])
    ).toEqual(['Load 0: https://<URL>', 'Load 0: https://<URL>']);
  });

  it('should sanitize URLs after upgrading an extension text marker', function () {
    const unsanitizedNameField =
      'onBeforeRequest https://profiler.firefox.com/ by extension';
    const originalProfile = getProfileWithMarkers([
      [
        'Extension Suspend',
        0,
        1,
        {
          type: 'Text',
          name: unsanitizedNameField,
        },
      ],
    ]);
    upgradeProfileWithoutPIIAnnotations(originalProfile);
    const { sanitizedProfile } = setup(
      {
        shouldRemoveUrls: true,
      },
      originalProfile
    );

    const marker = sanitizedProfile.threads[0].markers.data[0];
    if (!marker || marker.type !== 'ExtensionText') {
      throw new Error('Expected an ExtensionText marker');
    }
    expect(marker).toEqual({
      type: 'ExtensionText',
      name: 'onBeforeRequest https://<URL>',
      extensionId: 'extension',
    });
  });

  it('masks known credential headers and bearer tokens in legacy log messages', function () {
    const message = [
      'Request started',
      'Authorization: Basic TEST_auth',
      'proxy-authorization: Bearer TEST_proxy',
      'Cookie: theme=dark; session=TEST_cookie',
      'Set-Cookie: session=TEST_response; HttpOnly',
      'Found Bearer TEST_bare during processing',
      'Request finished',
    ].join('\r\n');
    const payload = { type: 'Log', module: 'nsHttp', name: message } as const;
    const profile = getProfileWithMarkers([['Log', 0, 1, payload]]);
    const { sanitizedProfile } = setup(
      { shouldRedactLogSecrets: true },
      profile
    );

    expect(sanitizedProfile.threads[0].markers.data[0]).toEqual({
      ...payload,
      name: [
        'Request started',
        'Authorization: <redacted>',
        'proxy-authorization: <redacted>',
        'Cookie: <redacted>',
        'Set-Cookie: <redacted>',
        'Found Bearer <redacted> during processing',
        'Request finished',
      ].join('\r\n'),
    });
    expect(profile.threads[0].markers.data[0]).toEqual(payload);
  });

  it('masks quoted credential header values without changing other JSON fields', function () {
    const headers = {
      Authorization: 'Basic TEST_auth',
      'proxy-authorization': 'Basic TEST_proxy',
      Cookie: 'session="TEST_cookie"; path=\\docs',
      'Set-Cookie': 'session=TEST_response',
      'X-Cookie': 'not a credential header',
      status: 200,
    };
    const profile = getProfileWithMarkers([
      [
        'Log',
        0,
        1,
        {
          type: 'Log',
          module: 'nsHttp',
          name: JSON.stringify(headers, null, 2),
        },
      ],
    ]);
    const { sanitizedProfile } = setup(
      { shouldRedactLogSecrets: true },
      profile
    );

    expect(sanitizedProfile.threads[0].markers.data[0]).toEqual({
      type: 'Log',
      module: 'nsHttp',
      name: JSON.stringify(
        {
          ...headers,
          Authorization: '<redacted>',
          'proxy-authorization': '<redacted>',
          Cookie: '<redacted>',
          'Set-Cookie': '<redacted>',
        },
        null,
        2
      ),
    });
  });

  it.each(['\r\n', '\n'])(
    'masks folded credential header values with line ending %j',
    function (eol) {
      const name = [
        'Cookie: theme=dark;',
        ' session=TEST_cookie;',
        '\tother=TEST_other',
        'Authorization:',
        '\tBasic TEST_auth',
        'X-Note: keep this',
      ].join(eol);
      const profile = getProfileWithMarkers([
        ['Log', 0, 1, { type: 'Log', module: 'nsHttp', name }],
      ]);
      const { sanitizedProfile } = setup(
        { shouldRedactLogSecrets: true },
        profile
      );

      expect(sanitizedProfile.threads[0].markers.data[0]).toEqual({
        type: 'Log',
        module: 'nsHttp',
        name: [
          'Cookie: <redacted>',
          'Authorization:<redacted>',
          'X-Note: keep this',
        ].join(eol),
      });
    }
  );

  it('masks credentials in both name and message on a single Log payload', function () {
    const payload = {
      type: 'Log',
      module: 'nsHttp',
      name: 'Cookie: session=TEST_cookie',
      message: 'Authorization: Basic TEST_auth',
    } as const;
    const profile = getProfileWithMarkers([
      ['Log', 0, 1, { type: 'Log', module: 'nsHttp', name: '' }],
    ]);
    profile.meta.markerSchema = [
      {
        name: 'Log',
        display: ['marker-table'],
        fields: [{ key: 'message', format: 'string' }],
      },
    ];
    profile.threads[0].markers.data[0] = payload;
    const { sanitizedProfile } = setup(
      { shouldRedactLogSecrets: true },
      profile
    );

    expect(sanitizedProfile.threads[0].markers.data[0]).toEqual({
      ...payload,
      name: 'Cookie: <redacted>',
      message: 'Authorization: <redacted>',
    });
    expect(profile.threads[0].markers.data[0]).toEqual(payload);
  });

  it('preserves ordinary log messages and unrelated marker text', function () {
    const profile = getProfileWithMarkers([
      [
        'Log',
        0,
        1,
        { type: 'Log', module: 'nsHttp', name: 'Request finished' },
      ],
      [
        'Text',
        1,
        2,
        { type: 'Text', name: 'Cookie: a label outside a Log marker' },
      ],
    ]);
    const { sanitizedProfile } = setup(
      { shouldRedactLogSecrets: true },
      profile
    );

    expect(sanitizedProfile.threads[0].markers.data).toEqual(
      profile.threads[0].markers.data
    );
  });

  it.each(['string', 'unique-string'] as const)(
    'masks credentials in a modern Log message stored as %s',
    function (format) {
      const profile = getProfileWithMarkers([
        ['nsHttp', 0, 1, { type: 'Log', module: 'nsHttp', name: '' }],
      ]);
      profile.meta.markerSchema = [
        {
          name: 'Log',
          display: ['marker-table'],
          fields: [
            { key: 'level', format: 'unique-string' },
            { key: 'message', format },
          ],
        },
      ];
      const message = 'Cookie: session=TEST_modern';
      const stringTable = StringTable.withBackingArray(
        profile.shared.stringArray
      );
      profile.threads[0].markers.data[0] = {
        type: 'Log',
        level: stringTable.indexForString('Debug'),
        message:
          format === 'string' ? message : stringTable.indexForString(message),
      };

      const { sanitizedProfile } = setup(
        { shouldRedactLogSecrets: true },
        profile
      );
      const marker = sanitizedProfile.threads[0].markers.data[0];
      if (!marker || marker.type !== 'Log' || !('message' in marker)) {
        throw new Error('Expected a modern Log marker');
      }
      expect(
        typeof marker.message === 'number'
          ? sanitizedProfile.shared.stringArray[marker.message]
          : marker.message
      ).toBe('Cookie: <redacted>');
      expect(JSON.stringify(sanitizedProfile)).not.toContain('TEST_modern');
      expect(JSON.stringify(profile)).toContain('TEST_modern');
    }
  );

  it('should sanitize all the URLs inside string table', function () {
    const { sanitizedProfile } = setup({
      shouldRemoveUrls: true,
    });

    const stringArray = sanitizedProfile.shared.stringArray;
    for (const string of stringArray) {
      // We are keeping the http(s) and removing the rest.
      // That's why we can't test it with `includes('http')`.
      // Tested `.com` here since all of the test urls have .com in it
      expect(string.includes('.com')).toBe(false);
    }
  });

  it('should sanitize extensions', function () {
    const { originalProfile, sanitizedProfile } = setup({
      shouldRemoveExtensions: true,
    });
    {
      const extensions = ensureExists(originalProfile.meta.extensions);
      expect(extensions.length).toEqual(3);
      expect(extensions.id.length).toEqual(3);
      expect(extensions.name.length).toEqual(3);
      expect(extensions.baseURL.length).toEqual(3);
    }
    {
      const extensions = ensureExists(sanitizedProfile.meta.extensions);
      expect(extensions.length).toEqual(0);
      expect(extensions.id.length).toEqual(0);
      expect(extensions.name.length).toEqual(0);
      expect(extensions.baseURL.length).toEqual(0);
    }
  });

  it('should sanitize PII inside structured extension markers', function () {
    const { sanitizedProfile } = setup(
      {
        shouldRemoveExtensions: true,
        shouldRemoveUrls: true,
      },
      getProfileWithMarkers([
        [
          'ExtensionParent',
          0,
          1,
          {
            type: 'ExtensionText',
            name: 'api_call: tabs.open https://example.com/',
            extensionId: 'formautofill@mozilla.org',
          },
        ],
        [
          'ExtensionChild',
          0,
          1,
          {
            type: 'ExtensionText',
            name: 'api_call: tabs.open https://example.com/',
            extensionId: 'formautofill@mozilla.org',
          },
        ],
      ]),
      extensionTextMarkerSchemaByName
    );

    const markers = sanitizedProfile.threads[0].markers;
    for (const marker of [markers.data[0], markers.data[1]]) {
      if (!marker || marker.type !== 'ExtensionText') {
        throw new Error('Expected an extension marker');
      }
      expect(marker).toEqual({
        type: 'ExtensionText',
        name: 'api_call: tabs.open https://<URL>',
      });
    }
  });

  it('should sanitize both URLs and extension ids inside Extension Suspend markers', function () {
    const { sanitizedProfile } = setup(
      {
        shouldRemoveUrls: true,
        shouldRemoveExtensions: true,
      },
      getProfileWithMarkers([
        [
          'Extension Suspend',
          0,
          1,
          {
            type: 'ExtensionText',
            name: 'onBeforeRequest https://profiler.firefox.com/',
            extensionId: 'extension',
          },
        ],
      ]),
      extensionTextMarkerSchemaByName
    );

    const marker = sanitizedProfile.threads[0].markers.data[0];
    if (!marker || marker.type !== 'ExtensionText') {
      throw new Error('Expected an ExtensionText marker');
    }
    expect(marker).toEqual({
      type: 'ExtensionText',
      name: 'onBeforeRequest https://<URL>',
    });
  });

  it('should not sanitize all the preference values inside preference read markers', function () {
    const { sanitizedProfile } = setup(
      {
        shouldRemovePreferenceValues: false,
      },
      getProfileWithMarkers([
        [
          'PreferenceRead',
          0,
          1,
          {
            type: 'PreferenceRead',
            prefAccessTime: 0,
            prefName: 'preferenceName',
            prefKind: 'preferenceKind',
            prefType: 'preferenceType',
            prefValue: 'preferenceValue',
          },
        ],
      ])
    );

    expect(sanitizedProfile.threads.length).toEqual(1);

    const thread = sanitizedProfile.threads[0];
    expect(thread.markers.length).toEqual(1);

    const marker = thread.markers.data[0];
    // All the conditions have to be checked to satisfy the type checker.
    expect(
      marker &&
        marker.type &&
        marker.type === 'PreferenceRead' &&
        marker.prefValue === 'preferenceValue'
    ).toBeTruthy();
  });

  it('should sanitize preference values after upgrading an old processed profile', function () {
    const preferenceMarker = {
      type: 'PreferenceRead' as const,
      prefAccessTime: 0,
      prefName: 'preferenceName',
      prefKind: 'preferenceKind',
      prefType: 'preferenceType',
      prefValue: 'preferenceValue',
    };
    const originalProfile = getProfileWithMarkers([
      ['PreferenceRead', 0, 1, preferenceMarker],
    ]);
    upgradeProfileWithoutPIIAnnotations(originalProfile);
    const { sanitizedProfile } = setup(
      {
        shouldRemovePreferenceValues: true,
        shouldRemoveUrls: true,
      },
      originalProfile
    );

    expect(sanitizedProfile.threads.length).toEqual(1);

    const thread = sanitizedProfile.threads[0];
    expect(thread.markers.length).toEqual(1);

    expect(thread.markers.data[0]).toEqual({
      ...preferenceMarker,
      prefValue: '',
    });
  });

  it('should not push any null values to marker values by mistake while filtering', function () {
    const { sanitizedProfile } = setup({
      shouldRemoveThreadsWithScreenshots: new Set([0, 1, 2]),
    });

    for (const thread of sanitizedProfile.threads) {
      const markersTable = thread.markers;
      for (let i = 0; i < markersTable.length; i++) {
        // `toBeTruthy` doesn't work here because there are marker categories with `0` value.
        // expect.anything() means anything other than null or undefined.
        expect(markersTable.name[i]).toEqual(expect.anything());
        expect(markersTable.phase[i]).toEqual(expect.anything());
        expect(markersTable.data[i]).toEqual(expect.anything());
        expect(markersTable.category[i]).toEqual(expect.anything());
        // Do not perform this check on startTime or endTime as these may be null.

        expect(markersTable.name).toHaveLength(markersTable.length);
        expect(markersTable.phase).toHaveLength(markersTable.length);
        expect(markersTable.data).toHaveLength(markersTable.length);
        expect(markersTable.category).toHaveLength(markersTable.length);
        expect(markersTable.startTime).toHaveLength(markersTable.length);
        expect(markersTable.endTime).toHaveLength(markersTable.length);
      }
    }
  });

  it('should sanitize the FileIO marker paths', function () {
    const marker1File = 'permissions.sqlite-journal';
    const marker2File = 'CustomizableUI.jsm';
    const { sanitizedProfile } = setup(
      {
        shouldRemoveUrls: true,
      },
      getProfileWithMarkers([
        [
          'FileIO',
          1,
          2,
          {
            type: 'FileIO',
            source: 'PoisonIOInterposer',
            filename:
              '/Users/username/Library/Application Support/Firefox/Profiles/profile-id.default/' +
              marker1File,
            operation: 'create/open',
            cause: {
              tid: 1112,
              time: 1.0,
              stack: null,
            },
          },
        ],
        [
          'FileIO',
          3,
          4,
          {
            type: 'FileIO',
            source: 'PoisonIOInterposer',
            filename:
              'C:\\Users\\username\\mozilla-central\\obj-mc-dbg\\dist\\bin\\browser\\modules\\' +
              marker2File,
            operation: 'create/open',
            cause: {
              tid: 1113,
              time: 1.0,
              stack: null,
            },
          },
        ],
        [
          'FileIO',
          5,
          6,
          {
            type: 'FileIO',
            source: 'PoisonIOInterposer',
            operation: 'fsync',
          },
        ],
      ])
    );
    expect(sanitizedProfile.threads.length).toEqual(1);
    const thread = sanitizedProfile.threads[0];
    expect(thread.markers.length).toEqual(3);

    const marker1 = thread.markers.data[0];
    const marker2 = thread.markers.data[1];
    // Note: the 3rd marker has no filename property, to check that we know how
    // to handle this case, but otherwise we do no check on it.

    // Marker filename fields should be there in the 2 first markers.
    if (
      !marker1 ||
      !('filename' in marker1) ||
      !marker1.filename ||
      !marker2 ||
      !('filename' in marker2) ||
      !marker2.filename
    ) {
      throw new Error('Failed to find filename property in the payload');
    }

    // Now check the filename fields and make sure they are sanitized.
    expect(marker1.filename).toBe('<PATH>/' + marker1File);
    expect(marker2.filename).toBe('<PATH>\\' + marker2File);
  });

  it('should sanitize the URL properties in markers', function () {
    const { sanitizedProfile } = setup(
      {
        shouldRemoveUrls: true,
      },
      getProfileWithMarkers([
        [
          'SpeculativeConnect',
          1,
          2,
          {
            type: 'Url',
            url: 'https://img-getpocket.cdn.mozilla.net',
          },
        ],
      ])
    );
    expect(sanitizedProfile.threads.length).toEqual(1);
    const thread = sanitizedProfile.threads[0];
    expect(thread.markers.length).toEqual(1);

    const marker = thread.markers.data[0];

    // The url fields should still be there
    if (!marker || !('url' in marker) || !marker.url) {
      throw new Error('Failed to find url property in the payload');
    }

    // Now check the url fields and make sure they are sanitized.
    expect(marker.url).toBe('https://<URL>');
  });

  it('should sanitize the sanitized-string markers', function () {
    const { sanitizedProfile } = setup(
      {
        shouldRemoveUrls: true,
      },
      getProfileWithMarkers([
        [
          'nsHostResolver::ResolveHost',
          0,
          1,
          {
            type: 'HostResolver',
            host: 'domain.name',
            originSuffix: '^other.domain',
            flags: '0xf00ba4',
          },
        ],
      ])
    );
    expect(sanitizedProfile.threads.length).toEqual(1);
    const thread = sanitizedProfile.threads[0];
    expect(thread.markers.length).toEqual(1);

    const marker = thread.markers.data[0];

    // The host fields should still be there
    if (!marker || !('host' in marker) || !marker.host) {
      throw new Error('Failed to find host property in the payload');
    }

    // Now check the host fields and make sure they are sanitized.
    expect(marker.host).toBe('<sanitized>');
    expect(marker.originSuffix).toBe('<sanitized>');
    expect(marker.flags).toBe('0xf00ba4');
  });

  it('should sanitize traced argument values', function () {
    const { originalProfile, sanitizedProfile } = setup({});
    expect(
      originalProfile.threads.filter((t) => t.tracedValuesBuffer).length
    ).toBeGreaterThan(0);
    expect(
      originalProfile.threads.filter((t) => t.tracedValuesBuffer).length
    ).toBeGreaterThan(0);
    expect(
      sanitizedProfile.threads.filter((t) => t.tracedValuesBuffer).length
    ).toBe(0);
    expect(
      sanitizedProfile.threads.filter((t) => t.tracedObjectShapes).length
    ).toBe(0);
  });

  describe('traced argument values', function () {
    // A real values buffer recorded by the JS execution tracer. It holds two
    // entries: a MouseEvent object summary whose data starts at byte offset 6,
    // and the number 0 whose data starts at byte offset 24.
    const TRACED_VALUES_BUFFER = 'AgAAABIAAQAAAAwHAAAAAAYAAAABAAcAAQAAABE=';
    const TRACED_OBJECT_SHAPES = [['MouseEvent']];
    const MOUSE_EVENT_ENTRY = 6;
    const NUMBER_ENTRY = 24;

    function setupTracerProfile(piiConfig: Partial<RemoveProfileInformation>) {
      // Four samples, at times 0, 1, 2 and 3.
      const { profile } = getProfileFromTextSamples('A  B  C  D');
      const [thread] = profile.threads;
      thread.tracedValuesBuffer = TRACED_VALUES_BUFFER;
      thread.tracedObjectShapes = TRACED_OBJECT_SHAPES;
      thread.samples.argumentValues = [
        null,
        MOUSE_EVENT_ENTRY,
        NUMBER_ENTRY,
        null,
      ];
      return setup(piiConfig, profile);
    }

    // Decodes the arguments recorded for a single sample, going through the
    // thread's own index so that a buffer rewrite has to keep them in sync.
    function readArgumentsForSample(thread: RawThread, sampleIndex: number) {
      const argumentValues = ensureExists(thread.samples.argumentValues);
      return ValueSummaryReader.getArgumentSummaries(
        base64StringToBytes(ensureExists(thread.tracedValuesBuffer)),
        TRACED_OBJECT_SHAPES,
        ensureExists(argumentValues[sampleIndex])
      );
    }

    // Walks the entry size headers to enumerate every entry a buffer still
    // holds. This lets us assert on the data that actually ships, rather than
    // only on the indices that happen to point into it.
    function readAllEntries(base64Buffer: string) {
      const buffer = base64StringToBytes(base64Buffer);
      const view = new DataView(buffer);
      const entries = [];
      // Skip the 4-byte version header.
      let offset = 4;
      while (offset + 2 <= buffer.byteLength) {
        const entrySize = view.getUint16(offset, true);
        if (entrySize === 0) {
          break;
        }
        entries.push(
          ValueSummaryReader.getArgumentSummaries(
            buffer,
            TRACED_OBJECT_SHAPES,
            offset + 2
          )
        );
        offset += entrySize;
      }
      return entries;
    }

    it('keeps the argument values when the user includes them', function () {
      const { sanitizedProfile } = setupTracerProfile({
        shouldRemoveArgumentValues: false,
      });
      const [thread] = sanitizedProfile.threads;

      expect(thread.tracedObjectShapes).toEqual(TRACED_OBJECT_SHAPES);
      expect(thread.tracedValuesBuffer).toBeDefined();

      // Both entries still decode to the values they started with.
      expect(readArgumentsForSample(thread, 1)).toEqual([
        expect.objectContaining({ type: 'object', class: 'MouseEvent' }),
      ]);
      expect(readArgumentsForSample(thread, 2)).toEqual([0]);
    });

    it('removes the argument values when the user excludes them', function () {
      const { sanitizedProfile } = setupTracerProfile({
        shouldRemoveArgumentValues: true,
      });
      const [thread] = sanitizedProfile.threads;

      expect(thread.tracedValuesBuffer).toBeUndefined();
      expect(thread.tracedObjectShapes).toBeUndefined();
      // The indices have to go as well, otherwise they dangle into a buffer
      // that is no longer part of the profile.
      expect(thread.samples.argumentValues).toBeUndefined();
    });

    it('does not mutate the original thread while removing argument values', function () {
      const { originalProfile } = setupTracerProfile({
        shouldRemoveArgumentValues: true,
      });
      expect(originalProfile.threads[0].samples.argumentValues).toEqual([
        null,
        MOUSE_EVENT_ENTRY,
        NUMBER_ENTRY,
        null,
      ]);
    });

    it('drops the argument values from outside the committed range', function () {
      // The buffer starts out holding both entries.
      expect(readAllEntries(TRACED_VALUES_BUFFER)).toHaveLength(2);

      // Samples sit at 0, 1, 2 and 3, so this keeps the last two. That drops
      // sample 1, which is the only sample referencing the MouseEvent entry.
      const { sanitizedProfile } = setupTracerProfile({
        shouldRemoveArgumentValues: false,
        shouldFilterToCommittedRange: { start: 2, end: 4 },
      });
      const [thread] = sanitizedProfile.threads;

      expect(thread.samples.length).toBe(2);
      // The surviving entry moved within the buffer, and its index moved with
      // it, so it still decodes to the same value.
      expect(readArgumentsForSample(thread, 0)).toEqual([0]);
      expect(ensureExists(thread.samples.argumentValues)[1]).toBe(null);

      // The MouseEvent data is gone from the exported buffer altogether, not
      // just left unreferenced in it.
      expect(readAllEntries(ensureExists(thread.tracedValuesBuffer))).toEqual([
        [0],
      ]);
    });

    it('drops the argument values of private browsing samples', function () {
      const {
        profile,
        funcNamesDictPerThread: [{ A, Cjs, Djs }],
      } = getProfileFromTextSamples(`
        A    A
        Cjs  Djs
      `);

      const {
        firstTabTabID: privateTabTabID,
        firstTabInnerWindowIDs: privateTabInnerWindowIDs,
        secondTabInnerWindowIDs: nonPrivateTabInnerWindowIDs,
      } = addTabInformationToProfile(profile);
      markTabIdsAsPrivateBrowsing(profile, [privateTabTabID]);
      addInnerWindowIdToStacks(profile.shared, profile.threads[0], [
        {
          innerWindowID: nonPrivateTabInnerWindowIDs[0],
          callNodes: [[A, Cjs]],
        },
        {
          innerWindowID: privateTabInnerWindowIDs[0],
          callNodes: [[A, Djs]],
        },
      ]);

      const [thread] = profile.threads;
      thread.tracedValuesBuffer = TRACED_VALUES_BUFFER;
      thread.tracedObjectShapes = TRACED_OBJECT_SHAPES;
      // Sample 0 is non-private, sample 1 comes from the private window.
      thread.samples.argumentValues = [NUMBER_ENTRY, MOUSE_EVENT_ENTRY];

      const { sanitizedProfile } = setup(
        {
          shouldRemovePrivateBrowsingData: true,
          shouldRemoveArgumentValues: false,
        },
        profile
      );
      const [sanitizedThread] = sanitizedProfile.threads;

      // The private browsing sample lost its stack, and its arguments went
      // with it.
      expect(sanitizedThread.samples.stack[1]).toBe(null);
      expect(ensureExists(sanitizedThread.samples.argumentValues)[1]).toBe(
        null
      );

      // The non-private sample keeps its arguments.
      expect(readArgumentsForSample(sanitizedThread, 0)).toEqual([0]);

      // And the MouseEvent recorded for the private browsing sample is gone
      // from the exported buffer, not just left unreferenced in it.
      expect(
        readAllEntries(ensureExists(sanitizedThread.tracedValuesBuffer))
      ).toEqual([[0]]);

      // The original thread is untouched.
      expect(profile.threads[0].samples.argumentValues).toEqual([
        NUMBER_ENTRY,
        MOUSE_EVENT_ENTRY,
      ]);
    });

    it('removes the argument values when the buffer cannot be read', function () {
      jest.spyOn(console, 'error').mockImplementation(() => {});

      // The version header says 3 instead of 2, which is what a profile
      // recorded by a Gecko using a newer tracer format looks like. The reader
      // throws on it, and we can't publish argument values we can't filter.
      const bytes = base64StringToBytes(TRACED_VALUES_BUFFER);
      new DataView(bytes).setUint32(0, 3, true);

      const { profile } = getProfileFromTextSamples('A  B');
      const [thread] = profile.threads;
      thread.tracedValuesBuffer = bytesToBase64(bytes);
      thread.tracedObjectShapes = TRACED_OBJECT_SHAPES;
      thread.samples.argumentValues = [null, MOUSE_EVENT_ENTRY];

      const { sanitizedProfile } = setup(
        { shouldRemoveArgumentValues: false },
        profile
      );
      const [sanitizedThread] = sanitizedProfile.threads;

      expect(sanitizedThread.tracedValuesBuffer).toBeUndefined();
      expect(sanitizedThread.tracedObjectShapes).toBeUndefined();
      expect(sanitizedThread.samples.argumentValues).toBeUndefined();
      expect(console.error).toHaveBeenCalled();
    });

    it('removes the argument values when the buffer is missing', function () {
      const { profile } = getProfileFromTextSamples('A  B');
      // A thread can carry indices without the profile carrying the buffer
      // they point into. There is nothing to export in that case.
      profile.threads[0].samples.argumentValues = [null, MOUSE_EVENT_ENTRY];
      profile.threads[0].tracedObjectShapes = TRACED_OBJECT_SHAPES;

      const { sanitizedProfile } = setup(
        { shouldRemoveArgumentValues: false },
        profile
      );
      const [thread] = sanitizedProfile.threads;

      expect(thread.samples.argumentValues).toBeUndefined();
      expect(thread.tracedObjectShapes).toBeUndefined();
    });
  });

  it('should sanitize the eTLD+1 field if urls are supposed to be sanitized', function () {
    // Create a simple profile with eTLD+1 field in its thread.
    const { profile } = getProfileFromTextSamples('A');
    profile.threads[0]['eTLD+1'] = 'https://profiler.firefox.com/';

    const { sanitizedProfile } = setup(
      {
        shouldRemoveUrls: true,
      },
      profile
    );

    expect(sanitizedProfile.threads[0]['eTLD+1']).toBeFalsy();
  });

  it('should not sanitize the eTLD+1 field if urls are not supposed to be sanitized', function () {
    // Create a simple profile with eTLD+1 field in its thread.
    const { profile } = getProfileFromTextSamples('A');
    const eTLDPlus1 = 'https://profiler.firefox.com/';
    profile.threads[0]['eTLD+1'] = eTLDPlus1;

    const { sanitizedProfile } = setup(
      {
        shouldRemoveUrls: false,
      },
      profile
    );

    expect(sanitizedProfile.threads[0]['eTLD+1']).toBe(eTLDPlus1);
  });

  describe('when sanitizing private browsing data', function () {
    it('removes pages information coming from private browsing', function () {
      const { profile: originalProfile } = getProfileFromTextSamples(`A`);
      const {
        firstTabTabID: privateTabTabID,
        secondTabTabID: nonPrivateTabTabID,
      } = addTabInformationToProfile(originalProfile);
      markTabIdsAsPrivateBrowsing(originalProfile, [privateTabTabID]);

      // We run the sanitizing function with the sanitize private browsing flag.
      const { sanitizedProfile } = setup(
        { shouldRemovePrivateBrowsingData: true },
        originalProfile
      );

      // We also run the sanitizing function without sanitizing anything, as we want
      // to make sure we don't remove anything in this case.
      const { sanitizedProfile: unsanitizedProfile } = setup(
        {},
        originalProfile
      );

      // before sanitization
      expect(originalProfile.pages).toContainEqual(
        expect.objectContaining({
          tabID: privateTabTabID,
        })
      );
      expect(originalProfile.pages).toContainEqual(
        expect.objectContaining({
          tabID: nonPrivateTabTabID,
        })
      );

      // no sanitization
      expect(unsanitizedProfile.pages).toContainEqual(
        expect.objectContaining({
          tabID: privateTabTabID,
        })
      );
      expect(unsanitizedProfile.pages).toContainEqual(
        expect.objectContaining({
          tabID: nonPrivateTabTabID,
        })
      );

      // after sanitization
      expect(sanitizedProfile.pages).not.toContainEqual(
        expect.objectContaining({
          tabID: privateTabTabID,
        })
      );
      expect(sanitizedProfile.pages).toContainEqual(
        expect.objectContaining({
          tabID: nonPrivateTabTabID,
        })
      );
    });

    it('removes markers coming from private browsing', function () {
      // 0. Create a profile with markers containing both private and non
      // private innerWindowIDs, as well as network markers with the
      // isPrivateBrowsing information but no innerWindowIDs information
      // otherwise.

      const { profile: originalProfile } = getProfileFromTextSamples(`A`);
      const {
        firstTabTabID: privateTabTabID,
        firstTabInnerWindowIDs: privateTabInnerWindowIDs,
        secondTabInnerWindowIDs: nonPrivateTabInnerWindowIDs,
      } = addTabInformationToProfile(originalProfile);
      markTabIdsAsPrivateBrowsing(originalProfile, [privateTabTabID]);
      addMarkersToThreadWithCorrespondingSamples(
        originalProfile.threads[0],
        originalProfile.shared,
        [
          ...getNetworkMarkers({
            id: 1235,
            startTime: 19000,
            fetchStart: 19200.2,
            endTime: 20433.8,
            uri: 'https://example.org/index.html',
            payload: {
              cache: 'Hit',
              pri: 8,
              count: 47027,
              contentType: 'text/html',
              isPrivateBrowsing: true,
            },
          }),
          ...getNetworkMarkers({
            id: 1236,
            startTime: 19000,
            fetchStart: 19200.2,
            endTime: 20433.8,
            uri: 'https://duckduckgo.com',
            payload: {
              cache: 'Hit',
              pri: 8,
              count: 47027,
              contentType: 'text/html',
            },
          }),
          [
            'DOMEvent',
            10.6,
            11.1,
            {
              type: 'DOMEvent',
              eventType: 'load',
              innerWindowID: privateTabInnerWindowIDs[0],
            },
          ],
          [
            'DOMEvent',
            10.6,
            11.1,
            {
              type: 'DOMEvent',
              eventType: 'load',
              innerWindowID: nonPrivateTabInnerWindowIDs[0],
            },
          ],
        ]
      );

      const { sanitizedProfile } = setup(
        { shouldRemovePrivateBrowsingData: true },
        originalProfile
      );

      const { sanitizedProfile: unsanitizedProfile } = setup(
        {},
        originalProfile
      );

      // Network markers have the isPrivateBrowsing property.
      // But other markers have the innerWindowID property.
      // In this test we're testing both cases.

      // 1. Let's make sure the original profile has all the initial markers.
      expect(originalProfile.threads[0].markers.data).toContainEqual(
        expect.objectContaining({ isPrivateBrowsing: true })
      );
      expect(originalProfile.threads[0].markers.data).toContainEqual(
        expect.objectContaining({
          innerWindowID: expect.toBeOneOf(privateTabInnerWindowIDs),
        })
      );
      expect(originalProfile.threads[0].markers.data).toContainEqual(
        expect.objectContaining({
          innerWindowID: expect.toBeOneOf(nonPrivateTabInnerWindowIDs),
        })
      );

      // 2. Everything is still present in the unsanitized profile
      expect(unsanitizedProfile.threads[0].markers.data).toContainEqual(
        expect.objectContaining({ isPrivateBrowsing: true })
      );
      expect(unsanitizedProfile.threads[0].markers.data).toContainEqual(
        expect.objectContaining({
          innerWindowID: expect.toBeOneOf(privateTabInnerWindowIDs),
        })
      );
      expect(unsanitizedProfile.threads[0].markers.data).toContainEqual(
        expect.objectContaining({
          innerWindowID: expect.toBeOneOf(nonPrivateTabInnerWindowIDs),
        })
      );

      // 3. Then let's see if any isPrivateBrowsing markers are present in the
      // sanitized profile.
      expect(sanitizedProfile.threads[0].markers.data).not.toContainEqual(
        expect.objectContaining({ isPrivateBrowsing: true })
      );

      // 4. Finally check the innerWindowID property of remaining markers in the
      // sanitized profile.
      // We don't have the markers coming from private browsing windows.
      expect(sanitizedProfile.threads[0].markers.data).not.toContainEqual(
        expect.objectContaining({
          innerWindowID: expect.toBeOneOf(privateTabInnerWindowIDs),
        })
      );
      // But we still have the others.
      expect(sanitizedProfile.threads[0].markers.data).toContainEqual(
        expect.objectContaining({
          innerWindowID: expect.toBeOneOf(nonPrivateTabInnerWindowIDs),
        })
      );
    });

    it('removes threads that are for private browsing exclusively, when using Fission', () => {
      const { profile: originalProfile } = getProfileFromTextSamples(`A`, `B`);

      // In fission, threads can have the isPrivateBrowsing boolean property set
      // to true. In that case the sanitization process will remove them right
      // away.
      // Let's name the 2 threads so that we find them more easily.
      originalProfile.threads[0].name = 'Private thread';
      originalProfile.threads[1].name = 'Non-private thread';

      // And flip the flag on the first thread
      originalProfile.threads[0].isPrivateBrowsing = true;

      const { sanitizedProfile } = setup(
        { shouldRemovePrivateBrowsingData: true },
        originalProfile
      );

      // Before sanitization
      expect(originalProfile.threads).toHaveLength(2);

      // After sanitization
      expect(sanitizedProfile.threads).toHaveLength(1);
      expect(sanitizedProfile.threads[0].name).toBe('Non-private thread');
    });

    it('removes samples coming from private browsing windows', () => {
      // This profile has 4 samples:
      // - [A, B, Cjs] <= will be added a non-private browsing innerWindowID
      // - [A, B, Djs] <= will be added a private browsing innerWindowID
      // - [A, B, Ejs] <= will stay non-private but be duped to a sample with the same stack with a private browsing innerWindowID
      // - [A, B, Djs, F] <= only [A, B, Djs] will be changed to the private browsing innerWindowID , but F being native it won't have the flag
      const {
        profile: originalProfile,
        funcNamesDictPerThread: [{ A, B, Cjs, Djs, Ejs }],
      } = getProfileFromTextSamples(`
        A    A    A    A
        B    B    B    B
        Cjs  Djs  Ejs  Djs
                       F
      `);

      const {
        firstTabTabID: privateTabTabID,
        firstTabInnerWindowIDs: privateTabInnerWindowIDs,
        secondTabInnerWindowIDs: nonPrivateTabInnerWindowIDs,
      } = addTabInformationToProfile(originalProfile);
      markTabIdsAsPrivateBrowsing(originalProfile, [privateTabTabID]);
      addInnerWindowIdToStacks(
        originalProfile.shared,
        originalProfile.threads[0],
        /* listOfOperations */
        [
          {
            innerWindowID: nonPrivateTabInnerWindowIDs[0],
            callNodes: [[A, B, Cjs]],
          },
          {
            innerWindowID: privateTabInnerWindowIDs[0],
            callNodes: [[A, B, Djs]],
          },
        ],
        /* callNodesToDupe */
        [[A, B, Ejs]]
      );

      // We're running the sanitize function both with and without the
      // sanitizing options, to make sure we don't remove some data unwillingly.
      const { sanitizedProfile } = setup(
        { shouldRemovePrivateBrowsingData: true },
        originalProfile
      );
      const { sanitizedProfile: unsanitizedProfile } = setup(
        {},
        originalProfile
      );

      expect(formatTree(callTreeFromProfile(originalProfile))).toEqual([
        '- A (total: 5, self: —)',
        '  - B (total: 5, self: —)',
        '    - Djs (total: 2, self: 1)',
        '      - F (total: 1, self: 1)',
        '    - Ejs (total: 2, self: 2)',
        '    - Cjs (total: 1, self: 1)',
      ]);
      expect(formatTree(callTreeFromProfile(unsanitizedProfile))).toEqual([
        '- A (total: 5, self: —)',
        '  - B (total: 5, self: —)',
        '    - Djs (total: 2, self: 1)',
        '      - F (total: 1, self: 1)',
        '    - Ejs (total: 2, self: 2)',
        '    - Cjs (total: 1, self: 1)',
      ]);
      expect(formatTree(callTreeFromProfile(sanitizedProfile))).toEqual([
        '- A (total: 2, self: —)',
        '  - B (total: 2, self: —)',
        '    - Cjs (total: 1, self: 1)',
        '    - Ejs (total: 1, self: 1)',
      ]);
    });
  });

  it('should compact the source table when threads are removed', function () {
    // Create a profile with multiple threads that reference different sources
    const { profile } = getProfileFromTextSamples(
      `A[file:file1.js]`,
      `B[file:file2.js]`,
      `C[file:file3.js]`
    );

    const originalSourcesLength = profile.shared.sources.length;

    // Verify we have sources for each thread
    expect(originalSourcesLength).toEqual(3);

    // Verify that different threads reference different sources
    const thread0SourceIndex = profile.shared.funcTable.source[0];
    const thread1SourceIndex = profile.shared.funcTable.source[1];
    const thread2SourceIndex = profile.shared.funcTable.source[2];

    expect(thread0SourceIndex).not.toBe(thread1SourceIndex);
    expect(thread1SourceIndex).not.toBe(thread2SourceIndex);

    // Remove threads 0 and 2, keeping only thread 1.
    const { sanitizedProfile } = setup(
      {
        shouldRemoveThreads: new Set([0, 2]),
      },
      profile
    );

    // The source table should be compacted to only contain sources referenced
    // by remaining threads
    expect(sanitizedProfile.shared.sources.length).toBeLessThan(
      originalSourcesLength
    );
    expect(sanitizedProfile.shared.sources.length).toEqual(1);

    // The remaining thread should still have a valid source reference
    const remainingSourceIndex = sanitizedProfile.shared.funcTable.source[0];
    expect(remainingSourceIndex).not.toBeNull();
    expect(remainingSourceIndex).toBeLessThan(
      sanitizedProfile.shared.sources.length
    );

    // Verify that the filename string is still accessible
    expect(remainingSourceIndex).not.toBeNull();
    const filenameStringIndex =
      sanitizedProfile.shared.sources.filename[remainingSourceIndex!];
    expect(sanitizedProfile.shared.stringArray[filenameStringIndex]).toContain(
      'file2.js'
    );
  });

  it('should compact the libs and translate the frameTable lib column', function () {
    // Thread 0's frame is in libA, thread 1's is in libB, and thread 2's frame
    // has no library at all. A frame only carries a lib if it also has an
    // address, since the two share the `HasAddress` flag.
    const { profile } = getProfileFromTextSamples(
      `A[lib:libA.so][address:10]`,
      `B[lib:libB.so][address:20]`,
      `Cjs`
    );

    expect(profile.libs.map((lib) => lib.name)).toEqual(['libA.so', 'libB.so']);
    expect([...profile.shared.frameTable.lib]).toEqual([0, 1, 0]);
    expect(
      [...profile.shared.frameTable.flags].map(
        (flags) => (flags & FrameFlag.HasAddress) !== 0
      )
    ).toEqual([true, true, false]);

    // Remove thread 0, which is the only user of libA.so.
    const { sanitizedProfile } = setup(
      { shouldRemoveThreads: new Set([0]) },
      profile
    );

    // libA.so is gone, and the surviving libB.so frame points at the reindexed
    // libB.so. The lib-less frame still has no lib, which is expressed by the
    // missing `HasAddress` flag rather than by the value in the lib column.
    const { frameTable } = sanitizedProfile.shared;
    expect(sanitizedProfile.libs.map((lib) => lib.name)).toEqual(['libB.so']);
    expect([...frameTable.lib]).toEqual([0, 0]);
    expect(
      [...frameTable.flags].map((flags) => (flags & FrameFlag.HasAddress) !== 0)
    ).toEqual([true, false]);
  });

  // Whether the source contents are shared is decided before sanitization, by
  // the selectors in src/selectors/publish.ts, so sanitization itself has to
  // leave whatever it is handed alone.
  it('keeps the source contents it is handed', function () {
    const { profile } = getProfileFromTextSamples(`A[file:file1.js]`);
    // There should be only one source.
    expect(profile.shared.sources.content.length).toEqual(1);
    // Pretend the source content have been loaded.
    profile.shared.sources.content[0] = 'source code';

    // Ask for some unrelated sanitization, so that the whole sanitization path
    // runs, including the compaction step.
    const { sanitizedProfile } = setup({ shouldRemoveUrls: true }, profile);

    expect(sanitizedProfile.shared.sources.content).toEqual(['source code']);
  });

  it('keeps the source contents when no PII removal is requested', function () {
    const { profile } = getProfileFromTextSamples(`A[file:file1.js]`);
    profile.shared.sources.content[0] = 'source code';

    // A null `RemoveProfileInformation` means the user kept all sharing options
    // checked, so nothing is sanitized at all.
    const { profile: sanitizedProfile } = sanitizePII(
      profile,
      [],
      [],
      null,
      {}
    );

    expect(sanitizedProfile.shared.sources.content).toEqual(['source code']);
  });

  function getSourceContentsByFilename(profile: Profile) {
    const { sources, stringArray } = profile.shared;
    const contents: Record<string, string | null> = {};
    for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
      contents[stringArray[sources.filename[sourceIndex]]] =
        sources.content[sourceIndex];
    }
    return contents;
  }

  // The panel offers files from every thread, so the contents of files that
  // only removed data uses must go away with it.
  it('drops the source contents of removed threads', function () {
    const { profile } = getProfileFromTextSamples(
      `A[file:file1.js]`,
      `B[file:file2.js]`
    );
    profile.shared.sources.content[0] = 'code 1';
    profile.shared.sources.content[1] = 'code 2';

    const { sanitizedProfile } = setup(
      { shouldRemoveThreads: new Set([0]) },
      profile
    );

    expect(getSourceContentsByFilename(sanitizedProfile)).toEqual({
      'file2.js': 'code 2',
    });
  });

  it('drops the source contents that only private browsing frames use', function () {
    const {
      profile: originalProfile,
      funcNamesDictPerThread: [{ A, Bjs, Cjs }],
    } = getProfileFromTextSamples(`
      A[file:public.js]     A[file:public.js]
      Bjs[file:private.js]  Cjs[file:public.js]
    `);
    const {
      firstTabTabID: privateTabTabID,
      firstTabInnerWindowIDs: privateTabInnerWindowIDs,
      secondTabInnerWindowIDs: nonPrivateTabInnerWindowIDs,
    } = addTabInformationToProfile(originalProfile);
    markTabIdsAsPrivateBrowsing(originalProfile, [privateTabTabID]);
    addInnerWindowIdToStacks(
      originalProfile.shared,
      originalProfile.threads[0],
      [
        {
          innerWindowID: privateTabInnerWindowIDs[0],
          callNodes: [[A, Bjs]],
        },
        {
          innerWindowID: nonPrivateTabInnerWindowIDs[0],
          callNodes: [[A, Cjs]],
        },
      ]
    );

    // The private frames also point at an original file that a source map
    // produced from the private bundle.
    const { shared } = originalProfile;
    const { sources, sourceLocationTable, frameTable } = shared;
    const stringTable = StringTable.withBackingArray(shared.stringArray);
    const privateBundleSourceIndex = sources.filename.indexOf(
      stringTable.indexForString('private.js')
    );
    const originalSourceIndex = sources.length++;
    sources.id.push(null);
    sources.filename.push(stringTable.indexForString('private-original.ts'));
    sources.startLine.push(1);
    sources.startColumn.push(1);
    sources.sourceMapURL.push(null);
    sources.content.push(null);
    sources.generatedSource.push(privateBundleSourceIndex);
    const locationIndex = sourceLocationTable.length++;
    sourceLocationTable.source.push(originalSourceIndex);
    sourceLocationTable.line.push(1);
    sourceLocationTable.column.push(1);
    for (let frameIndex = 0; frameIndex < frameTable.length; frameIndex++) {
      if (
        frameTable.innerWindowID[frameIndex] === privateTabInnerWindowIDs[0]
      ) {
        frameTable.flags[frameIndex] |= FrameFlag.HasOriginalLocation;
        frameTable.originalLocation[frameIndex] = locationIndex;
      }
    }

    // Sanitizing drops the private samples, but not the allocations, which
    // keep the private frames in the profile.
    const thread = originalProfile.threads[0];
    const jsAllocations = getEmptyRawJsAllocationsTable();
    for (const stack of thread.samples.stack) {
      jsAllocations.time.push(0);
      jsAllocations.className.push('Function');
      jsAllocations.typeName.push('JSObject');
      jsAllocations.coarseType.push('Object');
      jsAllocations.weight.push(1);
      jsAllocations.inNursery.push(true);
      jsAllocations.stack.push(stack);
      jsAllocations.length++;
    }
    thread.jsAllocations = finishRawJsAllocationsTableBuilder(jsAllocations);

    for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
      sources.content[sourceIndex] =
        `code of ${shared.stringArray[sources.filename[sourceIndex]]}`;
    }

    const { sanitizedProfile } = setup(
      { shouldRemovePrivateBrowsingData: true },
      originalProfile
    );
    const { sanitizedProfile: unsanitizedProfile } = setup({}, originalProfile);

    expect(getSourceContentsByFilename(unsanitizedProfile)).toEqual({
      'public.js': 'code of public.js',
      'private.js': 'code of private.js',
      'private-original.ts': 'code of private-original.ts',
    });
    expect(getSourceContentsByFilename(sanitizedProfile)).toEqual({
      'public.js': 'code of public.js',
    });
  });
});
