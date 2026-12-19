/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Shared config for projects that need a browser-like (jsdom) environment.
// CLI unit tests use the same environment because they import browser-side
// fixtures to construct profile data.
const browserEnvConfig = {
  testEnvironment: './src/test/custom-environment',
  setupFilesAfterEnv: ['jest-extended/all', './src/test/setup.ts'],
  moduleFileExtensions: ['js', 'jsx', 'ts', 'tsx'],
  resolver: './jest-resolver.js',

  transform: {
    '\\.([jt]sx?|mjs)$': 'babel-jest',
    '\\.txt$': '<rootDir>/src/test/fixtures/mocks/text-transform.js',
  },

  // Transform ESM modules to CommonJS for Jest
  // These packages ship as pure ESM and need to be transformed by Babel
  transformIgnorePatterns: [
    '/node_modules/(?!(query-string|iongraph-web|split-on-first|filter-obj|fetch-mock|devtools-reps|json-slabs|commander|memoize-one|@codemirror/language-data|' +
      // react-markdown and its unified / micromark dependencies.
      'react-markdown|unified|remark-[^/]+|micromark[^/]*|mdast-util-[^/]+|hast-util-[^/]+|unist-util-[^/]+|vfile[^/]*|estree-util-[^/]+|' +
      'bail|ccount|character-entities[^/]*|character-reference-invalid|comma-separated-tokens|decode-named-character-reference|devlop|' +
      'html-url-attributes|is-alphabetical|is-alphanumerical|is-decimal|is-hexadecimal|is-plain-obj|longest-streak|parse-entities|' +
      'property-information|space-separated-tokens|stringify-entities|trim-lines|trough|zwitch|@ungap/structured-clone|' +
      'escape-string-regexp|markdown-table)/)',
  ],

  // Mock static assets (images, CSS, etc.)
  moduleNameMapper: {
    '\\.(jpg|jpeg|png|gif|eot|otf|webp|svg|ttf|woff|woff2|mp4|webm|wav|mp3|m4a|aac|oga|ftl)$':
      '<rootDir>/src/test/fixtures/mocks/file-mock.ts',
    '\\.(css|less)$': '<rootDir>/src/test/fixtures/mocks/style-mock.ts',
    // The CommonJS build of @codemirror/language-data loads each language with
    // a native import(), which Jest can't run from CommonJS without
    // --experimental-vm-modules. Babel turns the ESM build's import() calls
    // into require() calls (see transformIgnorePatterns above).
    '^@codemirror/language-data$':
      '<rootDir>/node_modules/@codemirror/language-data/dist/index.js',
  },

  globals: {
    AVAILABLE_STAGING_LOCALES: null,
    SOURCE_MAP_WORKER_PATH: 'src/test/fixtures/source-map.worker.stub.js',
    FORMAT_WORKER_PATH: 'src/test/fixtures/format.worker.stub.js',
    LOCALE_FILE_PATHS: null,
  },

  snapshotFormat: {
    escapeString: true,
    printBasicPrototype: true,
  },
};

const allProjects = [
  // ========================================================================
  // Browser Tests (React/browser environment)
  // ========================================================================
  {
    ...browserEnvConfig,
    displayName: 'browser',
    testMatch: ['<rootDir>/src/**/*.test.{js,jsx,ts,tsx}'],

    collectCoverageFrom: [
      'src/**/*.{js,jsx,ts,tsx}',
      '!**/node_modules/**',
      '!src/types/libdef/**',
    ],
  },

  // ========================================================================
  // CLI Unit Tests (browser/jsdom environment - imports browser-side fixtures)
  // ========================================================================
  {
    ...browserEnvConfig,
    displayName: 'cli',
    testMatch: ['<rootDir>/profiler-cli/src/test/unit/**/*.test.ts'],
  },

  // ========================================================================
  // CLI Integration Tests (Node.js environment - spawns real processes)
  // ========================================================================
  {
    displayName: 'cli-integration',
    testMatch: ['<rootDir>/profiler-cli/src/test/integration/**/*.test.ts'],

    testEnvironment: 'node',

    setupFilesAfterEnv: ['./profiler-cli/src/test/integration/setup.ts'],

    moduleFileExtensions: ['ts', 'js'],

    transform: {
      '\\.([jt]sx?|mjs)$': 'babel-jest',
    },
  },
];

// Filter projects by JEST_PROJECTS env var (comma-separated displayNames).
// Preferred over --selectProjects because that CLI flag is variadic and
// swallows positional args like `yarn test process-profile.ts`.
const filter = process.env.JEST_PROJECTS;
module.exports = {
  projects: filter
    ? allProjects.filter((p) => filter.split(',').includes(p.displayName))
    : allProjects,
};
