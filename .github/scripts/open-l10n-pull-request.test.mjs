import assert from 'assert/strict';
import { test } from 'node:test';

import { openL10nPullRequest } from './open-l10n-pull-request.mjs';

// The reports of these tests must not end up in the summary of a CI run.
delete process.env.GITHUB_STEP_SUMMARY;

const PULL_REQUEST_URL = 'https://github.com/firefox-devtools/profiler/pull/1';
const CHANGED_FILES = 'locales/fr/app.ftl\nlocales/de/app.ftl';
const BODY = 'Updated locales: de, fr.';

/**
 * Create fakes for git and gh, for a repository where l10n changed
 * `changedFiles` and `openPullRequests` are open from a branch called l10n.
 */
function createFakes({ changedFiles = CHANGED_FILES, openPullRequests = [] }) {
  const ghCalls = [];
  const git = (...args) => {
    switch (args.join(' ')) {
      case 'fetch origin main l10n':
        return '';
      case 'diff --name-only origin/main...origin/l10n':
        return changedFiles;
      default:
        throw new Error(`Unexpected git call: ${args.join(' ')}`);
    }
  };
  const gh = (...args) => {
    ghCalls.push(args);
    switch (args[1]) {
      case 'list':
        return JSON.stringify(openPullRequests);
      case 'create':
        return PULL_REQUEST_URL;
      case 'edit':
        return '';
      default:
        throw new Error(`Unexpected gh call: ${args.join(' ')}`);
    }
  };
  return { git, gh, ghCalls };
}

function changingCalls(ghCalls) {
  return ghCalls.filter(([, command]) => command !== 'list');
}

function open(fakes, dryRun = false) {
  return openL10nPullRequest({
    remote: 'origin',
    dryRun,
    git: fakes.git,
    gh: fakes.gh,
  });
}

test('openL10nPullRequest opens a pull request and requests reviews', () => {
  const fakes = createFakes({});
  assert.equal(open(fakes), PULL_REQUEST_URL);

  const [call, ...otherCalls] = changingCalls(fakes.ghCalls);
  assert.deepEqual(otherCalls, []);
  assert.match(call[9], /^🔃 Sync: l10n -> main \(\w+ \d+, \d+\)$/);
  assert.deepEqual(call.toSpliced(9, 1), [
    'pr',
    'create',
    '--repo',
    'firefox-devtools/profiler',
    '--base',
    'main',
    '--head',
    'l10n',
    '--title',
    '--body',
    BODY,
    '--reviewer',
    'canova,mstange,fatadel',
  ]);
});

test('openL10nPullRequest has nothing to do without localization changes', () => {
  const fakes = createFakes({ changedFiles: '' });
  assert.equal(open(fakes), null);
  assert.deepEqual(fakes.ghCalls, []);
});

test('openL10nPullRequest keeps an open pull request that is up to date', () => {
  const fakes = createFakes({
    openPullRequests: [
      {
        number: 1,
        url: PULL_REQUEST_URL,
        body: BODY,
        isCrossRepository: false,
      },
    ],
  });
  assert.equal(open(fakes), PULL_REQUEST_URL);
  assert.deepEqual(changingCalls(fakes.ghCalls), []);
});

test('openL10nPullRequest updates the locales of an open pull request', () => {
  const fakes = createFakes({
    openPullRequests: [
      {
        number: 1,
        url: PULL_REQUEST_URL,
        body: 'Updated locales: de.',
        isCrossRepository: false,
      },
    ],
  });
  assert.equal(open(fakes), PULL_REQUEST_URL);
  assert.deepEqual(changingCalls(fakes.ghCalls), [
    ['pr', 'edit', '1', '--repo', 'firefox-devtools/profiler', '--body', BODY],
  ]);
});

test('openL10nPullRequest ignores a pull request from the l10n branch of a fork', () => {
  const fakes = createFakes({
    openPullRequests: [
      { number: 2, url: 'fork', body: BODY, isCrossRepository: true },
    ],
  });
  assert.equal(open(fakes), PULL_REQUEST_URL);
  assert.equal(changingCalls(fakes.ghCalls)[0][1], 'create');
});

test('openL10nPullRequest changes nothing in a dry run', () => {
  const withoutPullRequest = createFakes({});
  assert.equal(open(withoutPullRequest, true), null);
  assert.deepEqual(changingCalls(withoutPullRequest.ghCalls), []);

  const withOutdatedPullRequest = createFakes({
    openPullRequests: [
      {
        number: 1,
        url: PULL_REQUEST_URL,
        body: 'Updated locales: de.',
        isCrossRepository: false,
      },
    ],
  });
  assert.equal(open(withOutdatedPullRequest, true), PULL_REQUEST_URL);
  assert.deepEqual(changingCalls(withOutdatedPullRequest.ghCalls), []);
});
