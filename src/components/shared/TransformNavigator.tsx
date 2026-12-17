/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import memoize from 'memoize-one';
import { Localized } from '@fluent/react';
import explicitConnect from 'firefox-profiler/utils/connect';
import { selectedThreadSelectors } from 'firefox-profiler/selectors/per-thread';
import { FilterNavigatorBar } from './FilterNavigatorBar';
import { popTransformsFromStack } from 'firefox-profiler/actions/profile-view';

import type { State } from 'firefox-profiler/types';
import type { TransformLabeL10nIds } from 'firefox-profiler/profile-logic/transforms';
import type { ComponentProps } from 'react';

import './TransformNavigator.css';

type Props = ComponentProps<typeof FilterNavigatorBar>;
type DispatchProps = {
  readonly onPop: Props['onPop'];
};
type StateProps = Omit<Props, keyof DispatchProps>;

const getLocalizedTransformLabels = memoize(
  (transformL10nIds: TransformLabeL10nIds[]) =>
    transformL10nIds.map((transform) => (
      <Localized
        id={transform.l10nId}
        vars={{ item: transform.item }}
        key={transform.item}
      ></Localized>
    ))
);

export const TransformNavigator = explicitConnect<
  {},
  StateProps,
  DispatchProps
>({
  mapStateToProps: (state: State) => {
    const items = getLocalizedTransformLabels(
      selectedThreadSelectors.getTransformLabelL10nIds(state)
    );

    return {
      className: 'calltreeTransformNavigator',
      items,
      selectedItem: items.length - 1,
    };
  },
  mapDispatchToProps: { onPop: popTransformsFromStack },
  component: FilterNavigatorBar,
});
