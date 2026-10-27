/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
import fs from 'fs';
import path from 'path';

// Plugin to mark chrome:// URLs as external in CSS
//
// This is a workaround for https://bugzilla.mozilla.org/show_bug.cgi?id=2014811
export function externalChromeUrlsPlugin() {
  return {
    name: 'external-chrome-urls',
    setup(build) {
      build.onResolve({ filter: /^chrome:\/\// }, (args) => {
        return { path: args.path, external: true };
      });
    },
  };
}

// Plugin to detect circular dependencies
export function circularDependencyPlugin() {
  return {
    name: 'circular-dependency',
    setup(build) {
      build.initialOptions.metafile = true;
      build.onEnd((result) => {
        if (!result.metafile?.inputs) {
          return;
        }

        const { inputs } = result.metafile;
        const recursionStack = new Set();
        const visited = new Set();
        const cycles = [];

        function findCycles(parentAncestors, modulePath) {
          if (recursionStack.has(modulePath)) {
            const cycleStart = parentAncestors.indexOf(modulePath);
            const cycle = [...parentAncestors.slice(cycleStart), modulePath];
            cycles.push(cycle);
            return;
          }

          if (visited.has(modulePath)) {
            return;
          }

          visited.add(modulePath);
          recursionStack.add(modulePath);

          const module = inputs[modulePath];
          if (module?.imports) {
            const ancestors = [...parentAncestors, modulePath];
            for (const imp of module.imports) {
              if (imp.path && !imp.external) {
                findCycles(ancestors, imp.path);
              }
            }
          }

          recursionStack.delete(modulePath);
        }

        for (const modulePath of Object.keys(inputs)) {
          if (!modulePath.includes('node_modules')) {
            findCycles([], modulePath);
          }
        }

        const projectCycles = cycles.filter((cycle) =>
          cycle.some((mod) => !mod.includes('node_modules'))
        );

        if (projectCycles.length > 0) {
          const uniqueCycles = new Map();
          for (const cycle of projectCycles) {
            const key = cycle.slice().sort().join('|');
            if (!uniqueCycles.has(key)) {
              uniqueCycles.set(key, cycle);
            }
          }

          const cycleMessages = Array.from(uniqueCycles.values())
            .map((cycle) => cycle.join(' ->\n'))
            .join('\n\n');

          throw new Error(
            `Circular dependencies detected:\n\n${cycleMessages}`
          );
        }
      });
    },
  };
}

/**
 * Returns the output paths that are loaded on startup for an entry point: the
 * entry chunk, its CSS bundle, and all chunks it imports statically, directly
 * or indirectly. Paths are relative to esbuild's working directory.
 */
export function getStartupOutputs(metafile, entryPoint) {
  const entry = Object.entries(metafile.outputs).find(
    ([_path, output]) => output.entryPoint === entryPoint
  );
  if (!entry) {
    throw new Error(`Entry point ${entryPoint} not found in outputs`);
  }
  const [mainBundlePath, mainBundle] = entry;
  const startupChunkPaths = new Set();
  const pending = [mainBundle];
  while (pending.length > 0) {
    for (const { path, kind, external } of pending.pop().imports) {
      if (
        kind === 'import-statement' &&
        !external &&
        !startupChunkPaths.has(path)
      ) {
        startupChunkPaths.add(path);
        pending.push(metafile.outputs[path]);
      }
    }
  }
  return {
    mainBundlePath,
    cssBundlePath: mainBundle.cssBundle,
    startupChunkPaths: [...startupChunkPaths],
  };
}

// Plugin to fail node builds that bundle React. Node tools share
// profile-logic with the web app, so an import from a component module or from
// a package that depends on React can silently add it to their bundles.
export function noReactPlugin() {
  return {
    name: 'no-react',
    setup(build) {
      build.initialOptions.metafile = true;
      build.onEnd((result) => {
        if (!result.metafile?.inputs) {
          return;
        }
        const { inputs, outputs } = result.metafile;
        const isReact = (modulePath) =>
          /(^|\/)node_modules\/(react|react-dom)\//.test(modulePath);

        // Find the shortest import chain from an entry point to React.
        const queue = Object.values(outputs)
          .map((output) => output.entryPoint)
          .filter(Boolean)
          .map((entryPoint) => [entryPoint]);
        const visited = new Set(queue.map((chain) => chain[0]));
        while (queue.length > 0) {
          const chain = queue.shift();
          const modulePath = chain[chain.length - 1];
          if (isReact(modulePath)) {
            throw new Error(
              `React must not be bundled into node tools. It is imported through:\n\n${chain.join(' ->\n')}`
            );
          }
          for (const imp of inputs[modulePath]?.imports ?? []) {
            if (imp.path && !imp.external && !visited.has(imp.path)) {
              visited.add(imp.path);
              queue.push([...chain, imp.path]);
            }
          }
        }
      });
    },
  };
}

// Plugin to generate HTML file with script/style tags
export function generateHtmlPlugin(options) {
  return {
    name: 'firefox-profiler-generate-html',
    setup(build) {
      const { outdir, publicPath } = build.initialOptions;
      build.initialOptions.metafile = true;
      build.onEnd((result) => {
        const { entryPoint, templateHTML, filename, preloadedLocalePath } =
          options;
        const metafile = result.metafile;

        if (!metafile?.outputs) {
          throw new Error('No outputs detected');
        }

        const { mainBundlePath, cssBundlePath, startupChunkPaths } =
          getStartupOutputs(metafile, entryPoint);

        function convertPath(absolutePath) {
          const prefix = outdir + '/';
          if (!absolutePath?.startsWith?.(prefix)) {
            throw new Error(`Path ${absolutePath} is outside outdir ${outdir}`);
          }
          const relativePath = absolutePath.slice(prefix.length);
          return publicPath ? publicPath + relativePath : relativePath;
        }

        const headTags = [];

        if (preloadedLocalePath) {
          headTags.push(
            `<link rel="preload" href="${preloadedLocalePath}" as="fetch">`
          );
        }

        headTags.push(
          `<script src="${convertPath(mainBundlePath)}" type="module"></script>`
        );

        if (cssBundlePath) {
          headTags.push(
            `<link rel="stylesheet" href="${convertPath(cssBundlePath)}">`
          );
        }

        for (const chunkPath of startupChunkPaths) {
          headTags.push(
            `<link rel="modulepreload" href="${convertPath(chunkPath)}">`
          );
        }

        const headContent = headTags.map((tag) => '    ' + tag).join('\n');
        const html = templateHTML.replace(
          '</head>',
          '\n' + headContent + '\n  </head>'
        );

        fs.writeFileSync(outdir + '/' + filename, html);
      });
    },
  };
}

// commander imports a handful of Node built-ins at module level. In the browser
// we only use its parser with exitOverride() and configureOutput(), so redirect
// those imports to small shims instead of failing the build.
const NODE_SHIMS = {
  'node:events': 'src/utils/node-shims/events.ts',
  'node:process': 'src/utils/node-shims/process.ts',
  'node:util': 'src/utils/node-shims/util.ts',
  'node:fs': 'src/utils/node-shims/unsupported.ts',
  'node:path': 'src/utils/node-shims/unsupported.ts',
  'node:child_process': 'src/utils/node-shims/unsupported.ts',
};

export function commanderNodeShimsPlugin({ projectRoot }) {
  return {
    name: 'commander-node-shims',
    setup(build) {
      build.onResolve(
        { filter: /^node:(events|process|util|fs|path|child_process)$/ },
        (args) => {
          if (!/[\\/]node_modules[\\/]commander[\\/]/.test(args.importer)) {
            return undefined;
          }
          return { path: path.join(projectRoot, NODE_SHIMS[args.path]) };
        }
      );
    },
  };
}
