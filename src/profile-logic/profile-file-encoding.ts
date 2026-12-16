/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  optimizeProfileForStorage,
  serializeProfileToJsonSlabsFile,
  serializeProfileToJsonString,
} from './process-profile';
import { compress } from 'firefox-profiler/utils/gz';
import type { Profile } from 'firefox-profiler/types';
import { assertExhaustiveCheck } from 'firefox-profiler/utils/types';

/**
 * On-disk encodings for a processed profile, chosen from the file extension.
 */
export type ProfileFileFormat = 'json' | 'json-gz' | 'jslb' | 'jslb-gz';

export function profileFileFormatFromFilename(
  filename: string
): ProfileFileFormat {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.jslb.gz')) {
    return 'jslb-gz';
  }
  if (lower.endsWith('.jslb')) {
    return 'jslb';
  }
  if (lower.endsWith('.gz')) {
    return 'json-gz';
  }
  return 'json';
}

/**
 * Encode a processed profile in the given format. JSON slabs output goes
 * through `optimizeProfileForStorage` first so its large columns are stored as
 * binary slabs.
 */
export async function encodeProfile(
  profile: Profile,
  format: ProfileFileFormat
): Promise<Uint8Array<ArrayBuffer>> {
  switch (format) {
    case 'json':
      return new TextEncoder().encode(serializeProfileToJsonString(profile));
    case 'json-gz':
      return compress(serializeProfileToJsonString(profile));
    case 'jslb':
      return serializeProfileToJsonSlabsFile(
        optimizeProfileForStorage(profile)
      );
    case 'jslb-gz':
      return compress(
        serializeProfileToJsonSlabsFile(optimizeProfileForStorage(profile))
      );
    default:
      throw assertExhaustiveCheck(format);
  }
}

/**
 * Encode a processed profile the way the given filename's extension asks for.
 */
export async function encodeProfileForFilename(
  profile: Profile,
  filename: string
): Promise<{ bytes: Uint8Array; format: ProfileFileFormat }> {
  const format = profileFileFormatFromFilename(filename);
  return { bytes: await encodeProfile(profile, format), format };
}
