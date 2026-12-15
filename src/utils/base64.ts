/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Encode the ArrayBuffer bytes into a base64 data url.
 */
export async function bytesToBase64DataUrl(
  bytes: ArrayBuffer,
  type: string = 'application/octet-stream'
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = Object.assign(new FileReader(), {
      onload: () => resolve(reader.result as string),
      onerror: () => reject(reader.error),
    });
    reader.readAsDataURL(new Blob([bytes], { type }));
  });
}

/**
 * Decode the encoded base64 data url into bytes array.
 */
export async function dataUrlToBytes(dataUrl: string): Promise<ArrayBuffer> {
  const res = await fetch(dataUrl);
  return res.arrayBuffer();
}

/**
 * Decode a data URL synchronously into its media type and bytes. Both base64
 * and percent-encoded data are supported. Returns null for a malformed one.
 */
export function decodeDataUrl(
  dataUrl: string
): { mediaType: string; bytes: Uint8Array } | null {
  const commaIndex = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || commaIndex === -1) {
    return null;
  }
  const header = dataUrl.slice('data:'.length, commaIndex);
  const data = dataUrl.slice(commaIndex + 1);
  try {
    return {
      // RFC 2397 makes a missing media type mean text/plain.
      mediaType: header.split(';')[0] || 'text/plain',
      bytes: header.endsWith(';base64')
        ? new Uint8Array(base64StringToBytes(data))
        : new TextEncoder().encode(decodeURIComponent(data)),
    };
  } catch {
    return null;
  }
}

function base64StringToBytesFallback(base64: string): ArrayBuffer {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}

function bytesToBase64Fallback(bytes: ArrayBuffer): string {
  let byteStr = '';
  const u8array = new Uint8Array(bytes);
  for (let i = 0; i < u8array.byteLength; i++) {
    byteStr += String.fromCharCode(u8array[i]);
  }
  return btoa(byteStr);
}

export function base64StringToBytes(base64: string): ArrayBuffer {
  if ('fromBase64' in Uint8Array) {
    // @ts-expect-error Uint8Array.fromBase64 is a relatively new API
    return Uint8Array.fromBase64(base64).buffer;
  }

  return base64StringToBytesFallback(base64);
}

export function bytesToBase64(bytes: ArrayBuffer): string {
  if ('toBase64' in Uint8Array.prototype) {
    // @ts-expect-error Uint8Array.prototype.toBase64 is a relatively new API
    return new Uint8Array(bytes).toBase64();
  }

  return bytesToBase64Fallback(bytes);
}
