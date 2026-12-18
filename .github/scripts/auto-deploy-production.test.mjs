import assert from 'assert/strict';
import { test } from 'node:test';

import {
  deployToProduction,
  getDeployBlockers,
  getUntranslatedStrings,
  parseProfileVersions,
  REQUIRED_LOCALES,
} from './auto-deploy-production.mjs';

// The deployments of these tests must not end up in the summary of a CI run.
delete process.env.GITHUB_STEP_SUMMARY;

const STRINGS = `# A license header

## A section

-brand-name = Firefox
# A comment about the greeting
Greeting--hello = Hello
Warning--debug-build =
    This profile was recorded in a build without release optimizations.
    Performance observations might not apply to the release population.
Button--save =
    .title = Save the { -brand-name } profile
`;

const CONSTANTS = `export const GECKO_PROFILE_VERSION = 38;

export const PROCESSED_PROFILE_VERSION = 79;
`;

const CLI_PACKAGE = '{ "name": "profiler-cli", "version": "0.13.0" }';

const NEW_STRING = 'Greeting--bye = Goodbye\n';

/**
 * Give every required locale the same source text, except for `overrides`.
 */
function localeStrings(source, overrides = {}) {
  return {
    ...Object.fromEntries(REQUIRED_LOCALES.map((locale) => [locale, source])),
    ...overrides,
  };
}

test('getUntranslatedStrings ignores changed, moved and removed strings', () => {
  const changed = `Button--save =
    .title = Download the { -brand-name } profile

# Another comment
-brand-name = Nightly
`;
  assert.deepEqual(
    getUntranslatedStrings(STRINGS, STRINGS, localeStrings('')),
    new Map()
  );
  assert.deepEqual(
    getUntranslatedStrings(STRINGS, changed, localeStrings('')),
    new Map()
  );
});

test('getUntranslatedStrings lists the locales that miss a new string', () => {
  const mainStrings = `${STRINGS}${NEW_STRING}-vendor-name = Mozilla\n`;
  assert.deepEqual(
    getUntranslatedStrings(
      STRINGS,
      mainStrings,
      localeStrings(`${NEW_STRING}-vendor-name = Mozilla\n`, {
        de: '-vendor-name = Mozilla\n',
        'zh-TW': '# Greeting--bye = Goodbye\n',
      })
    ),
    new Map([
      ['Greeting--bye', ['de', 'zh-TW']],
      ['-vendor-name', ['zh-TW']],
    ])
  );
});

test('getUntranslatedStrings leaves out the strings that every required locale has', () => {
  assert.deepEqual(
    getUntranslatedStrings(
      STRINGS,
      `${STRINGS}${NEW_STRING}`,
      localeStrings('Greeting--bye =\n    Tschüss\n')
    ),
    new Map()
  );
});

test('parseProfileVersions reads both format versions', () => {
  assert.deepEqual(parseProfileVersions(CONSTANTS), {
    GECKO_PROFILE_VERSION: 38,
    PROCESSED_PROFILE_VERSION: 79,
  });
  assert.throws(
    () => parseProfileVersions('export const GECKO_PROFILE_VERSION = 38;'),
    /Could not find PROCESSED_PROFILE_VERSION/
  );
});

test('getDeployBlockers lists untranslated strings and version bumps', () => {
  const unchanged = {
    productionStrings: STRINGS,
    mainStrings: STRINGS,
    mainLocaleStrings: localeStrings(''),
    getDaysOnMain: () => 0,
    productionConstants: CONSTANTS,
    mainConstants: CONSTANTS,
    productionCliPackage: CLI_PACKAGE,
    mainCliPackage: CLI_PACKAGE,
  };
  assert.deepEqual(getDeployBlockers(unchanged), []);
  assert.deepEqual(
    getDeployBlockers({
      ...unchanged,
      mainStrings: `${STRINGS}${NEW_STRING}`,
      mainLocaleStrings: localeStrings(NEW_STRING, { it: '', ru: '' }),
      mainConstants: CONSTANTS.replace('38', '39').replace('79', '80'),
      mainCliPackage: CLI_PACKAGE.replace('0.13.0', '0.14.0'),
    }),
    [
      'The new string Greeting--bye has no translation yet in it, ru',
      'GECKO_PROFILE_VERSION changed from 38 to 39',
      'PROCESSED_PROFILE_VERSION changed from 79 to 80',
      'The profiler-cli version changed from 0.13.0 to 0.14.0',
    ]
  );
});

test('getDeployBlockers stops waiting for translations after 5 days', () => {
  const daysOnMain = { 'Greeting--bye': 5, 'Greeting--night': 4.9 };
  assert.deepEqual(
    getDeployBlockers({
      productionStrings: STRINGS,
      mainStrings: `${STRINGS}${NEW_STRING}Greeting--night = Good night\n`,
      mainLocaleStrings: localeStrings(''),
      getDaysOnMain: (id) => daysOnMain[id],
      productionConstants: CONSTANTS,
      mainConstants: CONSTANTS,
      productionCliPackage: CLI_PACKAGE,
      mainCliPackage: CLI_PACKAGE,
    }),
    [
      `The new string Greeting--night has no translation yet in ${REQUIRED_LOCALES.join(', ')}`,
    ]
  );
});

const PRODUCTION = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);
const MERGE_COMMIT = 'c'.repeat(40);
const MAIN_TREE = 'd'.repeat(40);
const NOW = Date.UTC(2026, 11, 18);
const DAY_IN_SECONDS = 24 * 60 * 60;

/**
 * Create a fake git command for a repository whose main branch has two commits
 * that are not on production. `calls` collects the arguments of every call.
 */
function createFakeGit({
  commits = '- Fix a bug\n- Clarify a comment',
  mainStrings = STRINGS,
  mainLocaleStrings = localeStrings(''),
  newStringCommitTimes = '',
  mainConstants = CONSTANTS,
  mainCliPackage = CLI_PACKAGE,
  mergedTree = MAIN_TREE,
} = {}) {
  const outputs = new Map([
    ['fetch origin main production', ''],
    ['rev-parse origin/main', MAIN],
    ['rev-parse origin/production', PRODUCTION],
    [
      `log --first-parent --reverse --format=- %s ${PRODUCTION}..${MAIN}`,
      commits,
    ],
    [`show ${PRODUCTION}:locales/en-US/app.ftl`, STRINGS],
    [`show ${MAIN}:locales/en-US/app.ftl`, mainStrings],
    ...REQUIRED_LOCALES.map((locale) => [
      `show ${MAIN}:locales/${locale}/app.ftl`,
      mainLocaleStrings[locale],
    ]),
    [
      `log --first-parent --format=%ct -G^Greeting--bye[[:space:]]*= ${PRODUCTION}..${MAIN} -- locales/en-US/app.ftl`,
      newStringCommitTimes,
    ],
    [`show ${PRODUCTION}:src/app-logic/constants.ts`, CONSTANTS],
    [`show ${MAIN}:src/app-logic/constants.ts`, mainConstants],
    [`show ${PRODUCTION}:profiler-cli/package.json`, CLI_PACKAGE],
    [`show ${MAIN}:profiler-cli/package.json`, mainCliPackage],
    [`merge-tree --write-tree ${PRODUCTION} ${MAIN}`, mergedTree],
    [`rev-parse ${MAIN}^{tree}`, MAIN_TREE],
    [`rev-parse --short ${MAIN}`, 'bbbbbbb'],
    [`push origin ${MERGE_COMMIT}:refs/heads/production`, ''],
  ]);
  const calls = [];
  const git = (...args) => {
    calls.push(args);
    if (args[0] === 'commit-tree') {
      return MERGE_COMMIT;
    }
    const output = outputs.get(args.join(' '));
    if (output === undefined) {
      throw new Error(`Unexpected git call: ${args.join(' ')}`);
    }
    return output;
  };
  return { git, calls };
}

function changingCalls(calls) {
  return calls.filter(([command]) => ['commit-tree', 'push'].includes(command));
}

test('deployToProduction merges main into production', () => {
  const { git, calls } = createFakeGit();
  assert.equal(
    deployToProduction({ remote: 'origin', dryRun: false, git }),
    MERGE_COMMIT
  );
  assert.deepEqual(changingCalls(calls), [
    [
      'commit-tree',
      MAIN_TREE,
      '-p',
      PRODUCTION,
      '-p',
      MAIN,
      '-m',
      'Deploy bbbbbbb automatically\n\n- Fix a bug\n- Clarify a comment\n',
    ],
    ['push', 'origin', `${MERGE_COMMIT}:refs/heads/production`],
  ]);
});

test('deployToProduction changes nothing in a dry run', () => {
  const { git, calls } = createFakeGit();
  assert.equal(
    deployToProduction({ remote: 'origin', dryRun: true, git }),
    null
  );
  assert.deepEqual(changingCalls(calls), []);
});

test('deployToProduction has nothing to do when production contains main', () => {
  const { git, calls } = createFakeGit({ commits: '' });
  assert.equal(
    deployToProduction({ remote: 'origin', dryRun: false, git }),
    null
  );
  assert.deepEqual(changingCalls(calls), []);
});

test('deployToProduction waits for the translations of a new string', () => {
  const { git, calls } = createFakeGit({
    mainStrings: `${STRINGS}${NEW_STRING}`,
    mainLocaleStrings: localeStrings(NEW_STRING, { nl: '' }),
    newStringCommitTimes: String(NOW / 1000 - DAY_IN_SECONDS),
  });
  assert.equal(
    deployToProduction({ remote: 'origin', dryRun: false, git, now: NOW }),
    null
  );
  assert.deepEqual(changingCalls(calls), []);
});

test('deployToProduction deploys a new string that every required locale has', () => {
  const { git, calls } = createFakeGit({
    mainStrings: `${STRINGS}${NEW_STRING}`,
    mainLocaleStrings: localeStrings(NEW_STRING),
  });
  assert.equal(
    deployToProduction({ remote: 'origin', dryRun: false, git, now: NOW }),
    MERGE_COMMIT
  );
  assert.equal(changingCalls(calls).length, 2);
});

test('deployToProduction deploys an untranslated string 5 days after it landed', () => {
  const { git, calls } = createFakeGit({
    mainStrings: `${STRINGS}${NEW_STRING}`,
    // The string was changed again a day ago.
    newStringCommitTimes: [
      NOW / 1000 - DAY_IN_SECONDS,
      NOW / 1000 - 5 * DAY_IN_SECONDS,
    ].join('\n'),
  });
  assert.equal(
    deployToProduction({ remote: 'origin', dryRun: false, git, now: NOW }),
    MERGE_COMMIT
  );
  assert.equal(changingCalls(calls).length, 2);
});

test('deployToProduction fails when it cannot date a new string', () => {
  const { git, calls } = createFakeGit({
    mainStrings: `${STRINGS}${NEW_STRING}`,
  });
  assert.throws(
    () =>
      deployToProduction({ remote: 'origin', dryRun: false, git, now: NOW }),
    /Could not find the commit that added Greeting--bye/
  );
  assert.deepEqual(changingCalls(calls), []);
});

test('deployToProduction waits for a manual release after a format version bump', () => {
  const { git, calls } = createFakeGit({
    mainConstants: CONSTANTS.replace('79', '80'),
  });
  assert.equal(
    deployToProduction({ remote: 'origin', dryRun: false, git }),
    null
  );
  assert.deepEqual(changingCalls(calls), []);
});

test('deployToProduction waits for a manual release after a profiler-cli version bump', () => {
  const { git, calls } = createFakeGit({
    mainCliPackage: CLI_PACKAGE.replace('0.13.0', '0.14.0'),
  });
  assert.equal(
    deployToProduction({ remote: 'origin', dryRun: false, git }),
    null
  );
  assert.deepEqual(changingCalls(calls), []);
});

test('deployToProduction refuses to merge when production has its own changes', () => {
  const { git, calls } = createFakeGit({ mergedTree: 'e'.repeat(40) });
  assert.throws(
    () => deployToProduction({ remote: 'origin', dryRun: false, git }),
    /Production has changes that are not on main/
  );
  assert.deepEqual(changingCalls(calls), []);
});
