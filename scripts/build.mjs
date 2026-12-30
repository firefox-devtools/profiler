/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import esbuild from 'esbuild';

import {
  mainBundleConfig,
  sourceMapWorkerConfig,
  getSourceMapWorkerPath,
  formatWorkerConfig,
  getFormatWorkerPath,
  getMainBundlePlugins,
} from './lib/esbuild-configs.mjs';
import {
  cleanDist,
  copyLocaleFilesWithHashes,
  copyMappingsWasmWithHash,
  saveMetafile,
} from './lib/build-utils.mjs';
import { buildServiceWorker } from './lib/build-service-worker.mjs';

async function build() {
  cleanDist();
  const isProduction = process.env.NODE_ENV === 'production';

  const mappingsWasmFileName = isProduction ? copyMappingsWasmWithHash() : null;

  // Build the workers first so we can read their output paths from the
  // metafiles and inject them into the main bundle via SOURCE_MAP_WORKER_PATH
  // and FORMAT_WORKER_PATH.
  const workerEntryNames = isProduction ? '[name]-[hash]' : '[name]';
  const [workerResult, formatWorkerResult] = await Promise.all([
    esbuild.build({
      ...sourceMapWorkerConfig,
      entryNames: workerEntryNames,
      define: {
        ...sourceMapWorkerConfig.define,
        ...(mappingsWasmFileName === null
          ? {}
          : { MAPPINGS_WASM_FILE_NAME: JSON.stringify(mappingsWasmFileName) }),
      },
    }),
    esbuild.build({ ...formatWorkerConfig, entryNames: workerEntryNames }),
  ]);

  const localeFilePaths = isProduction ? copyLocaleFilesWithHashes() : null;

  const buildResult = await esbuild.build({
    ...mainBundleConfig,
    plugins: getMainBundlePlugins({ localeFilePaths, mappingsWasmFileName }),
    define: {
      ...mainBundleConfig.define,
      LOCALE_FILE_PATHS: JSON.stringify(localeFilePaths),
      SOURCE_MAP_WORKER_PATH: JSON.stringify(
        getSourceMapWorkerPath(workerResult.metafile)
      ),
      FORMAT_WORKER_PATH: JSON.stringify(
        getFormatWorkerPath(formatWorkerResult.metafile)
      ),
    },
  });

  saveMetafile(buildResult);
  console.log('✅ Main browser build and workers completed');

  if (isProduction) {
    await buildServiceWorker(buildResult, mainBundleConfig.entryPoints[0]);
  }
}

build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
