/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import profileView from './profile-view';
import app from './app';
import urlState from './url-state';
import icons from './icons';
import zippedProfiles from './zipped-profiles';
import publish from './publish';
import code from './code';
import chat from './chat';
import { combineReducers } from 'redux';
import type { Reducer, State } from 'firefox-profiler/types';

/**
 * This function provides a mechanism to swap out to an old state that we have
 * retained.
 */
const wrapReducerInResetter = (
  regularRootReducer: Reducer<State>
): Reducer<State> => {
  return (state, action) => {
    switch (action.type) {
      case 'REVERT_TO_PRE_PUBLISHED_STATE':
        // The chat state isn't brought back: its turn may be gone, and a
        // running one would write into the old conversation.
        return {
          ...action.prePublishedState,
          chat: chat(state?.chat, action),
        };
      default:
        return regularRootReducer(state, action);
    }
  };
};

const rootReducer: Reducer<State> = wrapReducerInResetter(
  combineReducers({
    app,
    profileView,
    urlState,
    icons,
    zippedProfiles,
    publish,
    code,
    chat,
  })
);

export default rootReducer;
