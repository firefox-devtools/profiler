/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import esbuild from 'esbuild';
import { nodeBaseConfig } from './lib/esbuild-configs.mjs';
import { noReactPlugin } from './lib/esbuild-plugins.mjs';

const profileQueryConfig = {
  ...nodeBaseConfig,
  entryPoints: ['src/profile-query/index.ts'],
  outfile: 'dist/profile-query.js',
  external: [...nodeBaseConfig.external, 'gecko-profiler-demangle'],
  plugins: [...nodeBaseConfig.plugins, noReactPlugin()],
};

async function build() {
  await esbuild.build(profileQueryConfig);
  console.log('✅ Profile-query build completed');
}

build().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
