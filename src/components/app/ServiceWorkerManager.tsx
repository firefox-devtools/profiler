/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import * as React from 'react';
import { PureComponent } from 'react';
import { Localized } from '@fluent/react';
import { Workbox } from 'workbox-window';
import memoize from 'memoize-one';

import { isLocalURL } from 'firefox-profiler/utils/url';
import explicitConnect from 'firefox-profiler/utils/connect';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';
import {
  getDataSource,
  getProfileUrl,
} from 'firefox-profiler/selectors/url-state';
import { getView, getUrlSetupPhase } from 'firefox-profiler/selectors/app';
import { getSymbolicationStatus } from 'firefox-profiler/selectors/profile';
import { AppUpdateContext } from 'firefox-profiler/contexts/AppUpdateContext';
import type {
  AppUpdateAction,
  AppUpdateContextType,
  AppUpdateNotice,
} from 'firefox-profiler/contexts/AppUpdateContext';
import type {
  State as AppState,
  DataSource,
  Phase,
  SymbolicationStatus,
  UrlSetupPhase,
} from 'firefox-profiler/types';

import type { ConnectedProps } from 'firefox-profiler/utils/connect';

import './ServiceWorkerManager.css';

type StateProps = {
  readonly dataSource: DataSource;
  readonly profileUrl: string;
  readonly phase: Phase;
  readonly symbolicationStatus: SymbolicationStatus;
  readonly urlSetupPhase: UrlSetupPhase;
};
type OwnProps = {
  readonly children: React.ReactNode;
};
type Props = ConnectedProps<OwnProps, StateProps, {}>;

type InstallStatus = 'pending' | 'activating' | 'controlling' | 'idle';
type State = {
  installStatus: InstallStatus;
  // True once a new version has been downloaded.
  hasNewVersion: boolean;
  updatedWhileNotReady: boolean;
  // True while the browser downloads the assets of a new version, after a
  // previous version was already installed.
  isUpdateInstalling: boolean;
};

/**
 * This component is responsible for installing and updating the service worker.
 * When a new version is ready and we're in a state that would accept a reload,
 * it provides an AppUpdateContext notice to its descendants. The settings menu
 * shows this notice, so that the user can switch to the new service worker and
 * reload the page.
 *
 * Here are some assumptions:
 * - The browser checks for an update (in background) only when registering the
 *   SW, when the webapp starts up. There are other cases where this happens but
 *   this is more rare, especially for us where there's not much network traffic.
 * - By the time we have a symbolicated profile displayed, everything that
 *   should be downloaded is already downloaded.
 *
 * This means that we can force the new service worker at that time: this
 * shouldn't disturb other open tabs that are probably fully loaded already, nor
 * this current tab that is also fully loaded.
 *
 * If we didn't force the new service worker, then, to update, the user would
 * have to close all tabs first. This is not very nice, especially that it's
 * common that our users have several tabs open.
 *
 * We decided to force the new service worker only when the user clicks the
 * reload button. Here is why:
 * - As said above, it's common that our users have several tabs open.
 * - Other tabs will likely be "fully loaded".
 * - Therefore other tabs will trigger the update, even though the current tab
 *   isn't ready.
 * That's why the conscious user action is useful: 1/ this gives an "artisanal"
 * timeout, which could allow the symbolication to finish, and 2/ the user knows
 * something happens and is in control of it.
 *
 * But be wary that this breaks the F5 capability: the user will _have_ to
 * click the button to update (or close all tabs like said above).
 *
 * In the future we could store "processing in progress" profiles in a local
 * indexeddb. Then it would be easy to reload the page in case some module
 * loading fails, and resume the process after the reload.
 */

class ServiceWorkerManagerImpl extends PureComponent<Props, State> {
  override state: State = {
    installStatus: 'idle',
    hasNewVersion: false,
    updatedWhileNotReady: false,
    isUpdateInstalling: false,
  };

  _workbox: Workbox | null = null;

  _installServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      return;
    }

    const wb = (this._workbox = new Workbox('/sw.js', {
      // With this option, all scripts, including imported scripts, will be
      // requested bypassing HTTP cache, to determine if an update is needed.
      // The default is to bypass cache only for the serviceworker script but
      // otherwise use the cache for the imported scripts, this property changes
      // this behavior. sw.js doesn't import scripts at the moment, but this
      // keeps it safe if it starts importing files without hashed names.
      // For more information and background, see:
      // - discussion in https://github.com/w3c/ServiceWorker/issues/106
      // - chrome update in https://developer.chrome.com/blog/fresher-sw/
      // - step 8.21 in https://w3c.github.io/ServiceWorker/#update-algorithm
      updateViaCache: 'none',
    }));
    wb.register().then((registration) => {
      if (registration) {
        this._watchUpdateInstallation(registration);
      }
    });

    navigator.serviceWorker.ready.then((registration) => {
      // The service worker only caches the startup files when installing. Now
      // that the app has started, ask it to cache the remaining files so that
      // the app works offline later.
      registration.active?.postMessage({ type: 'CACHE_ASSETS' });
    });

    wb.addEventListener('waiting', (event) => {
      // Update is ready to be applied.
      console.log(
        '[ServiceWorker] We have downloaded the new assets and we are ready to go.'
      );
      // Applying it might only happen once we're offline.
      event.sw?.postMessage({ type: 'CACHE_ASSETS' });
      this.setState({
        installStatus: 'pending',
        hasNewVersion: true,
        isUpdateInstalling: false,
      });
    });

    wb.addEventListener('controlling', () => {
      // The update could have been triggered by this tab or another tab.
      // We distinguish these cases by looking at this.state.installStatus.
      console.log(
        '[ServiceWorker] The new version of the application has started handling the fetch requests.'
      );

      if (this.state.installStatus === 'activating') {
        // In this page the user clicked on the "Apply and reload" button.
        this.reloadPage();
        return;
      }

      // In another page, the user clicked on the "Apply and reload" button.

      const ready =
        this.props.urlSetupPhase === 'done' &&
        (!this._hasDataSourceProfile() || this._isProfileLoadedAndReady());

      this.setState({
        installStatus: 'controlling',
        // But if we weren't quite ready, we should write it in the notice.
        updatedWhileNotReady: !ready,
      });
    });
  }

  // Workbox never emits its 'installing' event: it only starts listening to the
  // state changes of a new service worker once that worker is already
  // installing. That's why we watch the registration directly.
  _watchUpdateInstallation(registration: ServiceWorkerRegistration) {
    const onUpdateFound = () => {
      const installingWorker = registration.installing;
      // Without a controller, this is the first installation, not an update.
      if (!installingWorker || !navigator.serviceWorker.controller) {
        return;
      }
      console.log(
        '[ServiceWorker] An update has been found and the browser is downloading the new assets.'
      );
      this.setState({ isUpdateInstalling: true });
      installingWorker.addEventListener('statechange', () => {
        if (installingWorker.state === 'redundant') {
          // The installation failed, or the new service worker was superseded.
          this.setState({ isUpdateInstalling: false });
        }
      });
    };

    registration.addEventListener('updatefound', onUpdateFound);
    // The installation might have started before register() resolved.
    onUpdateFound();
  }

  _hasDataSourceProfile(): boolean {
    const { dataSource } = this.props;

    // We use a switch here, to make sure that when somebody adds a new
    // dataSource, we'll get a flow error if they forget to update here. This is
    // important because it's not obvious which case new datasources will fall
    // into.
    switch (dataSource) {
      case 'none':
      case 'uploaded-recordings':
        return false;
      case 'from-file':
      case 'from-browser':
      case 'from-post-message':
      case 'unpublished':
      case 'public':
      case 'from-url':
      case 'compare':
      case 'local':
        return true;
      default:
        throw assertExhaustiveCheck(dataSource);
    }
  }

  // This function checks whether the profile is fully loaded.
  _isProfileLoadedAndReady(): boolean {
    const { phase, symbolicationStatus } = this.props;

    if (phase !== 'DATA_LOADED') {
      // Note we don't use a switch for the phase because it has a lot of
      // different values and won't likely change often. Hopefully this comment
      // won't age badly.
      return false;
    }

    switch (symbolicationStatus) {
      case 'DONE':
        return true;
      case 'SYMBOLICATING':
        return false;
      default:
        throw assertExhaustiveCheck(symbolicationStatus);
    }
  }

  // This function checks whether we can safely update the service worker,
  // using the state of the running application.
  _canUpdateServiceWorker(): boolean {
    const { dataSource, profileUrl, urlSetupPhase } = this.props;

    if (urlSetupPhase !== 'done') {
      // The dataSource isn't known before the URL setup is done. It still has
      // its default value 'none'.
      return false;
    }

    // We use a switch here, to make sure that when somebody adds a new
    // dataSource, we'll get a flow error if they forget to update here. This is
    // important because it's not obvious which case new datasources will fall
    // into.
    switch (dataSource) {
      case 'none':
      case 'uploaded-recordings':
        // These datasources have no profile loaded, we can update it right away.
        return true;
      case 'from-file':
      case 'from-browser':
      case 'from-post-message':
      case 'unpublished':
        // We should not propose to reload the page for these data sources,
        // because we'd lose the data.
        return false;
      case 'from-url':
        // If loaded from localhost, don't propose to reload the page as the
        // server may no longer be running:
        if (isLocalURL(profileUrl)) {
          return false;
        }
      // falls through
      case 'public':
      case 'compare':
      case 'local':
        // Before updating the service worker, we need to make sure the profile
        // is ready -- which means we won't need to download anything more.
        return this._isProfileLoadedAndReady();
      default:
        throw assertExhaustiveCheck(dataSource);
    }
  }

  override componentDidMount() {
    if (
      process.env.NODE_ENV === 'production' &&
      process.env.ENABLE_SERVICE_WORKER !== 'false' &&
      // Do not install the service worker for l10n branch so localizers can see
      // the changes easily with a single refresh. This variable is added by
      // esbuild's define option.
      !AVAILABLE_STAGING_LOCALES
    ) {
      this._installServiceWorker();
    }
  }

  // If we got a fatal error, a new version of the application might fix it,
  // for example when the profile uses a format version that this version
  // doesn't understand. In that case we update automatically.
  _shouldUpdateBecauseOfError(): boolean {
    const { phase, dataSource } = this.props;
    return (
      this._workbox !== null &&
      phase === 'FATAL_ERROR' &&
      // We can't reload and keep the context for this dataSource.
      dataSource !== 'from-file'
    );
  }

  override componentDidUpdate() {
    if (!this._shouldUpdateBecauseOfError()) {
      return;
    }

    switch (this.state.installStatus) {
      case 'pending':
        // The new version is waiting. Activate it; the 'controlling' handler
        // reloads the page once the new version controls it. Reloading before
        // that could load the old version again.
        this.applyServiceWorkerUpdate();
        break;
      case 'controlling':
        // Another tab already applied the new version.
        this.reloadPage();
        break;
      case 'idle':
      case 'activating':
        break;
      default:
        throw assertExhaustiveCheck(this.state.installStatus);
    }
  }

  applyServiceWorkerUpdate = () => {
    const wb = this._workbox;
    if (wb) {
      this.setState({ installStatus: 'activating' });
      wb.messageSkipWaiting();
    }
  };

  reloadPage = () => {
    window.location.reload();
  };

  _getAction(): AppUpdateAction | null {
    if (!this._canUpdateServiceWorker()) {
      return null;
    }
    const { installStatus } = this.state;
    switch (installStatus) {
      case 'pending':
        return 'apply';
      case 'activating':
        return 'applying';
      case 'controlling':
        // Another tab applied the new service worker.
        return 'reload';
      case 'idle':
        return null;
      default:
        throw assertExhaustiveCheck(installStatus);
    }
  }

  _getNotice(): AppUpdateNotice | null {
    const { hasNewVersion, updatedWhileNotReady } = this.state;
    if (!hasNewVersion) {
      return null;
    }

    const action = this._getAction();
    if (updatedWhileNotReady) {
      // The user updated the service worker from another tab, before this tab
      // was fully loaded. There may be problems if we need to load some
      // resources, for example the demangling wasm module.
      return { kind: 'updated-while-not-ready', action };
    }

    if (action === null) {
      // The state in the current tab shows that we're not ready to update.
      return null;
    }
    return { kind: 'new-version-ready', action };
  }

  // The context value needs a stable identity, so that the consumers don't
  // rerender needlessly.
  _getContextValue = memoize(
    (
      kind: AppUpdateNotice['kind'] | null,
      action: AppUpdateAction | null
    ): AppUpdateContextType => ({
      notice: kind === null ? null : { kind, action },
      applyUpdate: this.applyServiceWorkerUpdate,
      reloadPage: this.reloadPage,
    })
  );

  _renderUpdatingAfterErrorNotice() {
    const { isUpdateInstalling, installStatus } = this.state;

    if (
      !this._shouldUpdateBecauseOfError() ||
      (!isUpdateInstalling && installStatus === 'idle')
    ) {
      return null;
    }

    // Tell the user that the error page will go away on its own, so that
    // they don't reload manually. A manual reload keeps the old version.
    return (
      <div className="serviceworker-ready-notice-wrapper">
        {/* We use the wrapper to horizontally center the notice */}
        <div className="photon-message-bar serviceworker-ready-notice">
          <div className="photon-message-bar-inner-content">
            <div className="photon-message-bar-inner-text">
              <Localized id="ServiceWorkerManager--updating-after-error">
                A new version of the application is being installed. The page
                will reload automatically when it’s ready.
              </Localized>
            </div>
          </div>
        </div>
      </div>
    );
  }

  override render() {
    const notice = this._getNotice();
    const contextValue = this._getContextValue(
      notice ? notice.kind : null,
      notice ? notice.action : null
    );
    return (
      <AppUpdateContext.Provider value={contextValue}>
        {this._renderUpdatingAfterErrorNotice()}
        {this.props.children}
      </AppUpdateContext.Provider>
    );
  }
}

/**
 * This shows the AppUpdateContext notice in the settings menu panel.
 */
export function ServiceWorkerUpdateNotice() {
  const { notice, applyUpdate, reloadPage } =
    React.useContext(AppUpdateContext);
  if (notice === null) {
    return null;
  }

  const isWarning = notice.kind === 'updated-while-not-ready';
  return (
    <div
      className={
        isWarning
          ? 'serviceWorkerUpdateNotice serviceWorkerUpdateNotice--warning'
          : 'serviceWorkerUpdateNotice'
      }
    >
      <p className="serviceWorkerUpdateNoticeText">
        {isWarning ? (
          <Localized id="ServiceWorkerManager--updated-while-not-ready">
            A new version of the application was applied before this page was
            fully loaded. You might see malfunctions.
          </Localized>
        ) : (
          <Localized id="ServiceWorkerManager--new-version-is-ready">
            A new version of the application has been downloaded and is ready to
            use.
          </Localized>
        )}
      </p>
      {notice.action === null ? null : (
        <ServiceWorkerUpdateButton
          action={notice.action}
          applyUpdate={applyUpdate}
          reloadPage={reloadPage}
        />
      )}
    </div>
  );
}

function ServiceWorkerUpdateButton({
  action,
  applyUpdate,
  reloadPage,
}: {
  readonly action: AppUpdateAction;
  readonly applyUpdate: () => void;
  readonly reloadPage: () => void;
}) {
  const className =
    'photon-button photon-button-primary photon-button-micro serviceWorkerUpdateNoticeButton';
  switch (action) {
    case 'applying':
      return (
        <Localized id="ServiceWorkerManager--applying-button">
          <button className={className} type="button" disabled>
            Applying…
          </button>
        </Localized>
      );
    case 'apply':
      return (
        <Localized id="ServiceWorkerManager--pending-button">
          <button className={className} type="button" onClick={applyUpdate}>
            Apply and reload
          </button>
        </Localized>
      );
    case 'reload':
      return (
        <Localized id="ServiceWorkerManager--installed-button">
          <button className={className} type="button" onClick={reloadPage}>
            Reload the application
          </button>
        </Localized>
      );
    default:
      throw assertExhaustiveCheck(action);
  }
}

export const ServiceWorkerManager = explicitConnect<OwnProps, StateProps, {}>({
  mapStateToProps: (state: AppState) => ({
    phase: getView(state).phase,
    dataSource: getDataSource(state),
    profileUrl: getProfileUrl(state),
    symbolicationStatus: getSymbolicationStatus(state),
    urlSetupPhase: getUrlSetupPhase(state),
  }),
  component: ServiceWorkerManagerImpl,
});
