/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Map a client command to the ephemeral view settings its permalink needs, so
 * that `<command> --permalink` links to what the command displayed rather than
 * to the bare session state.
 */

import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import { expandMarkerHandleSpecs } from 'firefox-profiler/profile-query/marker-map';
import type { ProfileQuerier } from 'firefox-profiler/profile-query';
import type {
  ClientCommand,
  PermalinkOutcome,
  PermalinkView,
} from './protocol';

/**
 * The permalink for the view that `command` showed, or why there's none.
 */
export async function getPermalinkForCommand(
  querier: ProfileQuerier,
  command: ClientCommand,
  short: boolean
): Promise<PermalinkOutcome> {
  try {
    return await querier.permalink(permalinkViewForCommand(command), short);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export function permalinkViewForCommand(command: ClientCommand): PermalinkView {
  switch (command.command) {
    case 'thread': {
      const view: PermalinkView = { threadHandle: command.thread };
      const subcommand = command.subcommand;
      switch (subcommand) {
        case 'samples':
        case 'samples-top-down':
        case 'samples-bottom-up':
        case 'functions':
          view.tab = 'calltree';
          view.callTreeSearch =
            command.search ?? command.functionFilters?.searchString;
          view.includeIdle = command.includeIdle;
          view.strategy = command.strategy;
          view.sampleFilters = command.sampleFilters;
          view.invertCallstack = subcommand === 'samples-bottom-up';
          break;
        case 'markers':
          view.tab = command.markerFilters?.list
            ? 'marker-table'
            : 'marker-chart';
          view.markerSearch = command.markerFilters?.searchString;
          break;
        case 'network':
          view.tab = 'network-chart';
          view.networkSearch = command.networkFilters?.searchString;
          break;
        case 'page-load':
          view.tab = 'marker-chart';
          break;
        case 'info':
        case 'list':
        case 'select':
          break;
        default:
          throw assertExhaustiveCheck(subcommand);
      }
      return view;
    }
    case 'profile':
      switch (command.subcommand) {
        case 'markers':
          return {
            threadHandle: command.markerFilters?.thread,
            tab: command.markerFilters?.list ? 'marker-table' : 'marker-chart',
            markerSearch: command.markerFilters?.searchString,
          };
        case 'info':
        case 'threads':
        case 'meta':
        case 'logs':
        case 'save':
          return {};
        default:
          throw assertExhaustiveCheck(command);
      }
    case 'marker': {
      // `marker select` has already put the marker, its threads and a marker
      // tab into the session state.
      if (command.subcommand === 'select') {
        return {};
      }
      // `marker info` can show several markers, but a view selects at most one.
      const handles =
        command.markers !== undefined
          ? expandMarkerHandleSpecs(command.markers)
          : [];
      const markerHandle =
        command.marker ?? (handles.length === 1 ? handles[0] : undefined);
      return { tab: 'marker-chart', markerHandle };
    }
    case 'function':
      return { tab: 'calltree', strategy: command.strategy };
    case 'counter':
    case 'screenshot':
    case 'sample':
    case 'strategy':
    case 'zoom':
    case 'filter':
    case 'sourcemap':
    case 'status':
    case 'permalink':
      return {};
    default:
      throw assertExhaustiveCheck(command);
  }
}
