/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// These tests run src/service-worker/sw.js against in-memory fakes of the
// service worker APIs. Each deploy of the app is a set of files on a fake
// server, and loading sw.js with these files gives one version of the service
// worker. All versions share the same caches and tabs, like in a browser.

import fs from 'fs';
import path from 'path';

const ORIGIN = 'https://profiler.example';
const SW_SOURCE = fs.readFileSync(
  path.join(__dirname, '../../service-worker/sw.js'),
  'utf8'
);
const NEW_CLIENT_GRACE_PERIOD_MS = 60 * 1000;

type Files = Record<string, string>;

type Tab = {
  id: string;
  url: string;
  // False for the tabs that were loaded without a service worker.
  controlled: boolean;
};

function toUrl(request: string | { url: string }): string {
  return new URL(typeof request === 'string' ? request : request.url, ORIGIN)
    .href;
}

function withoutSearch(url: string): string {
  const result = new URL(url);
  result.search = '';
  return result.href;
}

class FakeCache {
  _entries = new Map<string, Response>();

  async match(
    request: string | { url: string },
    options: { ignoreSearch?: boolean } = {}
  ): Promise<Response | undefined> {
    const url = toUrl(request);
    for (const [key, response] of this._entries) {
      if (
        key === url ||
        (options.ignoreSearch && withoutSearch(key) === withoutSearch(url))
      ) {
        return response.clone();
      }
    }
    return undefined;
  }

  async put(request: string | { url: string }, response: Response) {
    this._entries.set(toUrl(request), response);
  }

  async keys(): Promise<Array<{ url: string }>> {
    return [...this._entries.keys()].map((url) => ({ url }));
  }

  async delete(request: string | { url: string }): Promise<boolean> {
    return this._entries.delete(toUrl(request));
  }
}

class FakeCacheStorage {
  _caches = new Map<string, FakeCache>();

  async open(name: string): Promise<FakeCache> {
    let cache = this._caches.get(name);
    if (cache === undefined) {
      cache = new FakeCache();
      this._caches.set(name, cache);
    }
    return cache;
  }

  async has(name: string): Promise<boolean> {
    return this._caches.has(name);
  }

  async keys(): Promise<string[]> {
    return [...this._caches.keys()];
  }

  async delete(name: string): Promise<boolean> {
    return this._caches.delete(name);
  }
}

function setup() {
  const caches = new FakeCacheStorage();
  let tabs: Tab[] = [];
  let deployedFiles: Files = {};
  let now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  // sw.js warns when the network fails, which some tests do on purpose.
  jest.spyOn(console, 'warn').mockImplementation(() => {});

  // Like Netlify: missing files are answered with index.html.
  async function fetchFromServer(
    request: string | { url: string }
  ): Promise<Response> {
    const { pathname } = new URL(toUrl(request));
    const filePath = pathname in deployedFiles ? pathname : '/index.html';
    return new Response(deployedFiles[filePath], {
      headers: {
        'Content-Type': filePath.endsWith('.html')
          ? 'text/html'
          : 'text/javascript',
      },
    });
  }

  type ServiceWorker = ReturnType<typeof loadServiceWorker>;

  function loadServiceWorker(version: string, files: Files) {
    // Like scripts/lib/build-service-worker.mjs, which leaves out the docs.
    const assets = Object.entries(files)
      .filter(([url]) => !url.startsWith('/docs/'))
      .map(([url, content]) => ({
        url,
        revision: content,
        isStartupFile: !url.includes('chunk'),
      }));
    const listeners = new Map<string, (event: any) => void>();
    const self = {
      location: new URL(`${ORIGIN}/sw.js`),
      registration: { scope: `${ORIGIN}/` },
      clients: {
        matchAll: async ({
          includeUncontrolled = false,
        }: { includeUncontrolled?: boolean } = {}) =>
          tabs
            .filter((tab) => includeUncontrolled || tab.controlled)
            .map(({ id, url }) => ({ id, url })),
      },
      skipWaiting: jest.fn(),
      addEventListener: (type: string, listener: (event: any) => void) => {
        listeners.set(type, listener);
      },
    };
    // Run sw.js with the globals of a service worker, and with the values that
    // the build injects.
    // eslint-disable-next-line typescript/no-implied-eval
    new Function('self', 'caches', 'fetch', 'ASSETS', 'VERSION', SW_SOURCE)(
      self,
      caches,
      fetchFromServer,
      assets,
      version
    );

    async function dispatch(type: string, properties: object = {}) {
      const promises: Array<Promise<unknown>> = [];
      let responsePromise: Promise<Response> | undefined;
      const event = {
        ...properties,
        waitUntil: (promise: Promise<unknown>) => promises.push(promise),
        respondWith: (promise: Promise<Response>) => {
          responsePromise = promise;
        },
      };
      const listener = listeners.get(type);
      if (listener === undefined) {
        throw new Error(`No listener for ${type}`);
      }
      listener(event);
      const response = await responsePromise;
      // waitUntil can be called while the response is computed.
      while (promises.length > 0) {
        await promises.shift();
      }
      return response;
    }

    return {
      self,
      dispatch,
      // Returns the text that the page receives. Requests that the service
      // worker doesn't answer go to the server.
      async fetch(
        pathname: string,
        { mode = 'cors', resultingClientId = '' } = {}
      ): Promise<string> {
        const request = { url: ORIGIN + pathname, method: 'GET', mode };
        const response =
          (await dispatch('fetch', { request, resultingClientId })) ??
          (await fetchFromServer(request));
        return response.text();
      },
    };
  }

  // Deploys a version and lets the browser install and activate its service
  // worker. Returns the service worker.
  async function deploy(version: string, files: Files): Promise<ServiceWorker> {
    // Versions are installed one after another.
    now += 1000;
    deployedFiles = files;
    const sw = loadServiceWorker(version, files);
    await sw.dispatch('install');
    expect(sw.self.skipWaiting).toHaveBeenCalled();
    await sw.dispatch('activate');
    // The page asks the new version to cache the files it doesn't need on
    // startup.
    await sw.dispatch('message', { data: { type: 'CACHE_ASSETS' } });
    return sw;
  }

  let nextTabId = 1;
  async function openTab(sw: ServiceWorker, pathname = '/'): Promise<Tab> {
    const tab = { id: `tab${nextTabId++}`, url: ORIGIN + pathname };
    await sw.fetch(pathname, { mode: 'navigate', resultingClientId: tab.id });
    tabs.push({ ...tab, controlled: true });
    return { ...tab, controlled: true };
  }

  // Adds an open tab that the service worker never saw loading, for example a
  // tab of a version from before the records existed.
  function addUnrecordedTab({ controlled }: { controlled: boolean }) {
    tabs.push({ id: `tab${nextTabId++}`, url: `${ORIGIN}/`, controlled });
  }

  // Like a deploy of the workbox-based service worker, which used the same
  // cache keys, with an open tab of that version.
  async function addWorkboxTab(files: Files) {
    deployedFiles = files;
    const cache = await caches.open(`workbox-precache-v2-${ORIGIN}/`);
    for (const [url, content] of Object.entries(files)) {
      await cache.put(
        `${ORIGIN}${url}?__WB_REVISION__=${content}`,
        new Response(content)
      );
    }
    addUnrecordedTab({ controlled: true });
  }

  function closeTab(tab: Tab) {
    tabs = tabs.filter(({ id }) => id !== tab.id);
  }

  async function isCached(pathname: string): Promise<boolean> {
    const cache = await caches.open('assets');
    const response = await cache.match(ORIGIN + pathname, {
      ignoreSearch: true,
    });
    return response !== undefined;
  }

  return {
    deploy,
    openTab,
    addUnrecordedTab,
    addWorkboxTab,
    closeTab,
    isCached,
    advanceTime: (ms: number) => {
      now += ms;
    },
  };
}

// The files of a deploy: index.html, a main bundle loaded on startup, and a
// chunk that is only cached in the background.
function makeFiles(name: string, hash: string): Files {
  return {
    '/index.html': `<!doctype html>index of ${name}`,
    [`/index-${hash}.js`]: `main bundle of ${name}`,
    [`/chunk-${hash}.js`]: `chunk of ${name}`,
  };
}
const FILES_A = makeFiles('A', 'AAAAAAAA');
const FILES_B = makeFiles('B', 'BBBBBBBB');
const FILES_C = makeFiles('C', 'CCCCCCCC');
const FILES_D = makeFiles('D', 'DDDDDDDD');

describe('service worker', function () {
  it('answers navigations with the index.html of its version', async function () {
    const { deploy } = setup();
    const sw = await deploy('A', FILES_A);
    expect(await sw.fetch('/public/abc/calltree/', { mode: 'navigate' })).toBe(
      FILES_A['/index.html']
    );
  });

  it('leaves the navigations to the docs to the server', async function () {
    const { deploy } = setup();
    const sw = await deploy('A', { ...FILES_A, '/docs/index.html': 'docs' });
    expect(await sw.fetch('/docs/index.html', { mode: 'navigate' })).toBe(
      'docs'
    );
  });

  it('serves the files of the version that a tab runs, until the tab is closed', async function () {
    const { deploy, openTab, closeTab, isCached, advanceTime } = setup();
    const swA = await deploy('A', FILES_A);
    const tab = await openTab(swA);

    // The server now only has B's files, but the tab of A can still load its
    // chunk.
    const swB = await deploy('B', FILES_B);
    expect(await swB.fetch('/chunk-AAAAAAAA.js')).toBe('chunk of A');

    closeTab(tab);
    advanceTime(NEW_CLIENT_GRACE_PERIOD_MS);
    const swC = await deploy('C', FILES_C);
    expect(await isCached('/chunk-AAAAAAAA.js')).toBe(false);
    expect(await isCached('/chunk-BBBBBBBB.js')).toBe(false);
    expect(await isCached('/chunk-CCCCCCCC.js')).toBe(true);
    // Like the server, it answers with index.html.
    expect(await swC.fetch('/chunk-AAAAAAAA.js')).toBe(FILES_C['/index.html']);
  });

  it('serves the files without a hash that a tab of another version uses', async function () {
    const { deploy, openTab } = setup();
    const swA = await deploy('A', {
      ...FILES_A,
      '/mappings.wasm': 'wasm of A',
    });
    await openTab(swA);

    const swB = await deploy('B', {
      ...FILES_B,
      '/mappings-BBBBBBBB.wasm': 'wasm of B',
    });
    expect(await swB.fetch('/mappings.wasm')).toBe('wasm of A');
  });

  it('keeps the files of the workbox version while its tabs are open', async function () {
    const { deploy, addWorkboxTab, isCached } = setup();
    await addWorkboxTab(FILES_A);

    const swB = await deploy('B', FILES_B);
    expect(await swB.fetch('/chunk-AAAAAAAA.js')).toBe('chunk of A');
    expect(await isCached('/chunk-BBBBBBBB.js')).toBe(true);
  });

  it('keeps the files of a new tab that is not listed yet', async function () {
    const { deploy, openTab, closeTab, isCached, advanceTime } = setup();
    const swA = await deploy('A', FILES_A);
    // The tab is still loading, so clients.matchAll() doesn't list it.
    closeTab(await openTab(swA));

    await deploy('B', FILES_B);
    expect(await isCached('/chunk-AAAAAAAA.js')).toBe(true);

    advanceTime(NEW_CLIENT_GRACE_PERIOD_MS);
    await deploy('C', FILES_C);
    expect(await isCached('/chunk-AAAAAAAA.js')).toBe(false);
  });

  it('keeps all files while a controlled tab without a record is open', async function () {
    const { deploy, addUnrecordedTab, isCached, advanceTime } = setup();
    await deploy('A', FILES_A);
    addUnrecordedTab({ controlled: true });

    advanceTime(NEW_CLIENT_GRACE_PERIOD_MS);
    await deploy('B', FILES_B);
    await deploy('C', FILES_C);
    expect(await isCached('/chunk-AAAAAAAA.js')).toBe(true);
    expect(await isCached('/chunk-BBBBBBBB.js')).toBe(true);
  });

  it('ignores the tabs that were loaded without a service worker', async function () {
    const { deploy, addUnrecordedTab, isCached, advanceTime } = setup();
    addUnrecordedTab({ controlled: false });
    await deploy('A', FILES_A);

    advanceTime(NEW_CLIENT_GRACE_PERIOD_MS);
    await deploy('B', FILES_B);
    expect(await isCached('/chunk-AAAAAAAA.js')).toBe(false);
  });

  it('keeps at most one version for a tab whose page came from the server', async function () {
    const { deploy, openTab, isCached, advanceTime } = setup();
    await deploy('A', FILES_A);
    const swB = await deploy('B', {
      ...FILES_B,
      '/docs/index.html': 'docs',
    });
    await openTab(swB, '/docs/index.html');

    advanceTime(NEW_CLIENT_GRACE_PERIOD_MS);
    await deploy('C', FILES_C);
    await deploy('D', FILES_D);
    expect(await isCached('/chunk-AAAAAAAA.js')).toBe(false);
    expect(await isCached('/chunk-BBBBBBBB.js')).toBe(true);
    expect(await isCached('/chunk-CCCCCCCC.js')).toBe(false);
    expect(await isCached('/chunk-DDDDDDDD.js')).toBe(true);
  });
});
