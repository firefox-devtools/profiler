/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export function cleanDist(distDir = 'dist') {
  if (fs.existsSync(distDir)) {
    fs.rmSync(distDir, { recursive: true });
  }
}

export function saveMetafile(
  buildResult,
  outputPath = 'build-meta/metafile.json'
) {
  // Only save metafile if SAVE_METAFILE=1 is set
  if (!process.env.SAVE_METAFILE) {
    return;
  }

  if (buildResult.metafile) {
    const dir = path.dirname(outputPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(outputPath, JSON.stringify(buildResult.metafile, null, 2));
    console.log(`📊 Metafile saved to ${outputPath}`);
  }
}

// Like esbuild's [hash]: 8 characters of base32.
function getContentHash(content) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes = crypto.createHash('sha256').update(content).digest();
  let bits = 0;
  for (let i = 0; i < 5; i++) {
    bits = bits * 256 + bytes[i];
  }
  let hash = '';
  for (let i = 0; i < 8; i++) {
    hash = alphabet[bits % 32] + hash;
    bits = Math.floor(bits / 32);
  }
  return hash;
}

/**
 * Copies locales/<locale>/app.ftl to dist/locales/<locale>/app-<hash>.ftl, so
 * that a file name always refers to the same content. Returns the URL path of
 * each locale's file, for LOCALE_FILE_PATHS.
 */
export function copyLocaleFilesWithHashes(distDir = 'dist') {
  const localeFilePaths = {};
  for (const locale of fs.readdirSync('locales')) {
    const sourcePath = path.join('locales', locale, 'app.ftl');
    if (!fs.existsSync(sourcePath)) {
      continue;
    }
    const content = fs.readFileSync(sourcePath);
    const fileName = `app-${getContentHash(content)}.ftl`;
    fs.mkdirSync(path.join(distDir, 'locales', locale), { recursive: true });
    fs.writeFileSync(path.join(distDir, 'locales', locale, fileName), content);
    localeFilePaths[locale] = `/locales/${locale}/${fileName}`;
  }
  return localeFilePaths;
}

export const MAPPINGS_WASM_SOURCE_PATH =
  'node_modules/source-map/lib/mappings.wasm';

/**
 * Copies the source-map package's mappings.wasm to dist/mappings-<hash>.wasm,
 * so that a file name always refers to the same content. Returns the file name,
 * for MAPPINGS_WASM_FILE_NAME.
 */
export function copyMappingsWasmWithHash(distDir = 'dist') {
  const content = fs.readFileSync(MAPPINGS_WASM_SOURCE_PATH);
  const fileName = `mappings-${getContentHash(content)}.wasm`;
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, fileName), content);
  return fileName;
}
