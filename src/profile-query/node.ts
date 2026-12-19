/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/*
 * The Node-only half of profile-query: loading a profile from a file or URL,
 * saving it and its screenshots to disk, and applying source map files read
 * from disk.
 *
 * To use it it first needs to be built:
 *   yarn build-profile-query
 *
 * Then it can be used from an interactive node session:
 *
 * % node
 * > const { ProfileQuerierNode } = (await import('./dist/profile-query.js')).default;
 * undefined
 * > const p1 = await ProfileQuerierNode.load("/Users/mstange/Downloads/merged-profile.json.gz");
 * > const p2 = await ProfileQuerierNode.load("https://profiler.firefox.com/from-url/http%3A%2F%2Fexample.com%2Fprofile.json/");
 * > const p3 = await ProfileQuerierNode.load("https://share.firefox.dev/4oLEjCw");
 */

import * as fs from 'fs';
import * as path from 'path';

import { ProfileQuerier } from './index';
import { loadProfileFromFileOrUrl, type LoadOptions } from './loader';
import { runSourceMapSymbolicationNode } from './source-map-node';
import { saveScreenshotFrames } from './screenshots-node';
import { basename } from 'firefox-profiler/profile-logic/source-maps/matching';
import { encodeProfileForFilename } from 'firefox-profiler/profile-logic/profile-file-encoding';
import {
  getCheckedSharingOptions,
  getFilenameStem,
  getSanitizedProfile,
} from 'firefox-profiler/selectors/publish';
import { updateSharingOption } from 'firefox-profiler/actions/publish';
import type { ExternalCommunicationDelegate } from 'firefox-profiler/utils/query-api';
import type { SourceMap } from 'firefox-profiler/profile-logic/source-maps/store';
import type {
  ApplySourceMapResult,
  ProfileSaveResult,
  ScreenshotSaveOptions,
  ScreenshotSaveResult,
  WithContext,
} from './types';

class NodeExternalCommunicationDelegate implements ExternalCommunicationDelegate {
  async fetchUrlResponse(url: string, postData?: string): Promise<Response> {
    const init: RequestInit =
      postData !== undefined ? { method: 'POST', body: postData } : {};
    return fetch(url, init);
  }

  async queryBrowserSymbolicationApi(
    _path: string,
    _requestJson: string
  ): Promise<string> {
    throw new Error('No browser connection available in profiler-cli');
  }

  async fetchJSSourceFromBrowser(_source: string): Promise<string> {
    throw new Error('No browser connection available in profiler-cli');
  }

  async fetchSourceMapFromBrowser(_sourceId: string): Promise<SourceMap> {
    throw new Error('No browser connection available in profiler-cli');
  }
}

export class ProfileQuerierNode extends ProfileQuerier {
  static async load(
    filePathOrUrl: string,
    options: LoadOptions = {}
  ): Promise<ProfileQuerierNode> {
    const { store, rootRange } = await loadProfileFromFileOrUrl(
      filePathOrUrl,
      options
    );
    return new ProfileQuerierNode(store, rootRange);
  }

  protected override _getUploadHint(): string {
    return (
      'Publishing from profiler-cli is not supported yet: upload the profile ' +
      'from profiler.firefox.com, then load the resulting URL with ' +
      '"profiler-cli load <url>".'
    );
  }

  protected override _createExternalCommunicationDelegate(): ExternalCommunicationDelegate {
    return new NodeExternalCommunicationDelegate();
  }

  /**
   * Write the loaded profile to `absPath`, matching the web app's Download
   * button with every sharing option checked (only embedded source contents
   * are removed). A directory target gets a file named like the web download.
   */
  async saveProfile(
    absPath: string,
    force: boolean
  ): Promise<WithContext<ProfileSaveResult>> {
    // It checks every sharing option of the store, which is only right
    // for profiler-cli's own store.
    const options = getCheckedSharingOptions(
      this._store.getState(),
      'download'
    );
    for (const slug of Object.keys(options) as Array<keyof typeof options>) {
      if (!options[slug]) {
        this._store.dispatch(updateSharingOption('download', slug, true));
      }
    }
    const state = this._store.getState();
    const { profile } = getSanitizedProfile(state, 'download');

    const wantsDirectory = absPath.endsWith('/') || absPath.endsWith(path.sep);
    const targetStat = fs.statSync(absPath, { throwIfNoEntry: false });

    let outPath = absPath;
    if (targetStat?.isDirectory()) {
      outPath = path.join(absPath, `${getFilenameStem(state)}.json.gz`);
    } else if (wantsDirectory) {
      throw new Error(`Directory not found: ${absPath}`);
    } else if (!fs.statSync(path.dirname(absPath), { throwIfNoEntry: false })) {
      throw new Error(`Directory not found: ${path.dirname(absPath)}`);
    }

    const alreadyExistsError = () =>
      new Error(`${outPath} already exists. Pass --force to overwrite it.`);

    // Cheap early check so a large profile isn't encoded just to fail below.
    // The 'wx' flag makes the real check atomic with the write.
    if (!force && fs.statSync(outPath, { throwIfNoEntry: false })) {
      throw alreadyExistsError();
    }

    const { bytes, format } = await encodeProfileForFilename(profile, outPath);

    try {
      fs.writeFileSync(outPath, bytes, { flag: force ? 'w' : 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
        throw alreadyExistsError();
      }
      throw new Error(
        `Could not write profile to ${outPath}: ${
          e instanceof Error ? e.message : String(e)
        }`
      );
    }

    return {
      type: 'profile-save',
      path: outPath,
      format,
      bytes: bytes.byteLength,
      context: this._getContext(),
    };
  }

  /**
   * Write screenshot frames as image files into a directory: the given marker
   * handles, or the frames of the current view that the options select.
   */
  async screenshotSave(
    markerHandleSpecs: string[],
    options: ScreenshotSaveOptions,
    absDirPath: string
  ): Promise<WithContext<ScreenshotSaveResult>> {
    const tracks = this._getScreenshotFramesToSave(markerHandleSpecs, options);
    const result = saveScreenshotFrames(this._store, tracks, absDirPath);
    return { ...result, context: this._getContext() };
  }

  /**
   * Apply a `.map` file (read from `absPath`) to the profile. When
   * `sourceHandle` is set the auto-match step is skipped and the map is applied
   * to that source directly.
   */
  async applySourceMap(
    absPath: string,
    sourceHandle?: string
  ): Promise<WithContext<ApplySourceMapResult>> {
    // Resolved before reading the file so a bad `--to` fails without touching
    // the filesystem.
    const sourceIndex =
      sourceHandle !== undefined
        ? this._resolveTargetSource(sourceHandle)
        : undefined;

    let contents: string;
    try {
      contents = fs.readFileSync(absPath, 'utf8');
    } catch (e) {
      throw new Error(
        `Could not read source map file ${absPath}: ${
          e instanceof Error ? e.message : String(e)
        }`
      );
    }

    return this._applySourceMapContents(
      basename(absPath),
      contents,
      sourceIndex,
      runSourceMapSymbolicationNode
    );
  }
}

// dist/profile-query.js exported the querier under this name before its
// Node-only part was split out, so existing scripts keep working.
export { ProfileQuerierNode as ProfileQuerier };
