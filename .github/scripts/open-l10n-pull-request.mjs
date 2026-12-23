// This script opens the pull request that merges l10n into main, as soon as
// l10n has localization changes that are not on main. It is described in
// docs-developer/deploying.md. Keep both aligned whenever the deployment
// process changes.

import { execFileSync } from 'child_process';
import { pathToFileURL } from 'url';
import { parseArgs } from 'util';

import {
  buildL10nPullRequestBody,
  buildL10nPullRequestTitle,
  collectUpdatedLocales,
  repository,
  reviewers,
} from '../../bin/deploy-prod.mts';
import { report } from './auto-deploy-production.mjs';

/**
 * Open the pull request from l10n into main, or update the description of the
 * open one, when l10n has localization changes that are not on main. `git` and
 * `gh` run a command and return its output. Returns the URL of the pull
 * request, or null when there is none.
 */
export function openL10nPullRequest({ remote, dryRun, git, gh }) {
  console.log(`Fetching main and l10n from ${remote}.`);
  git('fetch', remote, 'main', 'l10n');
  const locales = collectUpdatedLocales(
    git('diff', '--name-only', `${remote}/main...${remote}/l10n`)
  );
  if (locales.length === 0) {
    report('The l10n branch has no localization changes for main.');
    return null;
  }

  const body = buildL10nPullRequestBody(locales);
  const openPullRequests = JSON.parse(
    gh(
      'pr',
      'list',
      '--repo',
      repository,
      '--state',
      'open',
      '--base',
      'main',
      '--head',
      'l10n',
      '--json',
      'number,url,body,isCrossRepository'
    )
  );
  // A fork can also have a branch called l10n.
  const pullRequest = openPullRequests.find(
    ({ isCrossRepository }) => !isCrossRepository
  );

  if (pullRequest) {
    if (pullRequest.body === body) {
      report(`${pullRequest.url} is already open and up to date.`);
    } else if (dryRun) {
      report(
        `[dry-run] Would update the description of ${pullRequest.url} to: ${body}`
      );
    } else {
      gh(
        'pr',
        'edit',
        String(pullRequest.number),
        '--repo',
        repository,
        '--body',
        body
      );
      report(`Updated the description of ${pullRequest.url}: ${body}`);
    }
    return pullRequest.url;
  }

  const title = buildL10nPullRequestTitle();
  if (dryRun) {
    report(
      `[dry-run] Would open the pull request '${title}' and request review from ${reviewers.join(', ')}. ${body}`
    );
    return null;
  }

  const url = gh(
    'pr',
    'create',
    '--repo',
    repository,
    '--base',
    'main',
    '--head',
    'l10n',
    '--title',
    title,
    '--body',
    body,
    '--reviewer',
    reviewers.join(',')
  );
  report(`Opened ${url}. ${body}`);
  return url;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      remote: { type: 'string', default: 'origin' },
    },
  });
  const run =
    (command) =>
    (...args) =>
      execFileSync(command, args, { encoding: 'utf8' }).trimEnd();
  openL10nPullRequest({
    remote: values.remote,
    dryRun: values['dry-run'],
    git: run('git'),
    gh: run('gh'),
  });
}
