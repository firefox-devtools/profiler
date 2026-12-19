# Profile Query Library

A library for programmatically querying the contents of a Firefox Profiler profile.

## Usage

### Building

```bash
yarn build-profile-query
```

### Programmatic Usage

```javascript
// Node.js interactive session
const { ProfileQuerierNode } = (await import('./dist/profile-query.js'))
  .default;

// Load from file
const p1 = await ProfileQuerierNode.load('/path/to/profile.json.gz');

// Load from profiler.firefox.com URL
const p2 = await ProfileQuerierNode.load(
  'https://profiler.firefox.com/from-url/http%3A%2F%2Fexample.com%2Fprofile.json/'
);

// Load from share URL
const p3 = await ProfileQuerierNode.load('https://share.firefox.dev/4oLEjCw');

// Query the profile
const profileInfo = await p1.profileInfo();
const threadInfo = await p1.threadInfo();
const samples = await p1.threadSamples();
```

All query methods return structured result objects (typed as `WithContext<...>` or a specific result type), not plain strings. The `context` field on most results includes the current selected thread and view range.

## Architecture

The library is built on top of the Firefox Profiler's Redux store and selectors:

- **ProfileQuerier** (`index.ts`): Main class that wraps a Redux store and provides query methods. Browser-safe, so the web app can run it on its live store.
- **ProfileQuerierNode** (`node.ts`): Adds the Node-only parts: loading a profile from a file or URL, `profile save`, `screenshot save`, and reading source map files from disk.
- **TimestampManager**: Manages timestamp naming for time range queries
- **ThreadMap**: Maps thread handles (e.g., `t-0`, `t-1`) to thread indexes
- **marker-map**: Builds and parses marker handles (e.g., `m-0-42`, or `m-0+2-42` for a merged thread selection), which encode the thread index and the marker index within that thread
- **FilterStack**: Manages per-thread stacks of sample filters (backed by Redux transforms)
- **Function handles**: Canonical handles like `f-123` refer to shared `profile.shared.funcTable` indices and are stable across sessions for the same processed profile data
- **Source handles**: Handles like `src-3` refer to `profile.shared.sources` indices and, like function handles, are stable across sessions for the same profile
- **Formatters**: Format query results into structured result objects

All query results are returned as typed result objects containing structured data. The CLI layer in `profiler-cli` is responsible for formatting these into human-readable text.
