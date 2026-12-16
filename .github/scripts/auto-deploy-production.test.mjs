import assert from 'assert/strict';
import { test } from 'node:test';

import {
  deployToProduction,
  getAddedOrChangedStringIds,
  getDeployBlockers,
  parseProfileVersions,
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

test('getAddedOrChangedStringIds ignores comments, moves and removals', () => {
  const reordered = `Button--save =
    .title = Save the { -brand-name } profile

# Another comment
-brand-name = Firefox
`;
  assert.deepEqual(getAddedOrChangedStringIds(STRINGS, STRINGS), []);
  assert.deepEqual(getAddedOrChangedStringIds(STRINGS, reordered), []);
});

test('getAddedOrChangedStringIds finds new and changed strings', () => {
  assert.deepEqual(
    getAddedOrChangedStringIds(
      STRINGS,
      `${STRINGS}Greeting--bye = Goodbye\n`
        .replace('= Firefox', '= Nightly')
        .replace('.title = Save', '.title = Download')
    ),
    ['-brand-name', 'Button--save', 'Greeting--bye']
  );
  assert.deepEqual(
    getAddedOrChangedStringIds(
      STRINGS,
      `${STRINGS}    .aria-label = Save\n`.replace('= Hello', '=\n    Hello')
    ),
    ['Greeting--hello', 'Button--save']
  );
});

test('getAddedOrChangedStringIds compares every line of a multi-line string', () => {
  assert.deepEqual(
    getAddedOrChangedStringIds(
      STRINGS,
      STRINGS.replace('release population.', 'release population.\n# A comment')
    ),
    []
  );
  assert.deepEqual(
    getAddedOrChangedStringIds(
      STRINGS,
      STRINGS.replace('release population', 'users of a release')
    ),
    ['Warning--debug-build']
  );
  assert.deepEqual(
    getAddedOrChangedStringIds(
      STRINGS,
      STRINGS.replace(
        'release population.',
        'release population.\n    Be careful.'
      )
    ),
    ['Warning--debug-build']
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

test('getDeployBlockers lists string changes and version bumps', () => {
  const unchanged = {
    productionStrings: STRINGS,
    mainStrings: STRINGS,
    productionConstants: CONSTANTS,
    mainConstants: CONSTANTS,
    productionCliPackage: CLI_PACKAGE,
    mainCliPackage: CLI_PACKAGE,
  };
  assert.deepEqual(getDeployBlockers(unchanged), []);
  assert.deepEqual(
    getDeployBlockers({
      ...unchanged,
      mainStrings: `${STRINGS}Greeting--bye = Goodbye\n`,
      mainConstants: CONSTANTS.replace('38', '39').replace('79', '80'),
      mainCliPackage: CLI_PACKAGE.replace('0.13.0', '0.14.0'),
    }),
    [
      'locales/en-US/app.ftl has new or changed strings: Greeting--bye',
      'GECKO_PROFILE_VERSION changed from 38 to 39',
      'PROCESSED_PROFILE_VERSION changed from 79 to 80',
      'The profiler-cli version changed from 0.13.0 to 0.14.0',
    ]
  );
});

const PRODUCTION = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);
const MERGE_COMMIT = 'c'.repeat(40);
const MAIN_TREE = 'd'.repeat(40);

/**
 * Create a fake git command for a repository whose main branch has two commits
 * that are not on production. `calls` collects the arguments of every call.
 */
function createFakeGit({
  commits = '- Fix a bug\n- Clarify a comment',
  mainStrings = STRINGS,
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

test('deployToProduction waits for a manual release after a string change', () => {
  const { git, calls } = createFakeGit({
    mainStrings: `${STRINGS}Greeting--bye = Goodbye\n`,
  });
  assert.equal(
    deployToProduction({ remote: 'origin', dryRun: false, git }),
    null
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
