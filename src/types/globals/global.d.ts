/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Added by esbuild's define option
declare const AVAILABLE_STAGING_LOCALES: string[] | null;
declare const SOURCE_MAP_WORKER_PATH: string;
declare const FORMAT_WORKER_PATH: string;
// The file name of mappings.wasm, next to the source map worker. Only defined in
// the source map worker bundle.
declare const MAPPINGS_WASM_FILE_NAME: string;
// Maps each locale to the URL path of its FTL file. null if the files keep the
// names they have in the repository.
declare const LOCALE_FILE_PATHS: Record<string, string> | null;

declare module '*.worker.js' {
  const content: string;
  export default content;
}

declare module '*.css' {}

declare module '*.svg' {
  const content: string;
  export default content;
}

declare module '*.jpg' {
  const content: string;
  export default content;
}

declare module '*.png' {
  const content: string;
  export default content;
}

declare module '*.txt' {
  const content: string;
  export default content;
}
