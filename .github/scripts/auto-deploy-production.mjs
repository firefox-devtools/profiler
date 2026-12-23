// This script merges main into production when the changes that are not
// deployed yet can go out without a manual release. It is described in
// docs-developer/deploying.md. Keep both aligned whenever the deployment
// process changes.

import { execFileSync } from 'child_process';
import { appendFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { parseArgs } from 'util';

const STRINGS_PATH = 'locales/en-US/app.ftl';
// A new string is deployed once all of these locales have a translation for it.
export const REQUIRED_LOCALES = [
  'de',
  'en-GB',
  'ia',
  'it',
  'nl',
  'ru',
  'sv-SE',
  'zh-TW',
];
// A new string is deployed without its translations after this many days on main.
const MAX_DAYS_WITHOUT_TRANSLATIONS = 5;
const CONSTANTS_PATH = 'src/app-logic/constants.ts';
const CLI_PACKAGE_PATH = 'profiler-cli/package.json';
const VERSION_CONSTANTS = [
  'GECKO_PROFILE_VERSION',
  'PROCESSED_PROFILE_VERSION',
];

/**
 * List the IDs of the Fluent messages and terms in a source text.
 */
export function parseFluentIds(source) {
  const ids = new Set();
  for (const line of source.split(/\r?\n/)) {
    const match = /^(-?[a-zA-Z][\w-]*)\s*=/.exec(line);
    if (match) {
      ids.add(match[1]);
    }
  }
  return ids;
}

/**
 * Map the ID of every string that is on main but not on production to the
 * required locales that have no translation for it. Fully translated strings
 * are left out. `mainLocaleStrings` maps each required locale to its source
 * text on main.
 */
export function getUntranslatedStrings(
  productionStrings,
  mainStrings,
  mainLocaleStrings
) {
  const productionIds = parseFluentIds(productionStrings);
  const localeIds = REQUIRED_LOCALES.map((locale) => ({
    locale,
    ids: parseFluentIds(mainLocaleStrings[locale]),
  }));
  const untranslated = new Map();
  for (const id of parseFluentIds(mainStrings)) {
    if (productionIds.has(id)) {
      continue;
    }
    const missingLocales = localeIds
      .filter(({ ids }) => !ids.has(id))
      .map(({ locale }) => locale);
    if (missingLocales.length > 0) {
      untranslated.set(id, missingLocales);
    }
  }
  return untranslated;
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
 * List the reasons why the changes between production and main can't be
 * deployed automatically yet. `getDaysOnMain` returns for how many days a
 * string ID has been on main.
 */
export function getDeployBlockers({
  productionStrings,
  mainStrings,
  mainLocaleStrings,
  getDaysOnMain,
  productionConstants,
  mainConstants,
  productionCliPackage,
  mainCliPackage,
}) {
  const blockers = [];
  const untranslatedStrings = getUntranslatedStrings(
    productionStrings,
    mainStrings,
    mainLocaleStrings
  );
  for (const [id, missingLocales] of untranslatedStrings) {
    if (getDaysOnMain(id) < MAX_DAYS_WITHOUT_TRANSLATIONS) {
      blockers.push(
        `The new string ${id} has no translation yet in ${missingLocales.join(', ')}`
      );
    }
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

function report(message) {
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
  }
}

/**
 * Merge main into production on the remote, unless the changes that are not
 * deployed yet have to wait. `git` runs a git command and returns its output.
 * `now` is the current time in milliseconds. Returns the pushed merge commit,
 * or null when nothing was pushed.
 */
export function deployToProduction({ remote, dryRun, git, now = Date.now() }) {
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
    mainLocaleStrings: Object.fromEntries(
      REQUIRED_LOCALES.map((locale) => [
        locale,
        git('show', `${main}:locales/${locale}/app.ftl`),
      ])
    ),
    getDaysOnMain: (id) => {
      // The oldest commit comes last.
      const commitTimes = git(
        'log',
        '--first-parent',
        '--format=%ct',
        `-G^${id}[[:space:]]*=`,
        `${production}..${main}`,
        '--',
        STRINGS_PATH
      );
      if (commitTimes === '') {
        throw new Error(`Could not find the commit that added ${id}.`);
      }
      const landingTime = Number(commitTimes.split('\n').at(-1));
      return (now / 1000 - landingTime) / (24 * 60 * 60);
    },
    productionConstants: git('show', `${production}:${CONSTANTS_PATH}`),
    mainConstants: git('show', `${main}:${CONSTANTS_PATH}`),
    productionCliPackage: git('show', `${production}:${CLI_PACKAGE_PATH}`),
    mainCliPackage: git('show', `${main}:${CLI_PACKAGE_PATH}`),
  });
  if (blockers.length > 0) {
    report(
      [
        `Not deploying ${main} automatically yet:`,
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
