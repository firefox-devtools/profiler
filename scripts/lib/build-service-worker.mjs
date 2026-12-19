/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Builds dist/sw.js from src/service-worker/sw.js, injecting the list of app
// files in dist/ and which of them the app needs to start.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import esbuild from 'esbuild';
import { getStartupOutputs } from './esbuild-plugins.mjs';

const distDir = 'dist';

const toUrl = (file) => '/' + file.split(path.sep).join('/');

const excludedPatterns = [
  // User docs and photon aren't part of the app.
  'docs/**',
  'photon/**',
  // Netlify configuration files, not served.
  '_headers',
  '_redirects',
  '**/*.map',
  'sw.js',
];

/**
 * mainBuildResult is the result of building mainBundleConfig. Its metafile
 * tells which files the app loads on startup.
 */
export async function buildServiceWorker(mainBuildResult, entryPoint) {
  const { mainBundlePath, cssBundlePath, startupChunkPaths } =
    getStartupOutputs(mainBuildResult.metafile, entryPoint);
  const startupFiles = new Set(
    [
      path.join(distDir, 'index.html'),
      mainBundlePath,
      cssBundlePath,
      ...startupChunkPaths,
    ]
      .filter(Boolean)
      .map((file) => path.relative(distDir, file))
  );
  const enUsLocalePrefix = path.join('locales', 'en-US') + path.sep;

  const assets = fs
    .globSync('**/*', { cwd: distDir, exclude: excludedPatterns })
    .filter((file) => fs.statSync(path.join(distDir, file)).isFile())
    .sort()
    .map((file) => ({
      url: toUrl(file),
      // md5 in hex like workbox-build, so that the service worker can reuse
      // the entries cached by the previous workbox-based service worker.
      revision: crypto
        .createHash('md5')
        .update(fs.readFileSync(path.join(distDir, file)))
        .digest('hex'),
      // en-US is the fallback locale.
      isStartupFile:
        startupFiles.has(file) || file.startsWith(enUsLocalePrefix),
    }));

  for (const file of startupFiles) {
    if (!assets.some(({ url }) => url === toUrl(file))) {
      throw new Error(`Startup file ${file} is missing from ${distDir}`);
    }
  }

  await esbuild.build({
    entryPoints: ['src/service-worker/sw.js'],
    outfile: path.join(distDir, 'sw.js'),
    bundle: true,
    minify: true,
    target: 'es2022',
    define: {
      ASSETS: JSON.stringify(assets),
      // Identifies this version of the app files.
      VERSION: JSON.stringify(
        crypto
          .createHash('md5')
          .update(JSON.stringify(assets))
          .digest('hex')
          .slice(0, 16)
      ),
    },
  });

  const installCount = assets.filter((a) => a.isStartupFile).length;
  console.log(
    `✅ Service worker built, caching ${installCount} of ${assets.length} files on install`
  );
}
