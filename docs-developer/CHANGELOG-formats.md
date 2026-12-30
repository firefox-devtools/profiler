# Processed and Gecko Profile Format Changelog

This file documents all changes in the profiler gecko and processed formats.

Note that this is not an exhaustive list. Processed profile format upgraders can be found in [processed-profile-versioning.ts](../src/profile-logic/processed-profile-versioning.ts) and gecko profile format upgraders can be found in [gecko-profile-versioning.ts](../src/profile-logic/gecko-profile-versioning.ts). Please refer to them for older upgraders or for exact implementations.

## Processed profile format

### Version 80

A new marker schema field format was added: `duration-since-field`, an object format `{ type: "duration-since-field", startTimeField }` whose value is a timestamp. It is displayed as the duration since the timestamp in the field named by `startTimeField`.

### Version 79

Three new marker schema field format types have been added: `causal-flow-id`, `causal-flow-terminating-id` and `causal-flow-nonterminating-id`, with string index values (like `flow-id`). They are flow ids that also express explicit cause/effect links between markers on any thread: the trigger, the effect that ends the flow, and an effect that leaves it open. No upgrade is needed.

### Version 78

An optional `color` field has been added to the marker schema. It holds a graph color name (such as `blue` or `orange`) and sets the color of markers of this type in timeline marker tracks and in the marker chart.

An optional `timelineStyle` field has been added to the marker schema. It sets the vertical offset, the corner shape and the borders of markers of this type in timeline marker tracks.

The upgrader adds both fields to the schemas of the marker types that had built-in timeline styles before.

### Version 77

A `generatedSource` column was added to the source table (`profile.shared.sources`). It contains the index of the corresponding "bundle" source in the source table, or null. It is only non-null on "original sources" which were obtained from a source map.

This lets us differentiate two original sources with the path "webpack://src/index.js" if they came from different generated sources / "bundles", e.g. from `https://foo.com/bundle.js` and `https://bar.com/bundle.js`. Tracking the bundle URL lets us do correct merging in the compare view, and it is useful information to keep around.

If a func has `source` 3 and `originalLocation` -> `source` 5, then source 5 will have `generatedSource` 3.

### Version 76

The `CompositorScreenshot` marker payload's `windowWidth` and `windowHeight` fields were replaced with a single `windowSize` field of the form `{ width, height }`. The `windowID` field is now always a string.

These markers are now stored as pairs of start and end markers instead of instant markers. The window ID is part of the marker name (`CompositorScreenshot <windowID>`), so starts and ends are matched by name like any other marker pair. The `CompositorScreenshotWindowDestroyed` marker is gone: it is now the end marker of that window's last screenshot. The last screenshot of a window that is never destroyed has no end marker, and is extended to the end of the thread.

Two marker schema field formats were added to describe these markers: `screenshot-size`, whose value is a `{ width, height }` object, and `screenshot-data-url`, an object format `{ type: "screenshot-data-url", sizeFieldForAspectRatio }` whose value is a string table index holding an image data URL.

A new marker schema display location, `timeline-screenshots`, was added. Markers in this location create Screenshot tracks and are grouped by marker name. Markers for the same window must use the same name, and markers for different windows must use different names.

### Version 75

The func table (`profile.shared.funcTable`) representation changed, mirroring the v71 frame table change:

- A new `flags` bitfield column was added. It can be stored as a plain array of numbers or as a `Uint8Array` (for profiles loaded from [JsonSlabs](https://github.com/mstange/json-slabs/) files). The bits are:
  - `1 << 0` — `IsJS`: this func is a JavaScript function.
  - `1 << 1` — `RelevantForJS`: this func should be treated as "relevant for JS" (e.g. DOM API label funcs).
  - `1 << 2` — `HasResource`: `resource[i]` is meaningful.
  - `1 << 3` — `HasSource`: `source[i]` is meaningful.
  - `1 << 4` — `HasLine`: `lineNumber[i]` is meaningful.
  - `1 << 5` — `HasColumn`: `columnNumber[i]` is meaningful.
  - `1 << 6` — `HasOriginalLocation`: `originalLocation[i]` is meaningful.
- The `isJS` and `relevantForJS` boolean columns were removed; the `IsJS` and `RelevantForJS` flag bits carry that information.
- The `resource`, `source`, `lineNumber`, `columnNumber`, and `originalLocation` columns are no longer nullable in-band. Each may still be stored as a plain array, but the values are always numbers, and when the corresponding "Has..." flag is unset, the value in the column is ignored (producers typically write `0`).
- The following columns can now optionally be stored as typed arrays:
  - `name` (`Int32Array`)
  - `resource` (`Int32Array`)
  - `source` (`Int32Array`)
  - `lineNumber` (`Int32Array`)
  - `columnNumber` (`Int32Array`)
  - `originalLocation` (`Int32Array`)

### Version 74

The columns of the native symbol table (`profile.shared.nativeSymbols`) can now optionally be stored as typed arrays, for profiles loaded from [JsonSlabs](https://github.com/mstange/json-slabs/) files (.jslb, .jslb.gz). Regular JS / JSON arrays are still accepted.

The "function size not known" sentinel value has changed from `null` to `-1` in both representations (JSON and JSLB).

The column types are as follows:

- `libIndex` (`Int32Array`)
- `address` (`Uint32Array`)
- `name` (`Int32Array`)
- `functionSize` (`Int32Array`)

### Version 73

FileIO marker schemas now have a `tableLabel`.

### Version 72

Marker schema fields can now include a `containsPII` array describing the categories of privacy-sensitive data they contain. Profile sanitization uses these categories instead of identifying privacy-sensitive fields from the marker type. Extension-related text markers are converted to structured payloads so their extension IDs can be annotated separately.

### Version 71

The frame table (`profile.shared.frameTable`) representation changed in such a way that all its columns can now be typed arrays when using [JsonSlabs](https://github.com/mstange/json-slabs/) profiles.

What's different from the other tables is that the frame table uses flag bits rather than `-1` sentinels to express "null" values; the bits are stored in a separate `flags` column. There are `HasAddress`, `HasCategory` etc. flags for this purpose. This avoids having to reserve space for `-1` sentinels.

Furthermore:

- The `inlineDepth` column was removed. We were never actually looking at the depth of inlining, all we needed to know "was this frame an inlined function call", and that's now the `IsInlined` flag.
- The `address` column is now a `Uint32Array` (when using typed arrays) rather than an `Int32Array`, so it now has space for relative addresses in 4GiB binaries (up from 2GiB). The `-1` sentinel is gone and replaced with the `HasAddress` flag.
- The `address` and `lib` columns share the single `HasAddress` flag. An address is only ever meaningful relative to a library, and every frame from a native library needs an address.
- `category` and `subcategory` use `Uint8Array` to save space. For profiles with more than 256 subcategories per category, `subcategory` can also be a `Uint16Array`.
- The `innerWindowID` column is no longer nullable. It has no flag of its own because it already had a natural "no value" representation: `0`. Any `null` becomes `0`.

Here are the flags:

```ts
export const enum FrameFlag {
  // Set when this frame is one of the "inline" expansions of a native address.
  IsInlined = 1 << 0,
  // Set when `address` and `lib` are meaningful. These two columns are gated by
  // a single flag because an address is only ever meaningful together with the
  // library it is relative to.
  HasAddress = 1 << 1,
  // Set when `category` and `subcategory` are meaningful. Otherwise the
  // stack nodes using this frame inherit their category/subcategory from their
  // parent stack node (or from the default category, if there is no parent).
  HasCategory = 1 << 2,
  // Set when `nativeSymbol` is meaningful.
  HasNativeSymbol = 1 << 3,
  // Set when `line` is meaningful.
  HasLine = 1 << 4,
  // Set when `column` is meaningful.
  HasColumn = 1 << 5,
  // Set when `originalLocation` is meaningful.
  HasOriginalLocation = 1 << 6,
}
```

All columns can now be stored as typed arrays:

- `flags` (`Uint8Array`)
- `category` (`Uint8Array`)
- `subcategory` (`Uint8Array` or `Uint16Array`)
- `func` (`Int32Array`)
- `lib` (`Int32Array`)
- `address` (`Uint32Array`)
- `nativeSymbol` (`Int32Array`)
- `innerWindowID` (`Float64Array`)
- `line` (`Int32Array`)
- `column` (`Int32Array`)
- `originalLocation` (`Int32Array`)

As before, when using JSON rather than JSLB, these columns are JSON arrays of numbers. There shouldn't be any nulls; producers typically use 0 for empty values (and don't set the relevant `HasXYZ` flag).

### Version 70

The `lib` column moved off the `resourceTable` and onto the `frameTable`. Previously a frame's library was reached indirectly, via `frame -> func -> resource -> lib`; now the frame points at its library directly, and `resourceTable` has no `lib` column at all. Frames with no library have their lib set to the `-1` sentinel.

This decouples resources from libraries.

The `lib` column can optionally be stored as an `Int32Array`, for profiles loaded from [JsonSlabs](https://github.com/mstange/json-slabs/) files (.jslb, .jslb.gz). Regular JS / JSON arrays are still accepted - but note that `-1` (not `null`) must be used regardless of format.

### Version 69

A new marker schema display location, `timeline-network`, was added. A marker schema can list `timeline-network` in its `display` array to have markers of that type surfaced in the Network track.

### Version 68

The `startTime` and `endTime` columns of the raw marker table (`thread.markers`) can now optionally be stored as `Float64Array`, for profiles loaded from [JsonSlabs](https://github.com/mstange/json-slabs/) files (.jslb, .jslb.gz). Regular JS / JSON arrays are still accepted.

When using regular arrays, these columns can contain `null` values - but only if the marker **phase** also marks that value as meaningless. Specifically, for `INSTANT` and `INTERVAL_START` markers, the `endTime` value isn't read (and can be `null`), and for `INTERVAL_END` markers, the `startTime` value isn't read (and can be `null`). But it can also be any other non-`null` value; it's ignored either way. When using typed arrays, there is no equivalent `null` sentinel value, but since the value is ignored anyway, you can pick any value. For example zero, or to the value of the previous marker (maybe for better compressibility).

### Version 67

The following raw columns can now optionally be stored as typed arrays, for profiles loaded from [JsonSlabs](https://github.com/mstange/json-slabs/) files (.jslb, .jslb.gz). Regular JS / JSON arrays are still accepted.

- `thread.samples.time` and `thread.samples.timeDeltas` (`Float64Array`)
- `counter.samples.time` and `counter.samples.timeDeltas` (`Float64Array`)
- `thread.jsAllocations.time` (`Float64Array`)
- `thread.nativeAllocations.time` (`Float64Array`)
- `profile.shared.frameTable.func` (`Int32Array`)
- `profile.shared.frameTable.address` (`Int32Array`, with `-1` as the sentinel for missing addresses)
- `profile.shared.frameTable.inlineDepth` (`Uint8Array`)

### Version 66

The `prefix` column of `profile.shared.stackTable` was replaced with a `prefixOffset` column, to improve compressibility.
For profiles loaded from [JsonSlabs](https://github.com/mstange/json-slabs/) files (.jslb, .jslb.gz),
`profile.shared.stackTable.prefixOffset` can now optionally be stored as an `Int32Array`. Regular JS / JSON arrays are still accepted.

The `prefixOffset` values have the following meanings:

- `prefixOffset[i] === 0` means: stack `i` is a root.
- Otherwise, `prefixOffset[i] === k` (k > 0) means: `i`'s parent has index `i - k`.

Parents always come before their children in the stack table (the stack table is stored in topological order), so these offsets are always positive and always point backwards.

### Version 65

The stack table's `frame` column (stored at `profile.shared.stackTable.frame`) can now optionally be stored as an `Int32Array`, for profiles loaded from [JsonSlabs](https://github.com/mstange/json-slabs/) files (.jslb, .jslb.gz). Regular JS / JSON arrays are still accepted.

### Version 64

A new `SourceLocationTable` has been added to `profile.shared.sourceLocationTable`. It holds the original (pre-compilation) source positions produced by source map symbolication, paired with the generated `line`/`column` already on `FrameTable`.

- `source: IndexIntoSourceTable[]`: source file index. Set independently for func entries (the function's definition file) and frame entries (the execution point's file).
- `line: number[]`: 1-based line number
- `column: number[]`: 1-based column number

Two new columns were added that index into this table:

- `FrameTable.originalLocation: Array<IndexIntoSourceLocationTable | null>`: the original execution point for the frame
- `FuncTable.originalLocation: Array<IndexIntoSourceLocationTable | null>`: the original definition site for the function

A new `content: Array<string | null>` column was added to `SourceTable`.

### Version 63

A new `tooltipRows` field was added to `CounterDisplayConfig`.
This metadata describes the rows of the counter's hover tooltip (data source, value format, label).
For existing profiles, the rows are derived from the counter's `category` and `name`.

### Version 62

A new `display` field of type `CounterDisplayConfig` was added to `RawCounter`.
This metadata makes counters self-describing in terms of how they are rendered in the UI.
For existing profiles, the display config is derived from the counter's `category` and `name`.

### Version 61

The `SourceTable` in `profile.shared.sources` was updated:

- The `uuid` field was renamed to `id`.
- Two new fields `startLine` and `startColumn` were added (1-based). These describe the start position of the script within its resource, useful for inline scripts. If the source covers the entire file, use `(1, 1)`.
- A new `sourceMapURL` field was added. Use `null` for entries with no source map URL.

### Version 60

The following tables have moved into `profile.shared`: `stackTable`, `frameTable`, `funcTable`, `resourceTable`, `nativeSymbols`. They are no longer per-thread.
Marker and sample data (including allocation samples) remains within the thread.

### Version 59

A new optional `usedInnerWindowIDs` field was added to the `Thread` type. This field contains an array of inner window IDs. It is used for the tab selector dropdown in the profiler UI, together with the information from `profile.pages`. When a tab is selected in this dropdown, threads that don't have an inner window ID for the selected tab in their `usedInnerWindowIDs` field are hidden. The array is treated as a set - the order of items in it has no meaning.

Profiles which don't use `profile.pages` also don't need to use the `thread.usedInnerWindowIDs` field.

### Version 58

A new `SourceTable` has been added to `profile.shared.sources` to centralize all source file information. The `FuncTable.fileName` field has been replaced with `FuncTable.source`, which references indices in the shared sources table. This change allows storing a UUID per JS source, which will be used for fetching sources.

### Version 57

The `searchable` property in marker schemas, originally added in version 44, is now removed again. Now all marker fields are searchable.

### Version 56

The `stringArray` is now shared across threads. The shared array is stored at `profile.shared.stringArray`.

### Version 55

Changes to the `MarkerSchema` type which is used for the elements of the array at `profile.meta.markerSchema`:

- A new `description` field was added. This field is optional.
- The `data` property was renamed to `fields`.
- Every field must have a `key` and a `format` property now. There are no static fields any more.

Concretely, this means that if you have a `{ "label": "Description", value: "..." }` entry in your marker schema's `data` array, this entry needs to be removed and the description needs to be put into the `description` field instead, and the `data` property needs to be renamed to `fields`. If you have any other static fields, i.e. fields with `label` and `value` properties rather than `key` and `format` properties, then they need to be removed without replacement.

### Version 54

The `implementation` column was removed from the frameTable. Modern profiles from Firefox use subcategories to represent the information about the JIT type of a JS frame.
The optional `meta.doesNotUseFrameImplementation` field is no longer needed and was removed.

Furthermore, marker schema fields now support a `hidden` attribute. When present and set to true, such fields will be omitted from the tooltip and the sidebar.

And finally, `profile.meta.sampleUnits.time` now supports both `'ms'` (milliseconds) and `'bytes'`. When set to `'bytes'`, the time value of a sample will be interpreted as a bytes offset. This is useful for size profiles, where a sample's "time" describes the offset at which the piece is located within the entire file.

### Version 53

The columns `category` and `subcategory` were removed from the `stackTable`, to reduce the file size of profiles. The information in these columns was fully redundant with the category information in the `frameTable`. A stack's category and subcategory are determined as follows: If the stack's frame has a non-null category, then that's the stack's category, and the frame's subcategory (or 0 if null) becomes the stack's subcategory. Otherwise, if the stack is not a root node, it inherits the category and subcategory of its prefix stack. Otherwise, it defaults to the defaultCategory, which is defined as the first category in `thread.meta.categories` whose color is `grey` - at least one such category is required to be present. And the subcategory defaults to zero - all categories are required to have a "default" subcategory as their first subcategory.

The `frameTable`'s `category` column now becomes essential. It was already required in the previous profile version, but the UI would mostly work even if it wasn't present. There are some existing profiles in rotation which are missing this column in the `frameTable`. The 52->53 upgrader fixes such profiles up by inferring it from the information in the `stackTable`.

### Version 52

No format changes, but a front-end behavior change: The schema for a marker is now looked up purely based on its `data.type`. In the past there were some special cases when `data` was `null`, or when `data.type` was `tracing` or `Text`. These special cases have been removed. The new behavior is simpler and more predictable, and was probably what you expected anyway.

This change came with a new version because we needed to upgrade old profiles from Firefox which were relying on the more complex behavior.

### Version 51

Two new marker schema field format types have been added: `flow-id` and `terminating-flow-id`, with string index values (like `unique-string`).
An optional `isStackBased` boolean field has been added to the marker schema.

### Version 50

The format can now optionally store sample and counter sample times as time deltas instead of absolute timestamps to reduce the JSON size.

### Version 49

A new `sanitized-string` marker schema format type has been added, allowing markers to carry arbitrary strings containing PII that will be sanitized along with URLs and FilePaths.

### Version 48

Removed the 'sampleGroups' object from the Counter structure.

### Version 47

The `pid` field of the `Thread` type is changed from `string | number` to `string`. The same happened to the `data.otherPid` field of IPC markers, and to the pid fields in the `profiler.counters` and `profile.profilerOverhead` lists.

### Version 46

An `isMainThread` field was added to the Thread type.

This replaces the following function:

```js
export function isMainThread(thread: Thread): boolean {
  return (
    thread.name === 'GeckoMain' ||
    // If the pid is a string, then it's not one that came from the system.
    // These threads should all be treated as main threads.
    typeof thread.pid === 'string' ||
    // On Linux the tid of the main thread is the pid. This is useful for
    // profiles imported from the Linux 'perf' tool.
    String(thread.pid) === thread.tid
  );
}
```

### Version 45

The `optimizations` field is removed from the `frameTable`.

### Version 44

The `searchable` property is implemented in the marker schema. Previously all the `name` and `category` marker schema properties were automatically searchable and we had manual handling for `FileIO`, `Log`, `DOMEvent`, `TraceEvent` marker types.

### Version 43

The `number` property in counters is now optional.

### Version 42

The `nativeSymbols` table now has a new column: `functionSize`. Its values can be null.

### Version 41

The `libs` list has moved from `Thread` to `Profile` - it is now shared between all threads in the profile. And it only contains libs which are used by at least one resource.

The Lib fields have changed, too:

- The `start`/`end`/`offset` fields are gone: They are not needed after profile processing, when all frame addresses have been made library-relative; and these values usually differ in the different processes, so the fields could not have a meaningful value in the shared list.
- There is a `codeId` field which defaults to `null`. This will be used in the future to store another ID which lets the symbol server look up correct binary. On Windows this is the dll / exe CodeId, and on Linux and Android this is the full ELF build ID.

We've also cleaned up the ResourceTable format:

- All resources now have names.
- Resources without a `host` or `lib` field have these fields set to `null` consistently.

### Older Versions

Older versions are not documented in this changelog but can be found in [processed-profile-versioning.ts](../src/profile-logic/processed-profile-versioning.ts).

## Gecko profile format

### Version 38

Three new marker schema field format types have been added: `causal-flow-id`, `causal-flow-terminating-id` and `causal-flow-nonterminating-id`, with string index values (like `flow-id`). They are flow ids that also express explicit cause/effect links between markers on any thread: the trigger, the effect that ends the flow, and an effect that leaves it open. No upgrade is needed.

### Version 37

FileIO marker schemas now have a `tableLabel`.

### Version 36

The `Text` marker's `name` field and the `Log` marker's `message` field are now unique strings, so their payloads hold a string table index instead of the text itself. Both marker schemas declare this with the `unique-string` field format.

No profile format upgrade is needed, as the frontend reads the field format from the marker schema. But older frontends read these two fields directly instead of looking at their schema, so they throw an error while sanitizing the profile for upload and while extracting the MOZ_LOG output. This version bump makes sure that these older frontend versions get updated.

### Version 35

A new `hexadecimal` marker schema field format type has been added, which displays an integer value in hexadecimal with a `0x` prefix.

### Version 34

The `SourceTable` schema was updated:

- The `uuid` field was renamed to `id`.
- Two new fields `startLine` and `startColumn` were added (1-based). If the source covers the entire file, use `(1, 1)`.
- A new `sourceMapURL` field was added. It can be omitted if it is the last element in the row and there is no source map URL.

### Version 33

The `sources` field in the Gecko profile format is now non-optional. An upgrader was added that creates an empty `SourceTable` for profiles that don't have one.

### Version 32

`frameTable` `location` string field was changed to include an optional `sourceIndex` at the end of the string inside brackets for JS sources. For example, new JS frames look like this: `functionName (http://script.url/:1234:1234)[1234]` with the last number being its `sourceIndex`. This index references entries in the shared `SourceTable` in `profile.sources` (added in the same version) which centralizes all source file information.

### Version 31

Two new marker schema field format types have been added: `flow-id` and `terminating-flow-id`, with string index values (like `unique-string`).
An optional `isStackBased` boolean field has been added to the marker schema.

### Version 30

A new `sanitized-string` marker schema format type has been added, allowing markers to carry arbitrary strings containing PII that will be sanitized along with URLs and FilePaths.

### Version 29

Removed the 'sample_groups' object from the GeckoCounter structure.

### Version 28

A new `unique-string` marker schema format type has been added, allowing markers to carry unique-strings in their payloads.

### Version 27

The `optimizations` field is removed from the `frameTable` schema.

### Version 26

The `searchable` property is implemented in the marker schema. Previously all the `name` and `category` marker schema properties were automatically searchable and we had manual handling for `FileIO`, `Log`, `DOMEvent`, `TraceEvent` marker types.

### Older Versions

Older versions are not documented in this changelog but can be found in [gecko-profile-versioning.ts](../src/profile-logic/gecko-profile-versioning.ts).
