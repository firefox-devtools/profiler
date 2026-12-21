/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  parseEphemeralFilters,
  parseFilterSpec,
  parseFocusSelf,
} from '../../utils/parse';

describe('parseFocusSelf', function () {
  it('defaults to the combined implementation', function () {
    expect(parseFocusSelf('f-12')).toEqual({
      type: 'focus-self',
      funcIndex: 12,
      implementation: 'combined',
    });
  });

  it('accepts an implementation suffix', function () {
    expect(parseFocusSelf('f-12:script')).toEqual({
      type: 'focus-self',
      funcIndex: 12,
      implementation: 'js',
    });
    expect(parseFocusSelf('f-3:native')).toMatchObject({
      implementation: 'cpp',
    });
  });

  it('rejects malformed values', function () {
    for (const value of ['12', 'f-12:java', 'f-12:js', 'f-1,f-2', 'f-12:']) {
      expect(() => parseFocusSelf(value)).toThrow(/invalid --focus-self value/);
    }
  });

  it('is available as an ephemeral filter and in filter push', function () {
    expect(parseEphemeralFilters({ focusSelf: ['f-4:script'] })).toEqual([
      { type: 'focus-self', funcIndex: 4, implementation: 'js' },
    ]);
    expect(parseFilterSpec({ focusSelf: ['f-4'] })).toEqual({
      type: 'focus-self',
      funcIndex: 4,
      implementation: 'combined',
    });
  });
});
