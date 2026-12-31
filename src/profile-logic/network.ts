/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';

import type {
  Marker,
  Milliseconds,
  Pid,
  RawProfileSharedData,
  RawThread,
  NetworkPhaseName,
  NetworkPhaseAndValue,
  NetworkPayload,
  NetworkStatus,
  NetworkHttpVersion,
} from 'firefox-profiler/types';

/* The preconnect phase may only contain these properties. */
export const PRECONNECT_PHASES_IN_ORDER: NetworkPhaseName[] = [
  'domainLookupStart',
  'domainLookupEnd',
  'connectStart',
  'tcpConnectEnd',
  'secureConnectionStart',
  'connectEnd',
];

/* These phases split up the time spent before the socket thread starts working on
 * the request. They come from other markers, see `addNetworkWaitingPhases`. */
export const WAITING_PHASES_IN_ORDER = [
  'parentAsyncOpen',
  'channelAsyncOpen',
  'channelAsyncOpenUnblocked',
  'channelBeginConnect',
  'channelConnect',
  'channelTailUnblocked',
  'transactionPending',
  'sharedDnsStart',
  'sharedConnectStart',
  'sharedTlsStart',
  'transactionDispatched',
] as const;

/* A marker without a preconnect phase may contain all these properties. */
export const ALL_NETWORK_PHASES_IN_ORDER: NetworkPhaseName[] = [
  'startTime',
  ...WAITING_PHASES_IN_ORDER,
  ...PRECONNECT_PHASES_IN_ORDER,
  'requestStart',
  'responseStart',
  'responseEnd',
  'endTime',
];

export function getHumanReadablePriority(priority: number): string | null {
  if (typeof priority !== 'number') {
    return null;
  }

  let prioLabel = null;

  // https://searchfox.org/mozilla-central/source/xpcom/threads/nsISupportsPriority.idl#24-28
  if (priority < -10) {
    prioLabel = 'Highest';
  } else if (priority >= -10 && priority < 0) {
    prioLabel = 'High';
  } else if (priority === 0) {
    prioLabel = 'Normal';
  } else if (priority <= 10 && priority > 0) {
    prioLabel = 'Low';
  } else if (priority > 10) {
    prioLabel = 'Lowest';
  }

  if (!prioLabel) {
    return null;
  }

  return prioLabel + '(' + priority + ')';
}

export function getHumanReadableDataStatus(status: NetworkStatus): string {
  switch (status) {
    case 'STATUS_START':
      return 'Waiting for response';
    case 'STATUS_STOP':
      return 'Response received';
    case 'STATUS_REDIRECT':
      return 'Redirecting request';
    case 'STATUS_CANCEL':
      return 'Request was canceled';
    default:
      throw assertExhaustiveCheck(status);
  }
}

export function getHumanReadableHttpVersion(
  httpVersion: NetworkHttpVersion
): string {
  switch (httpVersion) {
    case 'h3':
      return '3';
    case 'h2':
      return '2';
    case 'http/1.0':
      return '1.0';
    case 'http/1.1':
      return '1.1';
    default:
      throw assertExhaustiveCheck(
        httpVersion,
        `Unknown received HTTP version ${httpVersion}`
      );
  }
}

/**
 * Properties `connectEnd` and `domainLookupEnd` aren't always present. This
 * function returns the latest one so that we can determine if these phases
 * happen in a preconnect session.
 */
export function getLatestPreconnectPhaseAndValue(
  networkPayload: NetworkPayload
): NetworkPhaseAndValue | null {
  if (typeof networkPayload.connectEnd === 'number') {
    return { phase: 'connectEnd', value: networkPayload.connectEnd };
  }

  if (typeof networkPayload.domainLookupEnd === 'number') {
    return { phase: 'domainLookupEnd', value: networkPayload.domainLookupEnd };
  }

  return null;
}

/**
 * Some of the DNS and connection work can happen independently of the request:
 * before it started, or while it was waiting for something else, for example
 * because of a DNS prefetch. This returns the phases that didn't hold up the
 * request, and therefore should be displayed separately.
 */
export function getSeparatePreconnectPhases(
  payload: NetworkPayload
): NetworkPhaseName[] {
  const { domainLookupStart, domainLookupEnd, connectStart } = payload;
  const latestPhase = getLatestPreconnectPhaseAndValue(payload);
  if (domainLookupStart === undefined || latestPhase === null) {
    // All preconnect operations include a domain lookup part.
    return [];
  }

  // `transactionDispatched` is left out on purpose, because a pending
  // transaction does wait for a connection.
  const preparationTimes = getMatchingPhaseValues(payload, [
    'startTime',
    ...WAITING_PHASES_IN_ORDER.filter(
      (phase) => phase !== 'transactionDispatched'
    ),
  ]).map(({ value }) => value);

  // The request was still being prepared when everything was ready.
  if (preparationTimes.some((time) => time >= latestPhase.value)) {
    return PRECONNECT_PHASES_IN_ORDER;
  }

  // Only the DNS lookup was done early, the connection happened afterwards.
  if (
    domainLookupEnd !== undefined &&
    connectStart !== undefined &&
    preparationTimes.some(
      (time) => time >= domainLookupEnd && time <= connectStart
    )
  ) {
    return ['domainLookupStart', 'domainLookupEnd'];
  }

  return [];
}

export function getMatchingPhaseValues(
  networkPayload: NetworkPayload,
  phasesInOrder: NetworkPhaseName[]
): NetworkPhaseAndValue[] {
  const values: NetworkPhaseAndValue[] = [];
  for (const phase of phasesInOrder) {
    if (typeof networkPayload[phase] === 'number') {
      values.push({ phase, value: networkPayload[phase] });
    }
  }
  return values;
}

type NetworkWaitingPhaseName = (typeof WAITING_PHASES_IN_ORDER)[number];

/**
 * The timestamps found for one channel. There can be several values per phase,
 * for example when a transaction is restarted.
 */
type ChannelTimestamps = Partial<
  Record<NetworkWaitingPhaseName, Milliseconds[]>
>;

export type NetworkChannelTimestamps = {
  // The keys are generated by `_getKey` from the channel id.
  channels: Map<string, ChannelTimestamps>;
  // The connection used by each channel, with the same keys as above. This is
  // missing from profiles captured with older versions of Firefox.
  connectionIds: Map<string, number>;
  // The request that reports the timings of each connection. The keys are
  // generated by `_getKey` from the connection id.
  connections: Map<string, NetworkPayload>;
};

/**
 * Gecko emits these markers with a `channelId` property that has the same value
 * as the `id` property of the Network markers for the same request.
 */
const WAITING_PHASE_FOR_MARKER_NAME: Map<string, NetworkWaitingPhaseName> =
  new Map([
    ['Receive AsyncOpen in Parent', 'parentAsyncOpen'],
    // This happens a second time if the request was tail blocked.
    ['AsyncOpen', 'channelAsyncOpen'],
    ['BeginConnect', 'channelBeginConnect'],
    ['Connect', 'channelConnect'],
    ['ConnectOnTailUnblock', 'channelTailUnblocked'],
    ['ProcessNewTransaction', 'transactionPending'],
    // This is an interval marker, its end represents the dispatch.
    ['DispatchTransaction', 'transactionDispatched'],
  ]);

// Requests that aren't tail blocked still go through this step, but it takes
// less than 1ms. Real tail blocking relies on a timer and takes much longer.
const MIN_TAIL_BLOCKING_DURATION: Milliseconds = 1;

// A transaction that waits for a connection is dispatched as soon as it's ready.
const MAX_DISPATCH_DELAY: Milliseconds = 5;

/**
 * These ids are unique in a profile, but not across the different profiles of
 * a comparison. In that case the pids are suffixed, see `mergeProfilesForDiffing`.
 */
function _getKey(pid: Pid, id: number): string {
  const match = / from profile \d+$/.exec(String(pid));
  return id + (match ? match[0] : '');
}

/**
 * Collect the timestamps from the markers that carry a channel id. They're all
 * emitted in the parent process, but requests are also present in the content
 * processes. That's why we need to look at all threads.
 */
export function collectNetworkChannelTimestamps(
  threads: RawThread[],
  { stringArray }: RawProfileSharedData
): NetworkChannelTimestamps {
  const channels: NetworkChannelTimestamps['channels'] = new Map();
  const connectionIds: NetworkChannelTimestamps['connectionIds'] = new Map();
  const connections: NetworkChannelTimestamps['connections'] = new Map();
  const connectionRequests: Array<{ pid: Pid; payload: NetworkPayload }> = [];

  for (const { markers, pid } of threads) {
    for (let i = 0; i < markers.length; i++) {
      const payload = markers.data[i];
      if (payload?.type === 'Network' && payload.connectEnd !== undefined) {
        connectionRequests.push({ pid, payload });
        continue;
      }

      const phase = WAITING_PHASE_FOR_MARKER_NAME.get(
        stringArray[markers.name[i]]
      );
      if (phase === undefined) {
        continue;
      }

      const data = markers.data[i] as {
        channelId?: unknown;
        connectionId?: unknown;
      } | null;
      const time =
        phase === 'transactionDispatched'
          ? markers.endTime[i]
          : markers.startTime[i];
      if (!data || typeof data.channelId !== 'number' || time === null) {
        continue;
      }

      const key = _getKey(pid, data.channelId);
      const timestamps = channels.get(key) ?? {};
      channels.set(key, timestamps);
      (timestamps[phase] ??= []).push(time);
      if (typeof data.connectionId === 'number') {
        connectionIds.set(key, data.connectionId);
      }
    }
  }

  for (const { pid, payload } of connectionRequests) {
    const connectionId = connectionIds.get(_getKey(pid, payload.id));
    if (connectionId !== undefined) {
      connections.set(_getKey(pid, connectionId), payload);
    }
  }

  return { channels, connectionIds, connections };
}

/**
 * Most of the time, a pending transaction isn't really queued: it's waiting for
 * a connection whose timings another request reports. This function attributes
 * this time to the various steps of this connection. A transaction dispatched
 * long after the connection was ready was waiting for something else.
 */
function _addSharedConnectionPhases(
  phases: Partial<Record<NetworkWaitingPhaseName, Milliseconds>>,
  connection: NetworkPayload
) {
  const { transactionPending, transactionDispatched } = phases;
  const { connectEnd } = connection;
  if (
    transactionPending === undefined ||
    transactionDispatched === undefined ||
    connectEnd === undefined ||
    connectEnd <= transactionPending ||
    Math.abs(transactionDispatched - connectEnd) > MAX_DISPATCH_DELAY
  ) {
    return;
  }

  // Go backwards, so that we can stop at the step that was already in progress
  // when the transaction became pending.
  const steps = [
    ['sharedTlsStart', connection.secureConnectionStart],
    ['sharedConnectStart', connection.connectStart],
    ['sharedDnsStart', connection.domainLookupStart],
  ] as const;
  for (const [phase, time] of steps) {
    if (time === undefined || time >= transactionDispatched) {
      continue;
    }
    phases[phase] = Math.max(time, transactionPending);
    if (time <= transactionPending) {
      // This transaction was never queued.
      delete phases.transactionPending;
      return;
    }
  }
}

function _getWaitingPhases(
  payload: NetworkPayload,
  timestamps: ChannelTimestamps,
  connection: NetworkPayload | undefined
): Partial<Record<NetworkWaitingPhaseName, Milliseconds>> {
  const { startTime, requestStart, status } = payload;
  if (requestStart === undefined && status !== 'STATUS_CANCEL') {
    // This request was likely served from the cache.
    return {};
  }

  const end = requestStart ?? payload.endTime;
  const getTimes = (phase: NetworkWaitingPhaseName) =>
    (timestamps[phase] ?? [])
      .filter((time) => time >= startTime && time <= end)
      .sort((a, b) => a - b);

  const phases: Partial<Record<NetworkWaitingPhaseName, Milliseconds>> = {};
  const pendings = getTimes('transactionPending');

  // Add the steps before the transaction was created, keeping them in order.
  let previousTime = startTime;
  const addStep = (phase: NetworkWaitingPhaseName, times = getTimes(phase)) => {
    const time = times.find(
      (t) => t >= previousTime && t <= (pendings[0] ?? end)
    );
    if (time !== undefined) {
      phases[phase] = time;
      previousTime = time;
    }
  };

  addStep('parentAsyncOpen');
  const asyncOpens = getTimes('channelAsyncOpen');
  if (asyncOpens.length > 1) {
    addStep('channelAsyncOpen');
    addStep('channelAsyncOpenUnblocked', asyncOpens.slice(1));
  }
  addStep('channelBeginConnect');
  addStep('channelConnect');
  addStep('channelTailUnblocked');
  if (
    phases.channelConnect !== undefined &&
    phases.channelTailUnblocked !== undefined &&
    phases.channelTailUnblocked - phases.channelConnect <
      MIN_TAIL_BLOCKING_DURATION
  ) {
    delete phases.channelConnect;
  }

  if (pendings.length > 0) {
    // When a transaction is restarted, we consider that it's pending from the
    // first attempt to the last dispatch.
    phases.transactionPending = pendings[0];
    const dispatch = getTimes('transactionDispatched').pop();
    if (dispatch !== undefined && dispatch >= pendings[pendings.length - 1]) {
      phases.transactionDispatched = dispatch;
    }
  }

  // The waiting time ends when the DNS lookup or the connection starts, unless
  // they didn't hold up this request.
  const separatePhases = getSeparatePreconnectPhases({ ...payload, ...phases });
  const [firstPreconnectPhase] = getMatchingPhaseValues(
    payload,
    PRECONNECT_PHASES_IN_ORDER.filter(
      (phase) => !separatePhases.includes(phase)
    )
  );
  if (firstPreconnectPhase) {
    for (const phase of WAITING_PHASES_IN_ORDER) {
      if ((phases[phase] ?? 0) > firstPreconnectPhase.value) {
        delete phases[phase];
      }
    }
  }

  if (connection) {
    _addSharedConnectionPhases(phases, connection);
  }
  return phases;
}

/**
 * Add to the network markers the phases that happen before the socket thread
 * starts working on the request. The order of the markers is unchanged.
 */
export function addNetworkWaitingPhases(
  markers: Marker[],
  { channels, connectionIds, connections }: NetworkChannelTimestamps,
  pid: Pid
): Marker[] {
  if (channels.size === 0) {
    return markers;
  }

  return markers.map((marker) => {
    const { data } = marker;
    if (!data || data.type !== 'Network' || data.status === 'STATUS_START') {
      return marker;
    }
    const channelKey = _getKey(pid, data.id);
    const timestamps = channels.get(channelKey);
    const connectionId = connectionIds.get(channelKey);
    const connection =
      connectionId !== undefined
        ? connections.get(_getKey(pid, connectionId))
        : undefined;
    return timestamps
      ? {
          ...marker,
          data: {
            ...data,
            connectionId,
            ..._getWaitingPhases(data, timestamps, connection),
          },
        }
      : marker;
  });
}
