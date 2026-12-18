/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

declare module 'devtools-reps' {
  export const MODE: {
    readonly TINY: unique symbol;
    readonly SHORT: unique symbol;
    readonly LONG: unique symbol;
    readonly HEADER: unique symbol;
  };

  export const REPS: any;
  export function getRep(object: any, defaultRep?: any): any;

  export function parseURLEncodedText(text: string): any;
  export function parseURLParams(url: string): any;
  export function maybeEscapePropertyName(name: string): string;
  export function getGripPreviewItems(grip: any): any[];

  export { ValueSummaryReader } from 'devtools-reps/reps/value-summary-reader.mjs';
}

// Declare just the value-summary-reader.mjs module, so that profile-data.ts can
// import it without the 'devtools-reps' root module, which pulls in React.
declare module 'devtools-reps/reps/value-summary-reader.mjs' {
  type FilterValuesBufferResult = {
    valuesBuffer: ArrayBuffer;
    entryIndices: Array<number | null>;
  };

  export const ValueSummaryReader: {
    getArgumentSummaries: (
      valuesBuffer: ArrayBuffer,
      shapes: Array<string[] | null>,
      valuesBufferIndex: number
    ) => Array<object> | string;
    filterValuesBufferToEntries: (
      srcBuffer: ArrayBuffer,
      entryIndices: Array<number | null>
    ) => FilterValuesBufferResult;
  };
}
