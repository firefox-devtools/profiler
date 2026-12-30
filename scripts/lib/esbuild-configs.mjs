/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import browserslistToEsbuild from 'browserslist-to-esbuild';

import { wasmLoader } from 'esbuild-plugin-wasm';
import copy from 'esbuild-plugin-copy';
import {
  externalChromeUrlsPlugin,
  circularDependencyPlugin,
  generateHtmlPlugin,
} from './esbuild-plugins.mjs';
import { MAPPINGS_WASM_SOURCE_PATH } from './build-utils.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.normalize(path.join(__dirname, '..', '..'));

const isProduction = process.env.NODE_ENV === 'production';

// Configuration shared by both node and browser builds
const baseConfig = {
  bundle: true,
  minify: isProduction,
  absWorkingDir: projectRoot,
  loader: {
    '.png': 'file',
    '.jpg': 'file',
    '.svg': 'dataurl',
    '.worker.js': 'file',
  },
  alias: {
    'firefox-profiler': './src',
    'firefox-profiler-res': './res',
  },
};

// Common build configuration for node-based tools
export const nodeBaseConfig = {
  ...baseConfig,
  platform: 'node',
  target: 'node16',
  splitting: false,
  format: 'cjs',
  bundle: true,
  external: ['fs', 'path', 'crypto', 'zlib'],
  plugins: [
    wasmLoader({
      mode: 'embedded',
    }),
  ],
};

// Main bundle config

const templateHTML = fs.readFileSync(
  path.join(projectRoot, 'res', 'index.html'),
  'utf8'
);

/**
 * localeFilePaths is the value of LOCALE_FILE_PATHS. null means that the locale
 * files are copied with the names they have in the repository. Otherwise the
 * caller has already copied them to the given paths.
 *
 * mappingsWasmFileName is the value of MAPPINGS_WASM_FILE_NAME in the source
 * map worker. null means that mappings.wasm is copied with the name it has in
 * the source-map package. Otherwise the caller has already copied it.
 */
export function getMainBundlePlugins({
  localeFilePaths,
  mappingsWasmFileName,
}) {
  // The app always fetches en-US, the fallback locale.
  const preloadedLocalePath =
    localeFilePaths?.['en-US'] ?? '/locales/en-US/app.ftl';
  return [
    externalChromeUrlsPlugin(),
    circularDependencyPlugin(),
    wasmLoader(),
    copy({
      resolveFrom: projectRoot,
      assets: [
        { from: ['res/_headers'], to: ['dist'] },
        { from: ['res/_redirects'], to: ['dist'] },
        { from: ['res/contribute.json'], to: ['dist'] },
        { from: ['res/robots.txt'], to: ['dist'] },
        { from: ['res/img/favicon.png'], to: ['dist/res/img'] },
        { from: ['docs-user/**/*'], to: ['dist/docs'] },
        ...(localeFilePaths === null
          ? [{ from: ['locales/**/*'], to: ['dist/locales'] }]
          : []),
        ...(mappingsWasmFileName === null
          ? [{ from: [MAPPINGS_WASM_SOURCE_PATH], to: ['dist'] }]
          : []),
      ],
    }),
    generateHtmlPlugin({
      filename: 'index.html',
      entryPoint: 'src/index.tsx',
      templateHTML,
      preloadedLocalePath,
    }),
  ];
}

export const mainBundleConfig = {
  ...baseConfig,
  format: 'esm',
  platform: 'browser',
  target: browserslistToEsbuild(),
  sourcemap: true,
  splitting: true,
  entryPoints: ['src/index.tsx'],
  outdir: 'dist',
  metafile: true,
  publicPath: '/',
  entryNames: '[name]-[hash]',
  define: {
    'process.env.L10N': process.env.L10N
      ? JSON.stringify(process.env.L10N)
      : 'undefined',
    AVAILABLE_STAGING_LOCALES: process.env.L10N
      ? JSON.stringify(fs.readdirSync('./locales'))
      : 'undefined',
    // no need to define NODE_ENV:
    // esbuild automatically defines NODE_ENV based on the value for "minify"
    // In dev, the worker is not hashed so the path is predictable.
    // In production, build.mjs overrides this after building the worker first.
    SOURCE_MAP_WORKER_PATH: JSON.stringify('/source-map.worker.js'),
    FORMAT_WORKER_PATH: JSON.stringify('/format.worker.js'),
    // Watched builds keep the locale file names. The one-off production
    // build copies them with hashed names and overrides this.
    LOCALE_FILE_PATHS: 'null',
    'process.env.ENABLE_SERVICE_WORKER': JSON.stringify(
      process.env.ENABLE_SERVICE_WORKER || 'true'
    ),
  },
  external: ['zlib'],
  plugins: getMainBundlePlugins({
    localeFilePaths: null,
    mappingsWasmFileName: null,
  }),
};

// Source map worker bundle configuration.
// Built as a standalone IIFE so that npm dependencies (lezer, source-map) are
// bundled into a single file that can be loaded as a Web Worker without needing
// ES module support. Watched builds use a stable filename because the main
// bundle's SOURCE_MAP_WORKER_PATH define can't be updated when only the worker
// changes. The one-off production build overrides this with a content hash and
// injects the resulting path into the main bundle. It also copies mappings.wasm
// with a content hash and injects its name into this worker.
export const sourceMapWorkerConfig = {
  ...baseConfig,
  entryPoints: ['src/profile-logic/source-maps/source-map.worker.ts'],
  outdir: 'dist',
  format: 'iife',
  platform: 'browser',
  target: browserslistToEsbuild(),
  sourcemap: true,
  splitting: false,
  entryNames: '[name]',
  metafile: true,
  define: {
    MAPPINGS_WASM_FILE_NAME: JSON.stringify('mappings.wasm'),
  },
  plugins: [wasmLoader()],
};

// Format worker bundle configuration, for formatting JS code in the source
// view. Built in the same way as the source map worker, see above.
export const formatWorkerConfig = {
  ...baseConfig,
  entryPoints: ['src/profile-logic/js-format/format.worker.ts'],
  outdir: 'dist',
  format: 'iife',
  platform: 'browser',
  target: browserslistToEsbuild(),
  sourcemap: true,
  splitting: false,
  entryNames: '[name]',
  metafile: true,
};

function _getWorkerPath(workerConfig, metafile) {
  const [entryPoint] = workerConfig.entryPoints;
  const [outputPath] = Object.entries(metafile.outputs).find(
    ([, output]) => output.entryPoint === entryPoint
  );
  return '/' + path.basename(outputPath);
}

export function getSourceMapWorkerPath(metafile) {
  return _getWorkerPath(sourceMapWorkerConfig, metafile);
}

export function getFormatWorkerPath(metafile) {
  return _getWorkerPath(formatWorkerConfig, metafile);
}

// Photon styling build configuration
const photonTemplateHTML = fs.readFileSync(
  path.join(projectRoot, 'res', 'photon', 'index.html'),
  'utf8'
);

export const photonConfig = {
  ...baseConfig,
  format: 'esm',
  platform: 'browser',
  target: browserslistToEsbuild(),
  sourcemap: true,
  publicPath: '/photon/',
  entryPoints: ['res/photon/index.js'],
  outdir: 'dist/photon',
  metafile: true,
  plugins: [
    generateHtmlPlugin({
      filename: 'index.html',
      entryPoint: 'res/photon/index.js',
      templateHTML: photonTemplateHTML,
    }),
  ],
};
