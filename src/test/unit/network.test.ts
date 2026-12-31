/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { getThreadSelectors } from 'firefox-profiler/selectors/per-thread';
import { getSeparatePreconnectPhases } from 'firefox-profiler/profile-logic/network';
import { storeWithProfile } from '../fixtures/stores';
import {
  getNetworkMarkers,
  getProfileWithMarkers,
  type TestDefinedMarker,
} from '../fixtures/profiles/processed-profile';

import type { NetworkPayload } from 'firefox-profiler/types';

describe('network waiting phases', function () {
  const CHANNEL_ID = 7;

  function asyncOpen(time: number, channelId: number = CHANNEL_ID) {
    return [
      'Receive AsyncOpen in Parent',
      time,
      null,
      { type: 'ChannelMarker', channelId },
    ] as unknown as TestDefinedMarker;
  }

  function pending(time: number, channelId: number = CHANNEL_ID) {
    return [
      'ProcessNewTransaction',
      time,
      null,
      { type: 'Url', channelId },
    ] as unknown as TestDefinedMarker;
  }

  function dispatch(
    start: number,
    end: number,
    channelId: number = CHANNEL_ID,
    connectionId?: number
  ) {
    return [
      'DispatchTransaction',
      start,
      end,
      { type: 'Url', channelId, connectionId },
    ] as unknown as TestDefinedMarker;
  }

  function step(name: string, time: number) {
    return [
      name,
      time,
      null,
      { type: 'ChannelMarker', channelId: CHANNEL_ID },
    ] as unknown as TestDefinedMarker;
  }

  // The request goes from 100 to 200.
  function request(payload: Partial<NetworkPayload>) {
    return getNetworkMarkers({
      id: CHANNEL_ID,
      startTime: 100,
      fetchStart: 101,
      endTime: 200,
      payload,
    });
  }

  // Returns the payload of the only network marker in the first thread.
  function getPayload(
    threads: TestDefinedMarker[][],
    pids?: string[]
  ): NetworkPayload {
    const profile = getProfileWithMarkers(...threads);
    profile.threads.forEach((thread, i) => {
      thread.pid = pids ? pids[i] : String(i);
    });
    const { getState } = storeWithProfile(profile);
    const networkMarkers = getThreadSelectors(0)
      .getFullMarkerList(getState())
      .filter((marker) => marker.data && marker.data.type === 'Network');
    expect(networkMarkers).toHaveLength(1);
    return networkMarkers[0].data as NetworkPayload;
  }

  function getPhases(threads: TestDefinedMarker[][], pids?: string[]) {
    const data = getPayload(threads, pids);
    return [
      data.parentAsyncOpen,
      data.transactionPending,
      data.transactionDispatched,
    ];
  }

  const reusedConnection = {
    requestStart: 150,
    responseStart: 180,
    responseEnd: 190,
  };

  it('uses markers from the same thread', function () {
    expect(
      getPhases([
        [
          ...request(reusedConnection),
          // The parent process receives the request before creating the channel.
          asyncOpen(99),
          pending(110),
          dispatch(110, 145),
        ],
      ])
    ).toEqual([undefined, 110, 145]);
  });

  it('uses markers from the parent process for a content process', function () {
    expect(
      getPhases([
        request(reusedConnection),
        [asyncOpen(102), pending(110), dispatch(110, 145)],
      ])
    ).toEqual([102, 110, 145]);
  });

  it('ignores markers for other channels', function () {
    expect(
      getPhases([
        [...request(reusedConnection), pending(110, 8), dispatch(110, 145, 8)],
      ])
    ).toEqual([undefined, undefined, undefined]);
  });

  it('ignores a dispatch happening after the DNS lookup started', function () {
    expect(
      getPhases([
        [
          ...request({
            ...reusedConnection,
            domainLookupStart: 120,
            domainLookupEnd: 125,
          }),
          pending(110),
          dispatch(110, 145),
        ],
      ])
    ).toEqual([undefined, 110, undefined]);
  });

  it('splits up the time until the request start with a preconnect', function () {
    expect(
      getPhases([
        [
          ...request({
            ...reusedConnection,
            domainLookupStart: 20,
            domainLookupEnd: 25,
            connectStart: 25,
            tcpConnectEnd: 30,
            connectEnd: 30,
          }),
          pending(110),
          dispatch(110, 145),
        ],
      ])
    ).toEqual([undefined, 110, 145]);
  });

  it('handles restarted transactions', function () {
    expect(
      getPhases([
        [
          ...request(reusedConnection),
          pending(110),
          dispatch(110, 115),
          pending(120),
          dispatch(120, 145),
        ],
      ])
    ).toEqual([undefined, 110, 145]);

    // The second transaction was dispatched after the waiting time.
    expect(
      getPhases([
        [
          ...request(reusedConnection),
          pending(110),
          dispatch(110, 115),
          pending(120),
          dispatch(120, 170),
        ],
      ])
    ).toEqual([undefined, 110, undefined]);
  });

  it('handles requests without timings', function () {
    const transaction = [pending(110), dispatch(110, 145)];

    // Canceled while it was still queued.
    expect(
      getPhases([[...request({ status: 'STATUS_CANCEL' }), pending(110)]])
    ).toEqual([undefined, 110, undefined]);

    // The response comes from the cache, the transaction is irrelevant.
    expect(getPhases([[...request({ cache: 'Hit' }), ...transaction]])).toEqual(
      [undefined, undefined, undefined]
    );
  });

  it('uses the channel steps, including tail blocking', function () {
    const payload = getPayload([
      [
        ...request(reusedConnection),
        step('BeginConnect', 103),
        step('Connect', 105),
        step('ConnectOnTailUnblock', 125),
        pending(130),
        dispatch(130, 145),
      ],
    ]);
    expect(payload).toMatchObject({
      channelBeginConnect: 103,
      channelConnect: 105,
      channelTailUnblocked: 125,
      transactionPending: 130,
      transactionDispatched: 145,
    });
  });

  it('uses the tail blocking at the async open step', function () {
    const others = [step('BeginConnect', 126), pending(130)];

    expect(
      getPayload([
        [
          ...request(reusedConnection),
          step('AsyncOpen', 101),
          step('AsyncOpen', 125),
          ...others,
        ],
      ])
    ).toMatchObject({
      channelAsyncOpen: 101,
      channelAsyncOpenUnblocked: 125,
      channelBeginConnect: 126,
    });

    // This one wasn't blocked.
    const payload = getPayload([
      [...request(reusedConnection), step('AsyncOpen', 101), ...others],
    ]);
    expect(payload.channelAsyncOpen).toBe(undefined);
    expect(payload.channelBeginConnect).toBe(126);
  });

  it('is not cut short by a DNS prefetch', function () {
    const steps = [
      step('BeginConnect', 103),
      step('Connect', 105),
      step('ConnectOnTailUnblock', 125),
      pending(130),
      dispatch(130, 145),
    ];
    const dns = { domainLookupStart: 104, domainLookupEnd: 106 };
    const connection = {
      connectStart: 135,
      tcpConnectEnd: 138,
      connectEnd: 138,
    };

    // With a new connection.
    const payload = getPayload([
      [...request({ ...reusedConnection, ...dns, ...connection }), ...steps],
    ]);
    expect(payload).toMatchObject({
      channelConnect: 105,
      channelTailUnblocked: 125,
      transactionPending: 130,
    });
    // The dispatch happened when the connection was already started.
    expect(payload.transactionDispatched).toBe(undefined);
    expect(getSeparatePreconnectPhases(payload)).toEqual([
      'domainLookupStart',
      'domainLookupEnd',
    ]);

    // With a speculative connection, started before the transaction.
    const speculative = getPayload([
      [
        ...request({
          ...reusedConnection,
          ...dns,
          connectStart: 127,
          tcpConnectEnd: 132,
          connectEnd: 132,
        }),
        ...steps,
      ],
    ]);
    expect(speculative).toMatchObject({
      channelConnect: 105,
      channelTailUnblocked: 125,
    });
    expect(speculative.transactionPending).toBe(undefined);
    expect(getSeparatePreconnectPhases(speculative)).toEqual([
      'domainLookupStart',
      'domainLookupEnd',
    ]);

    // Without connection timings.
    const payload2 = getPayload([
      [...request({ ...reusedConnection, ...dns }), ...steps],
    ]);
    expect(payload2).toMatchObject({
      channelTailUnblocked: 125,
      transactionDispatched: 145,
    });
    expect(getSeparatePreconnectPhases(payload2)).toContain('connectEnd');
  });

  it('leaves out the tail blocking if the request was not blocked', function () {
    const payload = getPayload([
      [
        ...request(reusedConnection),
        step('BeginConnect', 103),
        step('Connect', 105),
        step('ConnectOnTailUnblock', 105.004),
        pending(130),
      ],
    ]);
    expect(payload.channelBeginConnect).toBe(103);
    expect(payload.channelConnect).toBe(undefined);
    expect(payload.channelTailUnblocked).toBe(105.004);
  });

  it('attributes the pending time to a connection opened by another request', function () {
    function getPhasesWithConnection(
      connection: Partial<NetworkPayload>,
      otherConnectionId: number = 1
    ) {
      // The other request is in another thread, so that `getPayload` finds only
      // one network marker.
      const payload = getPayload([
        [
          ...request(reusedConnection),
          pending(110),
          dispatch(110, 145, CHANNEL_ID, 1),
        ],
        [
          ...getNetworkMarkers({
            id: CHANNEL_ID + 1,
            // A connection can be shared by several origins.
            uri: 'https://other.example.com/',
            startTime: 100,
            fetchStart: 101,
            endTime: 200,
            payload: { ...connection, requestStart: 146 },
          }),
          dispatch(110, 145, CHANNEL_ID + 1, otherConnectionId),
        ],
      ]);
      return [
        payload.transactionPending,
        payload.sharedDnsStart,
        payload.sharedConnectStart,
        payload.sharedTlsStart,
        payload.transactionDispatched,
      ];
    }
    const connection = {
      domainLookupStart: 115,
      domainLookupEnd: 120,
      connectStart: 120,
      tcpConnectEnd: 130,
      secureConnectionStart: 130,
      connectEnd: 144,
    };

    // The connection attempt started late, the transaction was queued until then.
    expect(getPhasesWithConnection(connection)).toEqual([
      110, 115, 120, 130, 145,
    ]);

    // The DNS lookup was already done.
    expect(
      getPhasesWithConnection({
        ...connection,
        domainLookupStart: 102,
        domainLookupEnd: 105,
        connectStart: 105,
      })
    ).toEqual([undefined, undefined, 110, 130, 145]);

    // The transaction was dispatched much later, it was waiting for something else.
    expect(getPhasesWithConnection({ ...connection, connectEnd: 135 })).toEqual(
      [110, undefined, undefined, undefined, 145]
    );

    // The other request used another connection.
    expect(getPhasesWithConnection(connection, 2)).toEqual([
      110,
      undefined,
      undefined,
      undefined,
      145,
    ]);
  });

  it('handles requests canceled while being tail blocked', function () {
    const payload = getPayload([
      [
        ...request({ status: 'STATUS_CANCEL' }),
        step('BeginConnect', 103),
        step('Connect', 105),
      ],
    ]);
    expect(payload.channelConnect).toBe(105);
    expect(payload.channelTailUnblocked).toBe(undefined);
    expect(payload.transactionPending).toBe(undefined);
  });

  it('does not mix up channel ids from different compared profiles', function () {
    const threads = [
      request(reusedConnection),
      [pending(110), dispatch(110, 145)],
    ];
    expect(
      getPhases(threads, ['1 from profile 1', '2 from profile 2'])
    ).toEqual([undefined, undefined, undefined]);
    expect(
      getPhases(threads, ['1 from profile 1', '2 from profile 1'])
    ).toEqual([undefined, 110, 145]);
  });
});
