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
// scripts/lib/build-service-worker.mjs bundles this file into dist/sw.js and
// injects ASSETS, an array of { url, revision, isStartupFile }:
// - revision is the md5 of the file contents.
// - isStartupFile is true for the files cached on install.
//
// Never rename dist/sw.js: existing installations only ever check that URL for
// updates.

/* global ASSETS */

const CACHE_NAME = 'assets';

// Requests running at once while caching files in the background.
const BACKGROUND_CONCURRENCY = 4;

// Caches from previous service worker implementations. Matching entries of the
// workbox cache are copied on install, and both are deleted on activate.
const WORKBOX_CACHE_NAME = `workbox-precache-v2-${self.registration.scope}`;
const OFFLINE_PLUGIN_CACHE_PREFIX = 'webpack-offline:';

// Navigations to these paths go to the network instead of index.html.
const NAVIGATE_FALLBACK_DENYLIST = [
  // Docs and photon example pages aren't part of the SPA.
  /^\/docs(?:\/|$)/,
  /^\/photon(?:\/|$)/,
  // The OAuth callback pages are static pages, not part of the SPA.
  /^\/oauth\//,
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

async function copyWorkboxEntries() {
  const cache = await caches.open(CACHE_NAME);
  for (const { cacheKey } of assetsByUrl.values()) {
    const response = await caches.match(cacheKey, {
      cacheName: WORKBOX_CACHE_NAME,
    });
    if (response) {
      await cache.put(cacheKey, response);
    }
  }
}

async function install() {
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
  const cache = await caches.open(CACHE_NAME);
  const currentCacheKeys = new Set(
    [...assetsByUrl.values()].map(({ cacheKey }) => cacheKey)
  );
  for (const request of await cache.keys()) {
    if (!currentCacheKeys.has(request.url)) {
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

self.addEventListener('install', (event) => {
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

  const asset = assetsByUrl.get(url.origin + url.pathname);
  if (asset !== undefined && url.search === '') {
    event.respondWith(respondWithAsset(event, asset));
    return;
  }

  if (
    request.mode === 'navigate' &&
    indexHtmlAsset !== undefined &&
    !NAVIGATE_FALLBACK_DENYLIST.some((regexp) => regexp.test(url.pathname))
  ) {
    event.respondWith(respondWithAsset(event, indexHtmlAsset));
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
