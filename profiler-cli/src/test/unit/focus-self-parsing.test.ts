/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Command, Option } from 'commander';
import {
  collectFilterArgs,
  parseEphemeralFilters,
  parseFilterSpec,
  parseFocusSelf,
} from '../../utils/parse';

function parseOpts(args: string[]) {
  const cmd = new Command();
  for (const flag of ['--merge', '--root-at', '--focus-self']) {
    cmd.addOption(
      new Option(`${flag} <value>`).argParser(collectFilterArgs).default([])
    );
  }
  return cmd.parse(args, { from: 'user' }).opts();
}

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
    expect(
      parseEphemeralFilters(parseOpts(['--focus-self', 'f-4:script']))
    ).toEqual([{ type: 'focus-self', funcIndex: 4, implementation: 'js' }]);
    expect(parseFilterSpec(parseOpts(['--focus-self', 'f-4']))).toEqual({
      type: 'focus-self',
      funcIndex: 4,
      implementation: 'combined',
    });
  });
});

describe('parseEphemeralFilters', function () {
  it('applies the filters in command line order', function () {
    expect(
      parseEphemeralFilters(
        parseOpts([
          '--focus-self',
          'f-1',
          '--merge',
          'f-2',
          '--root-at',
          'f-3',
          '--merge',
          'f-4',
        ])
      )
    ).toEqual([
      { type: 'focus-self', funcIndex: 1, implementation: 'combined' },
      { type: 'merge', funcIndexes: [2] },
      { type: 'root-at', funcIndex: 3 },
      { type: 'merge', funcIndexes: [4] },
    ]);
  });
});
