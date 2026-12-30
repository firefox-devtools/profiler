/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import { Provider } from 'react-redux';

import {
  render,
  screen,
  act,
} from 'firefox-profiler/test/fixtures/testing-library';
import { MarkerSidebar } from '../../components/sidebar/MarkerSidebar';
import { changeSelectedMarker } from '../../actions/profile-view';

import { storeWithProfile } from '../fixtures/stores';
import {
  getMarkerTableProfile,
  getProfileWithMarkers,
} from '../fixtures/profiles/processed-profile';

describe('MarkerSidebar', function () {
  function setup() {
    const profile = getMarkerTableProfile();
    const store = storeWithProfile(profile);

    const renderResult = render(
      <Provider store={store}>
        <MarkerSidebar />
      </Provider>
    );
    return {
      ...renderResult,
      ...store,
      profile,
    };
  }

  it('matches the snapshots when displaying data about the currently selected node', () => {
    const { dispatch, profile, container } = setup();

    act(() => {
      dispatch(
        changeSelectedMarker(
          0,
          profile.threads[0].markers.data.findIndex(
            (data) => data && data.type === 'IPC'
          )
        )
      );
    });

    expect(container.firstChild).toMatchSnapshot();
  });

  it('shows marker schema time fields relative to the profile start', () => {
    const profile = getProfileWithMarkers([
      [
        'Custom',
        1000,
        null,
        { type: 'Custom', happenedAt: 1005, took: 5 } as any,
      ],
    ]);
    profile.meta.markerSchema = [
      ...profile.meta.markerSchema,
      {
        name: 'Custom',
        display: ['marker-table'],
        fields: [
          { key: 'happenedAt', label: 'Happened at', format: 'time' },
          { key: 'took', label: 'Took', format: 'duration' },
        ],
      },
    ];
    const store = storeWithProfile(profile);
    render(
      <Provider store={store}>
        <MarkerSidebar />
      </Provider>
    );

    act(() => {
      store.dispatch(changeSelectedMarker(0, 0));
    });

    expect(screen.getByText('Happened at:').nextSibling).toHaveTextContent(
      '5ms'
    );
    expect(screen.getByText('Took:').nextSibling).toHaveTextContent('5ms');
  });
});
