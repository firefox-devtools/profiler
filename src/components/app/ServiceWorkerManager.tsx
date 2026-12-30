/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import { PureComponent } from 'react';
import { Localized } from '@fluent/react';
import { Workbox } from 'workbox-window';

import explicitConnect from 'firefox-profiler/utils/connect';
import { getDataSource } from 'firefox-profiler/selectors/url-state';
import { getView } from 'firefox-profiler/selectors/app';
import type {
  State as AppState,
  DataSource,
  Phase,
} from 'firefox-profiler/types';

import type { ConnectedProps } from 'firefox-profiler/utils/connect';

import './ServiceWorkerManager.css';

// The browser checks for a new version of the service worker when a page loads,
// and otherwise at most once a day. Tabs are often kept open for longer.
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

type StateProps = {
  readonly dataSource: DataSource;
  readonly phase: Phase;
};
type Props = ConnectedProps<{}, StateProps, {}>;

type State = {
  // True once a new version controls this page.
  hasNewVersion: boolean;
  // True while the browser downloads the assets of a new version, after a
  // previous version was already installed.
  isUpdateInstalling: boolean;
};

/**
 * This component installs the service worker and checks for new versions.
 *
 * The service worker activates a new version as soon as it's installed. This
 * page keeps running the version it loaded, because the service worker keeps
 * serving the files of that version to it. The next reload, or the next
 * page that opens, loads the new version. So we don't need to tell the user
 * about new versions.
 *
 * If we got a fatal error, a new version might fix it, for example when the
 * profile uses a format version that this version doesn't understand. In that
 * case the page reloads automatically once a new version controls it.
 */
class ServiceWorkerManagerImpl extends PureComponent<Props, State> {
  override state: State = {
    hasNewVersion: false,
    isUpdateInstalling: false,
  };

  _workbox: Workbox | null = null;
  _updateCheckIntervalId: ReturnType<typeof setInterval> | null = null;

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

    wb.addEventListener('controlling', () => {
      console.log(
        '[ServiceWorker] A new version of the application controls this page.'
      );
      // Ask the new version to cache the files it doesn't need on startup.
      navigator.serviceWorker.controller?.postMessage({ type: 'CACHE_ASSETS' });
      this.setState({ hasNewVersion: true, isUpdateInstalling: false });
    });

    this._updateCheckIntervalId = setInterval(() => {
      wb.update().catch((error) => {
        // For example when the network is unavailable.
        console.warn("[ServiceWorker] Couldn't check for an update", error);
      });
    }, UPDATE_CHECK_INTERVAL_MS);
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

  override componentWillUnmount() {
    if (this._updateCheckIntervalId !== null) {
      clearInterval(this._updateCheckIntervalId);
      this._updateCheckIntervalId = null;
    }
  }

  // If we got a fatal error, a new version of the application might fix it.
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
    if (this._shouldUpdateBecauseOfError() && this.state.hasNewVersion) {
      window.location.reload();
    }
  }

  override render() {
    const { hasNewVersion, isUpdateInstalling } = this.state;

    if (
      !this._shouldUpdateBecauseOfError() ||
      !(isUpdateInstalling || hasNewVersion)
    ) {
      return null;
    }

    // Tell the user that the error page will go away on its own, so that they
    // don't reload manually while the new version is still installing.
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
}

export const ServiceWorkerManager = explicitConnect<{}, StateProps, {}>({
  mapStateToProps: (state: AppState) => ({
    phase: getView(state).phase,
    dataSource: getDataSource(state),
  }),
  component: ServiceWorkerManagerImpl,
});
