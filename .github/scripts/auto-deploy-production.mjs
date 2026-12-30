// This script merges main into production when the changes that are not
// deployed yet can go out without a manual release. It is described in
// docs-developer/deploying.md. Keep both aligned whenever the deployment
// process changes.

import { execFileSync } from 'child_process';
import { appendFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { parseArgs } from 'util';

const STRINGS_PATH = 'locales/en-US/app.ftl';
const CONSTANTS_PATH = 'src/app-logic/constants.ts';
const CLI_PACKAGE_PATH = 'profiler-cli/package.json';
const VERSION_CONSTANTS = [
  'GECKO_PROFILE_VERSION',
  'PROCESSED_PROFILE_VERSION',
];

/**
 * Map every Fluent message and term ID to its source text. Comments are left
 * out, so that changing them doesn't count as a string change.
 */
export function parseFluentEntries(source) {
  const entries = new Map();
  let currentId = null;
  for (const line of source.split(/\r?\n/)) {
    if (line.startsWith('#')) {
      continue;
    }
    const match = /^(-?[a-zA-Z][\w-]*)\s*=/.exec(line);
    if (match) {
      currentId = match[1];
      entries.set(currentId, line);
    } else if (currentId !== null) {
      entries.set(currentId, `${entries.get(currentId)}\n${line}`);
    }
  }
  for (const [id, text] of entries) {
    entries.set(id, text.trimEnd());
  }
  return entries;
}

/**
 * List the IDs of the strings that are new or different in the new source.
 * Removed strings are not listed, they don't need any localization work.
 */
export function getAddedOrChangedStringIds(oldSource, newSource) {
  const oldEntries = parseFluentEntries(oldSource);
  const ids = [];
  for (const [id, text] of parseFluentEntries(newSource)) {
    if (oldEntries.get(id) !== text) {
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Read the Gecko and processed profile format versions from the source of
 * src/app-logic/constants.ts.
 */
export function parseProfileVersions(source) {
  const versions = {};
  for (const name of VERSION_CONSTANTS) {
    const match = new RegExp(`^export const ${name} = (\\d+);$`, 'm').exec(
      source
    );
    if (!match) {
      throw new Error(`Could not find ${name} in ${CONSTANTS_PATH}.`);
    }
    versions[name] = Number(match[1]);
  }
  return versions;
}

/**
 * List the reasons why the changes between production and main need a manual
 * release. The list is empty when they can be deployed automatically.
 */
export function getDeployBlockers({
  productionStrings,
  mainStrings,
  productionConstants,
  mainConstants,
  productionCliPackage,
  mainCliPackage,
}) {
  const blockers = [];
  const stringIds = getAddedOrChangedStringIds(productionStrings, mainStrings);
  if (stringIds.length > 0) {
    blockers.push(
      `${STRINGS_PATH} has new or changed strings: ${stringIds.join(', ')}`
    );
  }
  const productionVersions = parseProfileVersions(productionConstants);
  const mainVersions = parseProfileVersions(mainConstants);
  for (const name of VERSION_CONSTANTS) {
    if (productionVersions[name] !== mainVersions[name]) {
      blockers.push(
        `${name} changed from ${productionVersions[name]} to ${mainVersions[name]}`
      );
    }
  }
  const productionCliVersion = JSON.parse(productionCliPackage).version;
  const mainCliVersion = JSON.parse(mainCliPackage).version;
  if (productionCliVersion !== mainCliVersion) {
    blockers.push(
      `The profiler-cli version changed from ${productionCliVersion} to ${mainCliVersion}`
    );
  }
  return blockers;
}

export function report(message) {
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
  }
}

/**
 * Merge main into production on the remote, unless the changes that are not
 * deployed yet need a manual release. `git` runs a git command and returns its
 * output. Returns the pushed merge commit, or null when nothing was pushed.
 */
export function deployToProduction({ remote, dryRun, git }) {
  console.log(`Fetching main and production from ${remote}.`);
  git('fetch', remote, 'main', 'production');
  const main = git('rev-parse', `${remote}/main`);
  const production = git('rev-parse', `${remote}/production`);

  const commits = git(
    'log',
    '--first-parent',
    '--reverse',
    '--format=- %s',
    `${production}..${main}`
  );
  if (commits === '') {
    report('Production already contains main. Nothing to deploy.');
    return null;
  }

  const blockers = getDeployBlockers({
    productionStrings: git('show', `${production}:${STRINGS_PATH}`),
    mainStrings: git('show', `${main}:${STRINGS_PATH}`),
    productionConstants: git('show', `${production}:${CONSTANTS_PATH}`),
    mainConstants: git('show', `${main}:${CONSTANTS_PATH}`),
    productionCliPackage: git('show', `${production}:${CLI_PACKAGE_PATH}`),
    mainCliPackage: git('show', `${main}:${CLI_PACKAGE_PATH}`),
  });
  if (blockers.length > 0) {
    report(
      [
        `Not deploying ${main} automatically. These changes wait for a manual release:`,
        ...blockers.map((blocker) => `- ${blocker}`),
      ].join('\n')
    );
    return null;
  }

  // The merge happens without a working tree. This fails on conflicts.
  const tree = git('merge-tree', '--write-tree', production, main);
  if (tree !== git('rev-parse', `${main}^{tree}`)) {
    throw new Error(
      `Merging ${main} into production would not result in the same files as main. Production has changes that are not on main.`
    );
  }

  const shortMain = git('rev-parse', '--short', main);
  const message = `Deploy ${shortMain} automatically\n\n${commits}\n`;
  if (dryRun) {
    report(
      `[dry-run] Would merge ${main} into production and push it to ${remote}, with this message:\n\n${message}`
    );
    return null;
  }

  const mergeCommit = git(
    'commit-tree',
    tree,
    '-p',
    production,
    '-p',
    main,
    '-m',
    message
  );
  console.log(`Pushing the merge commit ${mergeCommit} to ${remote}.`);
  // This isn't a force push: it is rejected if production changed meanwhile.
  git('push', remote, `${mergeCommit}:refs/heads/production`);
  report(`Deployed ${main} to production with ${mergeCommit}.`);
  return mergeCommit;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      remote: { type: 'string', default: 'origin' },
    },
  });
  deployToProduction({
    remote: values.remote,
    dryRun: values['dry-run'],
    git: (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd(),
  });
}
