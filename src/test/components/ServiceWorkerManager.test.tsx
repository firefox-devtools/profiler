/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Provider } from 'react-redux';
import { Workbox } from 'workbox-window';

import {
  render,
  screen,
  act,
} from 'firefox-profiler/test/fixtures/testing-library';
import { ServiceWorkerManager } from '../../components/app/ServiceWorkerManager';
import { stateFromLocation } from '../../app-logic/url-handling';
import { updateUrlState, urlSetupDone } from '../../actions/app';
import { viewProfile } from '../../actions/receive-profile';
import { fatalError } from '../../actions/errors';

import { blankStore } from '../fixtures/stores';
import { getProfileFromTextSamples } from '../fixtures/profiles/processed-profile';

jest.mock('workbox-window', () => ({
  Workbox: jest.fn(),
}));

function _getSimpleProfile() {
  return getProfileFromTextSamples('A').profile;
}

describe('app/ServiceWorkerManager', () => {
  // Opt out of Flow checking for this variable because we're doing
  // unconventional things with it.
  let nativeLocation: any;
  beforeEach(() => {
    // Because of how window.location is implemented in browsers and jsdom, we
    // can't easily spy on `window.location.reload`. That's why we replace the
    // full property 'location' instead.

    nativeLocation = Object.getOwnPropertyDescriptor(window, 'location');

    // It seems node v8 doesn't let us change the value unless we delete it before.
    delete (window as any).location;
    Object.defineProperty(window, 'location', {
      value: { reload: jest.fn() },
      writable: true,
      configurable: true,
    });

    // We don't need a fullfledged service worker object because we're mocking
    // the workbox library. But we need _something_ so that the app will try to
    // add a service worker in the first place.
    (navigator as any).serviceWorker = { ready: new Promise(() => {}) };
  });

  afterEach(() => {
    process.env.NODE_ENV = 'development';
    delete process.env.ENABLE_SERVICE_WORKER;

    Object.defineProperty(window, 'location', nativeLocation);
    nativeLocation = null;

    delete (navigator as any).serviceWorker;
  });

  function setup({ isUrlSetupDone = true } = {}) {
    // Comment out this spy when you want to debug this test file.
    jest.spyOn(console, 'log').mockImplementation(() => {});

    // A fake ServiceWorkerRegistration. Workbox doesn't emit an event when an
    // update starts installing, so the component listens to the registration.
    const updateFoundListeners = new Set<() => void>();
    const registration: {
      installing: ServiceWorker | null;
      addEventListener: jest.Mock;
    } = {
      installing: null,
      addEventListener: jest.fn((eventName, callback) => {
        if (eventName === 'updatefound') {
          updateFoundListeners.add(callback);
        }
      }),
    };

    // Simulates the browser starting to install a new service worker. It
    // returns a function that changes the state of this worker.
    function startInstallingServiceWorker() {
      const stateChangeListeners = new Set<() => void>();
      const worker = {
        state: 'installing',
        addEventListener: jest.fn((eventName, callback) => {
          if (eventName === 'statechange') {
            stateChangeListeners.add(callback);
          }
        }),
      };
      registration.installing = worker as any;
      for (const listener of updateFoundListeners) {
        act(() => listener());
      }
      return (state: string) => {
        worker.state = state;
        if (registration.installing === (worker as any)) {
          registration.installing = null;
        }
        for (const listener of stateChangeListeners) {
          act(() => listener());
        }
      };
    }

    (Workbox as unknown as jest.Mock).mockImplementation(() => {
      // Constructor

      // We reimplement the event system so that we can dispatchEvent in tests
      const listenersMap = new Map<any, any>();
      return {
        register: jest.fn(() => Promise.resolve(registration)),
        update: jest.fn(() => Promise.resolve()),
        addEventListener: jest.fn((eventName, callback) => {
          const listeners = listenersMap.get(eventName) ?? new Set();
          listeners.add(callback);
          listenersMap.set(eventName, listeners);
        }),
        dispatchEvent: (eventName: string, event: object = {}) => {
          const listeners = listenersMap.get(eventName) ?? new Set();
          for (const listener of listeners) {
            act(() => {
              listener(event);
            });
          }
        },
      };
    });

    function navigateToStoreLoadingPage() {
      const newUrlState = stateFromLocation({
        pathname: '/public/ThisIsAFakeHash/calltree',
        search: '',
        hash: '',
      });
      act(() => {
        store.dispatch(updateUrlState(newUrlState));
      });
    }

    function navigateToFileLoadingPage() {
      const newUrlState = stateFromLocation({
        pathname: '/from-file/',
        search: '',
        hash: '',
      });
      act(() => {
        store.dispatch(updateUrlState(newUrlState));
      });
    }

    function navigateToFromUrlLoadingPage(url: string) {
      const newUrlState = stateFromLocation({
        pathname: `/from-url/${encodeURIComponent(url)}/`,
        search: '',
        hash: '',
      });
      act(() => {
        store.dispatch(updateUrlState(newUrlState));
      });
    }

    function getWorkboxInstance() {
      const instance = (Workbox as unknown as jest.Mock).mock.results[0].value;
      return instance;
    }

    const store = blankStore();
    if (isUrlSetupDone) {
      store.dispatch(urlSetupDone());
    }

    const renderResult = render(
      <Provider store={store}>
        <ServiceWorkerManager />
      </Provider>
    );

    // Simulates a new version of the service worker taking control of the page.
    function activateNewVersion() {
      (navigator as any).serviceWorker.controller = { postMessage: jest.fn() };
      getWorkboxInstance().dispatchEvent('controlling');
    }

    return {
      ...renderResult,
      activateNewVersion,
      navigateToStoreLoadingPage,
      navigateToFileLoadingPage,
      navigateToFromUrlLoadingPage,
      dispatch: store.dispatch,
      getWorkboxInstance,
      registration,
      startInstallingServiceWorker,
      // register() is asynchronous.
      waitForRegistration: () =>
        act(() => getWorkboxInstance().register.mock.results[0].value),
    };
  }

  it('does not register a service worker in the development environment', () => {
    setup();
    expect(Workbox).not.toHaveBeenCalled();
  });

  it('does not register a service worker in a local production build', () => {
    process.env.NODE_ENV = 'production';
    process.env.ENABLE_SERVICE_WORKER = 'false';

    setup();
    expect(Workbox).not.toHaveBeenCalled();
  });

  it('asks a new version to cache its remaining files when it takes control', () => {
    process.env.NODE_ENV = 'production';

    const { activateNewVersion } = setup();
    expect(Workbox).toHaveBeenCalledWith('/sw.js', {
      updateViaCache: 'none',
    });
    activateNewVersion();
    expect(
      (navigator as any).serviceWorker.controller.postMessage
    ).toHaveBeenCalledWith({ type: 'CACHE_ASSETS' });
  });

  it('checks for an update periodically', () => {
    jest.useFakeTimers();
    try {
      process.env.NODE_ENV = 'production';

      const { getWorkboxInstance, unmount } = setup();
      const instance = getWorkboxInstance();
      expect(instance.update).not.toHaveBeenCalled();

      jest.advanceTimersByTime(60 * 60 * 1000);
      expect(instance.update).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(60 * 60 * 1000);
      expect(instance.update).toHaveBeenCalledTimes(2);

      unmount();
      jest.advanceTimersByTime(60 * 60 * 1000);
      expect(instance.update).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not show anything when a new version takes control in the home', () => {
    process.env.NODE_ENV = 'production';

    const { container, activateNewVersion } = setup();
    activateNewVersion();
    expect(container).toBeEmptyDOMElement();
    expect(window.location.reload).not.toHaveBeenCalled();
  });

  it('does not show anything when a new version takes control while viewing a profile', async () => {
    process.env.NODE_ENV = 'production';

    const {
      container,
      dispatch,
      activateNewVersion,
      navigateToStoreLoadingPage,
    } = setup();
    navigateToStoreLoadingPage();
    await act(() => dispatch(viewProfile(_getSimpleProfile())));
    activateNewVersion();
    expect(container).toBeEmptyDOMElement();
    expect(window.location.reload).not.toHaveBeenCalled();
  });

  describe('automatic reloading', () => {
    it('reloads after an error if a new version took control while the profile was loading', () => {
      process.env.NODE_ENV = 'production';

      const { dispatch, activateNewVersion, navigateToFromUrlLoadingPage } =
        setup({ isUrlSetupDone: false });
      navigateToFromUrlLoadingPage('https://example.com/profile.json');

      activateNewVersion();
      expect(window.location.reload).not.toHaveBeenCalled();

      // Then the profile fails to load. The new version might fix it.
      act(() => {
        dispatch(fatalError(new Error('Error while loading profile')));
      });
      expect(window.location.reload).toHaveBeenCalledTimes(1);
    });

    it('reloads the application automatically after an error once the new version takes control', async () => {
      process.env.NODE_ENV = 'production';
      (navigator as any).serviceWorker.controller = { postMessage: jest.fn() };

      const {
        dispatch,
        activateNewVersion,
        startInstallingServiceWorker,
        waitForRegistration,
      } = setup();
      await waitForRegistration();

      act(() => {
        dispatch(fatalError(new Error('Error while loading profile')));
      });
      expect(window.location.reload).not.toHaveBeenCalled();
      expect(screen.queryByText(/being installed/)).not.toBeInTheDocument();

      const setWorkerState = startInstallingServiceWorker();
      expect(screen.getByText(/being installed/)).toBeInTheDocument();
      setWorkerState('installed');
      // We need to wait until the new version controls the page, otherwise the
      // reload could load the old version again.
      expect(window.location.reload).not.toHaveBeenCalled();
      expect(screen.getByText(/being installed/)).toBeInTheDocument();

      activateNewVersion();
      expect(window.location.reload).toHaveBeenCalledTimes(1);
    });

    it('shows the updating notice if the update started before the registration completed', async () => {
      process.env.NODE_ENV = 'production';
      (navigator as any).serviceWorker.controller = {};

      const { dispatch, registration, waitForRegistration } = setup();
      registration.installing = { addEventListener: jest.fn() } as any;
      act(() => {
        dispatch(fatalError(new Error('Error while loading profile')));
      });
      expect(screen.queryByText(/being installed/)).not.toBeInTheDocument();

      await waitForRegistration();
      expect(screen.getByText(/being installed/)).toBeInTheDocument();
    });

    it('does not show the updating notice for the first installation', async () => {
      process.env.NODE_ENV = 'production';

      const { dispatch, startInstallingServiceWorker, waitForRegistration } =
        setup();
      await waitForRegistration();

      act(() => {
        dispatch(fatalError(new Error('Error while loading profile')));
      });
      startInstallingServiceWorker();
      expect(screen.queryByText(/being installed/)).not.toBeInTheDocument();
    });

    it('hides the updating notice if the installation fails', async () => {
      process.env.NODE_ENV = 'production';
      (navigator as any).serviceWorker.controller = {};

      const { dispatch, startInstallingServiceWorker, waitForRegistration } =
        setup();
      await waitForRegistration();

      act(() => {
        dispatch(fatalError(new Error('Error while loading profile')));
      });
      const setWorkerState = startInstallingServiceWorker();
      expect(screen.getByText(/being installed/)).toBeInTheDocument();
      setWorkerState('redundant');
      expect(screen.queryByText(/being installed/)).not.toBeInTheDocument();
      expect(window.location.reload).not.toHaveBeenCalled();
    });

    it('reloads the application automatically after an error if a new version took control before', () => {
      process.env.NODE_ENV = 'production';

      const { dispatch, activateNewVersion } = setup();

      activateNewVersion();
      expect(window.location.reload).not.toHaveBeenCalled();
      act(() => {
        dispatch(fatalError(new Error('Error while loading profile')));
      });
      expect(window.location.reload).toHaveBeenCalled();
    });

    it('does not reload if the dataSource is from-file', async () => {
      process.env.NODE_ENV = 'production';
      (navigator as any).serviceWorker.controller = {};

      const {
        navigateToFileLoadingPage,
        dispatch,
        activateNewVersion,
        startInstallingServiceWorker,
        waitForRegistration,
      } = setup();
      navigateToFileLoadingPage();
      await waitForRegistration();

      act(() => {
        dispatch(fatalError(new Error('Error while loading profile')));
      });
      startInstallingServiceWorker();
      expect(screen.queryByText(/being installed/)).not.toBeInTheDocument();
      activateNewVersion();
      expect(window.location.reload).not.toHaveBeenCalled();
    });
  });
});
