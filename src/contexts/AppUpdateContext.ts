/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';

// The action that the user can take to start using a new version.
// - 'apply': A new version is waiting. Activate it, then reload.
// - 'applying': The new version is being activated. The page reloads when it's
//   done.
// - 'reload': Another tab activated the new version. Reload to use it.
export type AppUpdateAction = 'apply' | 'applying' | 'reload';

export type AppUpdateNotice = {
  // 'new-version-ready': A new version can be used after a reload.
  // 'updated-while-not-ready': Another tab activated a new version before this
  // page finished loading, so this page might malfunction.
  readonly kind: 'new-version-ready' | 'updated-while-not-ready';
  // This is null when reloading this page isn't safe, for example because it
  // would lose the profile data.
  readonly action: AppUpdateAction | null;
};

export type AppUpdateContextType = {
  // This is null when there's nothing to tell the user.
  readonly notice: AppUpdateNotice | null;
  readonly applyUpdate: () => void;
  readonly reloadPage: () => void;
};

export const AppUpdateContext: React.Context<AppUpdateContextType> =
  React.createContext<AppUpdateContextType>({
    notice: null,
    applyUpdate: () => {},
    reloadPage: () => {},
  });
