/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import classNames from 'classnames';

import { TooltipDetail, type TooltipDetailComponent } from './TooltipDetails';
import {
  getColorClassNameForMimeType,
  guessMimeTypeFromNetworkMarker,
} from 'firefox-profiler/profile-logic/marker-data';
import {
  formatBytes,
  formatNumber,
  formatMilliseconds,
} from 'firefox-profiler/utils/format-numbers';
import {
  getSeparatePreconnectPhases,
  getMatchingPhaseValues,
  getHumanReadableDataStatus,
  getHumanReadablePriority,
  getHumanReadableHttpVersion,
  ALL_NETWORK_PHASES_IN_ORDER,
} from 'firefox-profiler/profile-logic/network';

import type {
  NetworkPayload,
  NetworkPhaseName,
  NetworkPhaseAndValue,
  Milliseconds,
} from 'firefox-profiler/types';

import './NetworkMarker.css';

/* The labels are for the duration between _this_ label and the next label. */
const HUMAN_LABEL_FOR_PHASE: Record<NetworkPhaseName, string> = {
  startTime: 'Waiting for socket thread',
  parentAsyncOpen: 'Waiting for socket thread',
  channelAsyncOpen: 'Tail blocking',
  channelAsyncOpenUnblocked: 'Opening channel (classification, proxy)',
  channelBeginConnect: 'Observers and HTTPS record lookup',
  channelConnect: 'Tail blocking',
  channelTailUnblocked: 'Preparing request (cache, CORS preflight)',
  transactionPending: 'Queued in connection manager',
  sharedDnsStart: 'Waiting for connection (DNS)',
  sharedConnectStart: 'Waiting for connection (TCP)',
  sharedTlsStart: 'Waiting for connection (TLS)',
  transactionDispatched: 'Waiting to send request',
  domainLookupStart: 'DNS request',
  domainLookupEnd: 'After DNS request',
  connectStart: 'TCP connection',
  tcpConnectEnd: 'After TCP connection',
  secureConnectionStart: 'Establishing TLS session',
  connectEnd: 'Waiting for HTTP request',
  requestStart: 'HTTP request and waiting for response',
  responseStart: 'HTTP response',
  responseEnd: 'Waiting for main thread',
  endTime: 'End',
};

/* These durations are better described by the phase that ends them. */
const HUMAN_LABEL_FOR_NEXT_PHASE: Partial<Record<NetworkPhaseName, string>> = {
  parentAsyncOpen: 'Waiting for parent process',
  channelAsyncOpen: 'Creating channel',
  channelBeginConnect: 'Opening channel (classification, proxy)',
};

const OPACITY_FOR_PHASE: Record<NetworkPhaseName, number> = {
  startTime: 0,
  parentAsyncOpen: 0,
  channelAsyncOpen: 0,
  channelAsyncOpenUnblocked: 0,
  channelBeginConnect: 0,
  channelConnect: 0,
  channelTailUnblocked: 0,
  transactionPending: 0,
  sharedDnsStart: 0,
  sharedConnectStart: 0,
  sharedTlsStart: 0,
  transactionDispatched: 0,
  domainLookupStart: 0.5,
  domainLookupEnd: 0.5,
  connectStart: 0.5,
  tcpConnectEnd: 0.5,
  secureConnectionStart: 0.5,
  connectEnd: 0.5,
  requestStart: 0.75,
  responseStart: 1,
  responseEnd: 0,
  endTime: 0,
};

type NetworkPhaseProps = {
  readonly propertyName: NetworkPhaseName;
  readonly label: string;
  readonly dur: Milliseconds;
  readonly startPosition: Milliseconds;
  readonly phaseDuration: Milliseconds;
};

class NetworkPhase extends React.PureComponent<NetworkPhaseProps> {
  override render() {
    const { startPosition, dur, propertyName, label, phaseDuration } =
      this.props;
    const startPositionPercent = (startPosition / dur) * 100;
    const durationPercent = Math.max(0.3, (phaseDuration / dur) * 100);
    const opacity = OPACITY_FOR_PHASE[propertyName];

    return (
      <React.Fragment>
        <div className="tooltipLabel">{label}:</div>
        <div
          aria-label={`Starting at ${formatNumber(
            startPosition
          )} milliseconds, duration is ${formatNumber(
            phaseDuration
          )} milliseconds`}
        >
          {formatMilliseconds(phaseDuration)}
        </div>
        <div
          className={classNames('tooltipNetworkPhase', {
            tooltipNetworkPhaseEmpty: opacity === 0,
          })}
          aria-hidden="true"
          style={{
            marginLeft: startPositionPercent + '%',
            marginRight: 100 - startPositionPercent - durationPercent + '%',
            opacity: opacity === 0 ? undefined : opacity,
          }}
        />
      </React.Fragment>
    );
  }
}

type Props = {
  readonly payload: NetworkPayload;
  readonly zeroAt: Milliseconds;
};

function _getLabel(
  phase: NetworkPhaseName,
  nextPhase: NetworkPhaseName,
  payload: NetworkPayload
): string {
  if (phase === 'transactionPending' && payload.connectionId === undefined) {
    // Without a connection id we can't know if another request was opening the
    // connection.
    return 'Waiting for connection or queued';
  }
  return HUMAN_LABEL_FOR_NEXT_PHASE[nextPhase] ?? HUMAN_LABEL_FOR_PHASE[phase];
}

export class TooltipNetworkMarkerPhases extends React.PureComponent<Props> {
  _renderPhases(
    properties: NetworkPhaseAndValue[],
    sectionDuration: Milliseconds,
    startTime: Milliseconds
  ): Array<React.ReactElement<typeof NetworkPhase>> | null {
    if (properties.length < 2) {
      console.error(
        'Only 1 preconnect property has been found, this should not happen.'
      );
      return null;
    }

    const phases = [];

    for (let i = 1; i < properties.length; i++) {
      const { phase: previousProperty, value: startValue } = properties[i - 1];
      const { phase: nextProperty, value: endValue } = properties[i];
      const phaseDuration = endValue - startValue;
      const startPosition = startValue - startTime;

      phases.push(
        <NetworkPhase
          key={previousProperty}
          propertyName={previousProperty}
          label={_getLabel(previousProperty, nextProperty, this.props.payload)}
          startPosition={startPosition}
          phaseDuration={phaseDuration}
          // The duration can be 0 when the DNS response was cached.
          dur={sectionDuration || 1}
        />
      );
    }

    return phases;
  }

  _renderPreconnectPhases(
    preconnectPhases: NetworkPhaseName[]
  ): React.ReactNode {
    const { payload, zeroAt } = this.props;
    const preconnectValues = getMatchingPhaseValues(payload, preconnectPhases);
    if (preconnectValues.length === 0) {
      return null;
    }

    // The preconnect bar goes from the start to the end of the whole preconnect
    // operation, that includes both the domain lookup and the connection
    // process.
    const preconnectStart = preconnectValues[0].value;
    const preconnectEnd = preconnectValues[preconnectValues.length - 1].value;
    const dur = preconnectEnd - preconnectStart;

    const phases = this._renderPhases(preconnectValues, dur, preconnectStart);

    return (
      <>
        <h3 className="tooltipNetworkTitle3">
          Preconnect (starting at {formatMilliseconds(preconnectStart - zeroAt)}
          )
        </h3>
        {phases}
      </>
    );
  }

  override render() {
    const { payload } = this.props;
    const mimeType =
      payload.contentType || guessMimeTypeFromNetworkMarker(payload);
    const markerColorClass = getColorClassNameForMimeType(mimeType);

    if (payload.status === 'STATUS_START') {
      return null;
    }

    // These phases didn't hold up this request, we display them separately.
    const separatePhases = getSeparatePreconnectPhases(payload);
    const preconnectPhases = this._renderPreconnectPhases(separatePhases);
    const availablePhases = getMatchingPhaseValues(
      payload,
      ALL_NETWORK_PHASES_IN_ORDER.filter(
        (phase) => !separatePhases.includes(phase)
      )
    ).map(({ phase, value }) => ({
      phase,
      // A preconnect can still be in progress when the request starts. In that
      // case only the remaining time held up this request.
      value: Math.max(value, payload.startTime),
    }));

    if (availablePhases.length === 0 || availablePhases.length === 1) {
      // This shouldn't happen as we should always have both startTime and endTime.
      return null;
    }

    const dur = payload.endTime - payload.startTime;
    if (availablePhases.length === 2) {
      // We only have startTime and endTime.
      return (
        <div className={`tooltipNetworkPhases ${markerColorClass}`}>
          <NetworkPhase
            propertyName="responseStart"
            label={HUMAN_LABEL_FOR_PHASE.responseStart}
            startPosition={0}
            phaseDuration={dur}
            dur={dur}
          />
        </div>
      );
    }

    // Looks like availablePhases.length >= 3.
    const renderedPhases = this._renderPhases(
      availablePhases,
      dur,
      payload.startTime
    );
    return (
      // We render both phase sections in the same grid so that they're aligned
      // and the bar widths have the same reference.
      <div className={`tooltipNetworkPhases ${markerColorClass}`}>
        {preconnectPhases ? (
          <>
            {/* Note: preconnectPhases contains its own title */}
            {preconnectPhases}
            <h3 className="tooltipNetworkTitle3">Actual request</h3>
          </>
        ) : null}
        {renderedPhases}
      </div>
    );
  }
}

/**
 * This function bypasses the Marker schema, and uses its own formatting to display
 * the Network details.
 */
export function getNetworkMarkerDetails(
  payload: NetworkPayload
): TooltipDetailComponent[] {
  let mimeType = payload.contentType;
  let mimeTypeLabel = 'MIME type';
  if (mimeType === undefined || mimeType === null) {
    mimeType = guessMimeTypeFromNetworkMarker(payload);
    mimeTypeLabel = 'Guessed MIME type';
  }
  const markerColorClass = getColorClassNameForMimeType(mimeType);
  const details = [];

  details.push(
    <TooltipDetail label="Status" key="Network-Status">
      {getHumanReadableDataStatus(payload.status)}
    </TooltipDetail>
  );
  if (payload.redirectType !== undefined) {
    details.push(
      <TooltipDetail label="Redirection type" key="Redirection-Type">
        {payload.redirectType +
          (payload.isHttpToHttpsRedirect ? ' (HTTP to HTTPS)' : '')}
      </TooltipDetail>
    );
  }

  details.push(
    <TooltipDetail label="Cache" key="Network-Cache">
      {payload.cache}
    </TooltipDetail>,
    <TooltipDetail label="URL" key="Network-URL">
      <span className="tooltipDetailsUrl">{payload.URI}</span>
    </TooltipDetail>
  );

  if (payload.RedirectURI) {
    details.push(
      <TooltipDetail label="Redirect URL" key="Network-Redirect URL">
        <span className="tooltipDetailsUrl">{payload.RedirectURI}</span>
      </TooltipDetail>
    );
  }

  details.push(
    <TooltipDetail label="Priority" key="Network-Priority">
      {getHumanReadablePriority(payload.pri)}
    </TooltipDetail>
  );

  if (payload.priorityHeader) {
    details.push(
      <TooltipDetail label="Priority Header" key="Network-Priority-Header">
        {payload.priorityHeader}
      </TooltipDetail>
    );
  }

  if (mimeType) {
    details.push(
      <TooltipDetail label={mimeTypeLabel} key={'Network-' + mimeTypeLabel}>
        <div className="tooltipNetworkMimeType">
          <span
            className={`tooltipNetworkMimeTypeSwatch colored-square ${markerColorClass}`}
            title={mimeType}
          />
          {mimeType}
        </div>
      </TooltipDetail>
    );
  }

  if (payload.isPrivateBrowsing) {
    details.push(
      <TooltipDetail label="Private Browsing" key="Network-Private Browsing">
        Yes
      </TooltipDetail>
    );
  }

  if (payload.secPurpose) {
    details.push(
      <TooltipDetail label="Sec-Purpose" key="Network-Sec-Purpose">
        {payload.secPurpose}
      </TooltipDetail>
    );
  }

  if (payload.deliveryType) {
    details.push(
      <TooltipDetail label="Delivery Type" key="Network-Delivery Type">
        {payload.deliveryType}
      </TooltipDetail>
    );
  }

  if (typeof payload.count === 'number') {
    details.push(
      <TooltipDetail label="Requested bytes" key="Network-Requested Bytes">
        {formatBytes(payload.count)}
      </TooltipDetail>
    );
  }

  if (payload.httpVersion) {
    details.push(
      <TooltipDetail label="HTTP Version" key="Network-HTTP Version">
        {getHumanReadableHttpVersion(payload.httpVersion)}
      </TooltipDetail>
    );
  }

  if (payload.classOfService) {
    details.push(
      <TooltipDetail label="Class of Service" key="Network-Class of Service">
        {payload.classOfService}
      </TooltipDetail>
    );
  }

  if (payload.requestStatus) {
    details.push(
      <TooltipDetail label="Request Status" key="Network-Request Status">
        {payload.requestStatus}
      </TooltipDetail>
    );
  }

  if (payload.responseStatus) {
    details.push(
      <TooltipDetail label="Response Status Code" key="Network-Response Status">
        {payload.responseStatus}
      </TooltipDetail>
    );
  }

  return details;
}
