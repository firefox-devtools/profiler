/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The service worker. It serves the app files cache-first, and answers
// navigations with index.html (SPA fallback).
//
// Installing only caches the files needed to start the app, so that an update
// can be applied quickly. The page then asks for the remaining files to be
// cached in the background, so that the app works offline later.
//
// Tabs keep running the version they loaded after a new version is activated.
// Activating a new version therefore keeps the cached files of the versions
// that open tabs still run, and the hashed files of those versions are served
// from the cache. The server only has the files of the latest deploy.
//
// scripts/lib/build-service-worker.mjs bundles this file into dist/sw.js and
// injects:
// - ASSETS, an array of { url, revision, isStartupFile }:
//   - revision is the md5 of the file contents.
//   - isStartupFile is true for the files cached on install.
// - VERSION, a string that identifies this version of the app files.
//
// Never rename dist/sw.js: existing installations only ever check that URL for
// updates.

/* global ASSETS, VERSION */

const CACHE_NAME = 'assets';

// Records which version each tab runs, and which cache keys each version uses.
// The URLs of the records start with METADATA_URL_PREFIX, followed by:
// - client/<client id>?version=<version>&time=<ms since epoch>
// - version/<version>, with { installedAt, cacheKeys } as JSON body.
const METADATA_CACHE_NAME = 'metadata';
const METADATA_URL_PREFIX = new URL('/__sw-metadata/', self.location.href).href;

// A tab that is still loading might not be listed by clients.matchAll() yet,
// so the record of a new tab is kept for this long even if it's not listed.
const NEW_CLIENT_GRACE_PERIOD_MS = 60 * 1000;

// Requests running at once while caching files in the background.
const BACKGROUND_CONCURRENCY = 4;

// Caches from previous service worker implementations. The entries of the
// workbox cache are copied on install, and both are deleted on activate.
const WORKBOX_CACHE_NAME = `workbox-precache-v2-${self.registration.scope}`;
const OFFLINE_PLUGIN_CACHE_PREFIX = 'webpack-offline:';

// Navigations to these paths go to the network instead of index.html.
const NAVIGATE_FALLBACK_DENYLIST = [
  // Docs and photon example pages aren't part of the SPA.
  /^\/docs(?:\/|$)/,
  /^\/photon(?:\/|$)/,
  /^\/[^/?]+\.map$/,
  /^\/sw\.js/,
];

// esbuild's [hash] in file names: these files never change content, so the
// HTTP cache can be used to fill our cache.
const HASHED_FILE_REGEXP = /-[A-Z2-7]{8}\.[a-z]+$/;

// Maps the absolute URL of each asset to { url, cacheKey, isStartupFile }. The cache
// key contains the revision, so that a new version can cache its files next to
// the ones of the version still in use. Workbox used the same key format,
// which lets us reuse its entries.
const assetsByUrl = new Map();
for (const { url, revision, isStartupFile } of ASSETS) {
  const absoluteUrl = new URL(url, self.location.href).href;
  const cacheKey = new URL(absoluteUrl);
  cacheKey.searchParams.set('__WB_REVISION__', revision);
  assetsByUrl.set(absoluteUrl, {
    url: absoluteUrl,
    cacheKey: cacheKey.href,
    isStartupFile,
  });
}
const indexHtmlAsset = assetsByUrl.get(
  new URL('/index.html', self.location.href).href
);

async function fetchForCache(url, priority) {
  const response = await fetch(url, {
    cache: HASHED_FILE_REGEXP.test(url) ? 'default' : 'reload',
    credentials: 'same-origin',
    priority,
  });
  if (!response.ok) {
    throw new Error(`Fetching ${url} failed with status ${response.status}`);
  }
  if (
    !url.endsWith('.html') &&
    response.headers.get('Content-Type')?.startsWith('text/html')
  ) {
    // Netlify answers requests for missing files with index.html, for example
    // when this service worker is outdated and the file was removed.
    throw new Error(`Fetching ${url} returned HTML`);
  }
  if (response.redirected) {
    // Browsers refuse to answer a navigation with a redirected response, so
    // store a copy without the redirect flag.
    return new Response(await response.blob(), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }
  return response;
}

// The ongoing caching of each asset, by cache key. Caching an asset that is
// already being cached waits for that instead of fetching it again.
const cachingPromises = new Map();

function trackCaching(cacheKey, promise) {
  const trackedPromise = promise.finally(() =>
    cachingPromises.delete(cacheKey)
  );
  cachingPromises.set(cacheKey, trackedPromise);
  return trackedPromise;
}

function cacheAsset({ url, cacheKey }, priority = 'auto') {
  return (
    cachingPromises.get(cacheKey) ??
    trackCaching(
      cacheKey,
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        if (!(await cache.match(cacheKey))) {
          await cache.put(cacheKey, await fetchForCache(url, priority));
        }
      })()
    )
  );
}

// Copies all entries, including the files that only the tabs of the workbox
// version use. These tabs have no record, so their files are kept until they
// are closed.
async function copyWorkboxEntries() {
  const workboxCache = await caches.open(WORKBOX_CACHE_NAME);
  const cache = await caches.open(CACHE_NAME);
  for (const request of await workboxCache.keys()) {
    await cache.put(request, await workboxCache.match(request));
  }
}

function getVersionRecordUrl(version) {
  return `${METADATA_URL_PREFIX}version/${encodeURIComponent(version)}`;
}

async function saveVersionRecord() {
  const cache = await caches.open(METADATA_CACHE_NAME);
  const cacheKeys = [...assetsByUrl.values()].map(({ cacheKey }) => cacheKey);
  await cache.put(
    getVersionRecordUrl(VERSION),
    new Response(JSON.stringify({ installedAt: Date.now(), cacheKeys }))
  );
}

async function saveClientRecord(clientId) {
  const cache = await caches.open(METADATA_CACHE_NAME);
  const url = new URL(
    `client/${encodeURIComponent(clientId)}`,
    METADATA_URL_PREFIX
  );
  url.searchParams.set('version', VERSION);
  url.searchParams.set('time', String(Date.now()));
  await cache.put(url.href, new Response(''));
}

// Returns the cache keys to keep when activating this version: the ones of
// this version, of the versions that open tabs run, and of the versions
// installed after this one. Deletes the records of the other versions, and of
// the tabs that are closed.
//
// Returns null if a tab that this service worker controls has no record, which
// means that all cached files need to be kept. This happens for tabs of a
// version from before the records existed, and in browsers without
// FetchEvent.resultingClientId. Tabs loaded without a service worker aren't
// controlled, and fetch their files from the network.
async function getCacheKeysToKeep() {
  const metadataCache = await caches.open(METADATA_CACHE_NAME);
  const openClients = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  });
  const openClientIds = new Set(openClients.map(({ id }) => id));
  const now = Date.now();

  const versionsInUse = new Set([VERSION]);
  const recordedClientIds = new Set();
  const versionRecords = [];
  for (const request of await metadataCache.keys()) {
    const url = new URL(request.url);
    const [kind, id] = url.pathname
      .slice(new URL(METADATA_URL_PREFIX).pathname.length)
      .split('/')
      .map(decodeURIComponent);
    if (kind === 'client') {
      recordedClientIds.add(id);
      const time = Number(url.searchParams.get('time'));
      if (openClientIds.has(id) || now - time < NEW_CLIENT_GRACE_PERIOD_MS) {
        versionsInUse.add(url.searchParams.get('version'));
      } else {
        await metadataCache.delete(request);
      }
    } else if (kind === 'version') {
      const response = await metadataCache.match(request);
      versionRecords.push({ request, version: id, ...(await response.json()) });
    }
  }

  const ownInstalledAt =
    versionRecords.find(({ version }) => version === VERSION)?.installedAt ??
    now;

  // During activation, the tabs that the previous version controlled are
  // already controlled by this version.
  const controlledClients = await self.clients.matchAll({ type: 'window' });
  if (controlledClients.some(({ id }) => !recordedClientIds.has(id))) {
    return null;
  }

  const cacheKeysToKeep = new Set(
    [...assetsByUrl.values()].map(({ cacheKey }) => cacheKey)
  );
  for (const { request, version, installedAt, cacheKeys } of versionRecords) {
    // A version installed after this one might still be installing.
    if (versionsInUse.has(version) || installedAt > ownInstalledAt) {
      for (const cacheKey of cacheKeys) {
        cacheKeysToKeep.add(cacheKey);
      }
    } else {
      await metadataCache.delete(request);
    }
  }
  return cacheKeysToKeep;
}

async function install() {
  // Before caching anything, so that the activation of an older version keeps
  // the files cached by this installation.
  await saveVersionRecord();
  const isUpgradeFromWorkbox = await caches.has(WORKBOX_CACHE_NAME);
  if (isUpgradeFromWorkbox) {
    await copyWorkboxEntries();
  }
  const startupAssets = [...assetsByUrl.values()].filter(
    ({ isStartupFile }) => isStartupFile
  );
  // If any file fails, the install fails and the browser retries later.
  const cachingStartupAssets = Promise.all(
    startupAssets.map((asset) => cacheAsset(asset, 'high'))
  );
  if (isUpgradeFromWorkbox) {
    // The page of the workbox version never asks us to cache the other files,
    // so cache them now, for the case that the update is applied offline. Most
    // of them were copied from the workbox cache.
    await Promise.all([cachingStartupAssets, cacheAssetsInBackground()]);
  } else {
    await cachingStartupAssets;
  }
}

async function activate() {
  const cacheKeysToKeep = await getCacheKeysToKeep();
  const cache = await caches.open(CACHE_NAME);
  for (const request of await cache.keys()) {
    if (cacheKeysToKeep !== null && !cacheKeysToKeep.has(request.url)) {
      await cache.delete(request);
    }
  }
  for (const cacheName of await caches.keys()) {
    if (
      cacheName === WORKBOX_CACHE_NAME ||
      cacheName.startsWith(OFFLINE_PLUGIN_CACHE_PREFIX)
    ) {
      await caches.delete(cacheName);
    }
  }
}

// Shared by all pages asking for it. The browser can stop the service worker
// before it's done, the next page load continues where it stopped.
let backgroundCachingPromise = null;

function cacheAssetsInBackground() {
  if (backgroundCachingPromise === null) {
    const assets = [...assetsByUrl.values()].filter(
      ({ isStartupFile }) => !isStartupFile
    );
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < assets.length) {
        const asset = assets[nextIndex++];
        try {
          await cacheAsset(asset, 'low');
        } catch (error) {
          console.warn(`[ServiceWorker] Couldn't cache ${asset.url}`, error);
        }
      }
    };
    backgroundCachingPromise = Promise.all(
      Array.from({ length: BACKGROUND_CONCURRENCY }, worker)
    ).finally(() => {
      backgroundCachingPromise = null;
    });
  }
  return backgroundCachingPromise;
}

async function respondWithAsset(event, asset) {
  const { request } = event;
  const cache = await caches.open(CACHE_NAME);
  const cachedResponse = await cache.match(asset.cacheKey);
  if (cachedResponse) {
    return cachedResponse;
  }
  if (cachingPromises.has(asset.cacheKey)) {
    // Don't wait for it: the background caching fetches with low priority,
    // and only stores the response once it's complete.
    return fetch(request);
  }
  let response;
  try {
    response = await fetchForCache(asset.url, 'auto');
  } catch (error) {
    // The server answered with an error. Answer like the network would
    // without the service worker.
    console.warn(`[ServiceWorker] Couldn't fetch ${asset.url}`, error);
    return fetch(request);
  }
  // Store a copy while the page reads the response.
  const caching = trackCaching(
    asset.cacheKey,
    cache.put(asset.cacheKey, response.clone())
  );
  event.waitUntil(
    caching.catch((error) => {
      // For example when the storage is full.
      console.warn(`[ServiceWorker] Couldn't cache ${asset.url}`, error);
    })
  );
  return response;
}

// Answers a request for a file that isn't part of this version. It's requested
// by a tab that runs another version, for example for a hashed chunk, or for
// /mappings.wasm from before that file had a hash in its name.
async function respondWithFileOfOtherVersion(request) {
  const cache = await caches.open(CACHE_NAME);
  // A hashed file never changes content, so the revision doesn't matter. The
  // cache can hold several revisions of a file without a hash, and any of them
  // is better than the index.html that the server answers with.
  const cachedResponse = await cache.match(request.url, { ignoreSearch: true });
  return cachedResponse ?? fetch(request);
}

self.addEventListener('install', (event) => {
  // Tabs keep running the version they loaded, and the files of that version
  // stay available, so the new version doesn't need to wait until these tabs
  // are closed. It's activated as soon as the installation has finished.
  self.skipWaiting();
  event.waitUntil(install());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(activate());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  if (request.mode === 'navigate' && event.resultingClientId) {
    // The new tab most likely runs this version. This includes navigations
    // that go to the network: the server answers missing paths with
    // index.html, and pages like the docs keep at most one version alive.
    event.waitUntil(
      saveClientRecord(event.resultingClientId).catch((error) => {
        console.warn(`[ServiceWorker] Couldn't record a new tab`, error);
      })
    );
  }

  let asset =
    url.search === '' ? assetsByUrl.get(url.origin + url.pathname) : undefined;
  if (
    asset === undefined &&
    request.mode === 'navigate' &&
    !NAVIGATE_FALLBACK_DENYLIST.some((regexp) => regexp.test(url.pathname))
  ) {
    asset = indexHtmlAsset;
  }

  if (asset !== undefined) {
    event.respondWith(respondWithAsset(event, asset));
    return;
  }

  if (url.search === '' && request.mode !== 'navigate') {
    event.respondWith(respondWithFileOfOtherVersion(request));
  }
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'CACHE_ASSETS') {
    event.waitUntil(cacheAssetsInBackground());
  } else if (
    // Sent by workbox-window's messageSkipWaiting().
    event.data?.type === 'SKIP_WAITING' ||
    // Sent by the runtime of the old offline-plugin based service worker.
    event.data?.action === 'skipWaiting'
  ) {
    self.skipWaiting();
  }
});
