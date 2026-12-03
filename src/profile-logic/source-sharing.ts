/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  getDownloadRecipeForSourceFile,
  parseFileNameFromSymbolication,
} from 'firefox-profiler/utils/special-paths';
import type { ParsedFileNameFromSymbolication } from 'firefox-profiler/utils/special-paths';
import {
  assertExhaustiveCheck,
  ensureExists,
} from 'firefox-profiler/utils/types';
import { checkBit, makeBitSet, setBit } from 'firefox-profiler/utils/bitset';
import { removeURLs } from 'firefox-profiler/utils/string';
import { getOriginalPositionForFrame } from 'firefox-profiler/profile-logic/profile-data';

import { FrameFlag, FuncFlag } from 'firefox-profiler/types';
import type {
  AddressProof,
  CheckedSharingOptions,
  IndexIntoCategoryList,
  IndexIntoFuncTable,
  IndexIntoSourceLocationTable,
  IndexIntoSourceTable,
  IndexIntoStackTable,
  OfferedSourceSharingPreset,
  Profile,
  RawThread,
  SourceCodeAvailability,
  SourceCodeExclusion,
  SourceCodeFetchSource,
  SourceCodeSharingCandidate,
  SourceCodeSharingFile,
  SourceCodeSharingStats,
  SourceCodeSharingSummary,
  SourceCodeStatus,
  SourceFileTreeNode,
  StackTable,
  ThreadIndex,
} from 'firefox-profiler/types';

/**
 * The source contents we have on hand, from the profile or fetched during this
 * session, by source index. The profile's own contents win over the cache.
 */
export function computeSourceContentsForSharing(
  profile: Profile,
  sourceCodeCache: Map<IndexIntoSourceTable, SourceCodeStatus>
): Map<IndexIntoSourceTable, string> {
  const contents = new Map<IndexIntoSourceTable, string>();
  const { sources } = profile.shared;

  for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
    const code = sources.content[sourceIndex];
    if (code !== null) {
      contents.set(sourceIndex, code);
    }
  }

  for (const [sourceIndex, status] of sourceCodeCache) {
    if (status.type !== 'AVAILABLE' || contents.has(sourceIndex)) {
      continue;
    }
    contents.set(sourceIndex, status.code);
  }

  return contents;
}

// The URL schemes for files that ship inside the browser. They get a common
// root in the tree, named after the product, rather than one root per scheme.
const INTERNAL_URL_SCHEMES = new Set(['chrome', 'resource', 'moz-src']);

const EXTENSION_URL_REGEX = /^moz-extension:\/\//i;
const WEB_CODE_URL_REGEX = /^(?:https?|file|moz-extension):\/\//i;

function _splitPath(path: string): string[] {
  return path.split('/').filter((s) => s !== '');
}

// URLs keep "<scheme>://<host>" in one segment, so that the "//" doesn't turn
// into empty rows.
const URL_ORIGIN_REGEX = /^([a-z][a-z0-9+.-]*):\/\/([^/]*)(\/.*)?$/i;

/**
 * The tree segments for a file, and whether they put it under a web site.
 * `bundleUrl` is set for files that a source map produced, and is the URL of
 * the generated file they were mapped from.
 */
function _pathSegmentsForFilename(
  parsedFile: ParsedFileNameFromSymbolication,
  productName: string,
  bundleUrl: string | null
): { pathSegments: string[]; isFromWebSite: boolean } {
  // Every hg file and most git files have a public download URL, so they
  // aren't candidates. Only git files from unknown hosts get here.
  if (parsedFile.type === 'git') {
    return {
      pathSegments: [parsedFile.repo, ..._splitPath(parsedFile.path)],
      isFromWebSite: false,
    };
  }

  const { path } = parsedFile;
  // Files inside the browser's omni.ja archive, which is the packaged form of
  // the chrome:// and resource:// files. The install path in front of it is
  // noise.
  const omniJarMatch = /^jar:.*\bomni\.ja!(\/.*)$/i.exec(path);
  if (omniJarMatch !== null) {
    return {
      pathSegments: [productName, 'omni.ja', ..._splitPath(omniJarMatch[1])],
      isFromWebSite: false,
    };
  }

  let segments;
  let isWebUrl = false;
  const originMatch = URL_ORIGIN_REGEX.exec(path);
  if (originMatch !== null) {
    const [, scheme, host, rest] = originMatch;
    if (INTERNAL_URL_SCHEMES.has(scheme.toLowerCase())) {
      return {
        pathSegments: [
          productName,
          `${scheme}://${host}`,
          ..._splitPath(rest ?? ''),
        ],
        isFromWebSite: false,
      };
    }
    segments = [`${scheme}://${host}`, ..._splitPath(rest ?? '')];
    isWebUrl = /^https?$/i.test(scheme) && host !== '';
  } else {
    segments = path.split(/[/\\]/).filter((s) => s !== '');
    if (segments.length === 0) {
      segments = [path];
    }
  }

  // Source maps name their files in all sorts of ways: relative to the
  // bundle, with a webpack:// scheme, or as paths on the build machine. None
  // of those say which site the code ran on, so they go under the site that
  // served the bundle, as they are.
  const bundleOrigin = _siteOrigin(bundleUrl);
  if (bundleOrigin === null || isWebUrl) {
    return { pathSegments: segments, isFromWebSite: isWebUrl };
  }
  return { pathSegments: [bundleOrigin, ...segments], isFromWebSite: true };
}

// "<scheme>://<host>" for URLs with a host, which is what tells sites apart.
function _siteOrigin(url: string | null): string | null {
  if (url === null) {
    return null;
  }
  const match = URL_ORIGIN_REGEX.exec(url);
  return match !== null && match[2] !== '' ? `${match[1]}://${match[2]}` : null;
}

/**
 * For each file that a source map produced, the generated file it was mapped
 * from. Original files are only reachable through funcs and frames, so this
 * is a pass over both tables.
 */
function _computeOriginalToGeneratedSource(
  profile: Profile
): Map<IndexIntoSourceTable, IndexIntoSourceTable> {
  const { funcTable, frameTable, sourceLocationTable } = profile.shared;
  const originalToGenerated = new Map<
    IndexIntoSourceTable,
    IndexIntoSourceTable
  >();
  const record = (
    locationIndex: IndexIntoSourceLocationTable,
    funcIndex: IndexIntoFuncTable
  ) => {
    if ((funcTable.flags[funcIndex] & FuncFlag.HasSource) === 0) {
      return;
    }
    const original = sourceLocationTable.source[locationIndex];
    if (!originalToGenerated.has(original)) {
      originalToGenerated.set(original, funcTable.source[funcIndex]);
    }
  };
  for (let funcIndex = 0; funcIndex < funcTable.length; funcIndex++) {
    if ((funcTable.flags[funcIndex] & FuncFlag.HasOriginalLocation) !== 0) {
      record(funcTable.originalLocation[funcIndex], funcIndex);
    }
  }
  for (let frameIndex = 0; frameIndex < frameTable.length; frameIndex++) {
    if ((frameTable.flags[frameIndex] & FrameFlag.HasOriginalLocation) !== 0) {
      record(
        frameTable.originalLocation[frameIndex],
        frameTable.func[frameIndex]
      );
    }
  }
  return originalToGenerated;
}

// The sources of the funcs anywhere on the threads' sample and allocation
// stacks, not only in the leaf frames. Source-mapped funcs count for both their
// original file and their bundle.
function _computeSourcesOnStacks(
  profile: Profile,
  threads: RawThread[]
): Set<IndexIntoSourceTable> {
  const { stackTable, frameTable, funcTable, sourceLocationTable } =
    profile.shared;
  // Mark the stacks in use, then propagate the marks to their prefixes.
  const isOnAStack = makeBitSet(stackTable.length);
  const markStacks = (stacks: Array<IndexIntoStackTable | null>) => {
    for (const stackIndex of stacks) {
      if (stackIndex !== null) {
        setBit(isOnAStack, stackIndex);
      }
    }
  };
  for (const { samples, jsAllocations, nativeAllocations } of threads) {
    markStacks(samples.stack);
    if (jsAllocations) {
      markStacks(jsAllocations.stack);
    }
    if (nativeAllocations) {
      markStacks(nativeAllocations.stack);
    }
  }

  const isOnAStackFunc = makeBitSet(funcTable.length);
  // A stack's prefix always has a lower index than the stack itself, so one
  // reverse pass reaches every ancestor.
  for (let stackIndex = stackTable.length - 1; stackIndex >= 0; stackIndex--) {
    if (!checkBit(isOnAStack, stackIndex)) {
      continue;
    }
    const prefixOffset = stackTable.prefixOffset[stackIndex];
    if (prefixOffset !== 0) {
      setBit(isOnAStack, stackIndex - prefixOffset);
    }
    setBit(isOnAStackFunc, frameTable.func[stackTable.frame[stackIndex]]);
  }

  const sources = new Set<IndexIntoSourceTable>();
  for (let funcIndex = 0; funcIndex < funcTable.length; funcIndex++) {
    if (!checkBit(isOnAStackFunc, funcIndex)) {
      continue;
    }
    const flags = funcTable.flags[funcIndex];
    if ((flags & FuncFlag.HasSource) !== 0) {
      sources.add(funcTable.source[funcIndex]);
    }
    if ((flags & FuncFlag.HasOriginalLocation) !== 0) {
      sources.add(
        sourceLocationTable.source[funcTable.originalLocation[funcIndex]]
      );
    }
  }
  return sources;
}

/**
 * The sources whose contents could be fetched from here, and where they would
 * be fetched from first. Native files go through the symbolication API, which
 * needs an address proof and either the browser connection or a local symbol
 * server, and which tries the browser first. JS files come straight from the
 * browser, by their source id, but only in the tab that captured the profile.
 */
export function computeFetchableSources(
  profile: Profile,
  addressProofs: Map<IndexIntoSourceTable, AddressProof>,
  hasBrowserConnection: boolean,
  canQuerySymbolServer: boolean,
  canGetJSSourcesFromBrowser: boolean
): Map<IndexIntoSourceTable, SourceCodeFetchSource> {
  const fetchable = new Map<IndexIntoSourceTable, SourceCodeFetchSource>();
  const { sources } = profile.shared;
  for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
    const hasAddressProof = addressProofs.has(sourceIndex);
    if (
      (hasAddressProof && hasBrowserConnection) ||
      (canGetJSSourcesFromBrowser && sources.id[sourceIndex] !== null)
    ) {
      fetchable.set(sourceIndex, 'BROWSER');
    } else if (hasAddressProof && canQuerySymbolServer) {
      fetchable.set(sourceIndex, 'SYMBOL_SERVER');
    }
  }
  return fetchable;
}

/**
 * The source files anywhere on the given threads' stacks, not only in the leaf
 * frames.
 */
export function computeSourcesForThreads(
  profile: Profile,
  threadIndexes: ReadonlySet<ThreadIndex>
): Set<IndexIntoSourceTable> {
  if (threadIndexes.size === 0) {
    return new Set();
  }
  const threads = Array.from(threadIndexes, (threadIndex) =>
    ensureExists(
      profile.threads[threadIndex],
      'The selected thread index is out of range.'
    )
  );
  return _computeSourcesOnStacks(profile, threads);
}

/**
 * Every source file that is on a sample or allocation stack. This depends on
 * the profile only, so it's computed once.
 */
export function computeSourceCodeSharingCandidates(
  profile: Profile
): SourceCodeSharingCandidate[] {
  const { sources, stringArray } = profile.shared;
  const productName = profile.meta.product || 'Firefox';
  const sourcesOnStacks = _computeSourcesOnStacks(profile, profile.threads);
  const originalToGenerated = _computeOriginalToGeneratedSource(profile);

  const sourceIndexes = Array.from(sourcesOnStacks).sort((a, b) => a - b);
  const candidates = [];
  for (const sourceIndex of sourceIndexes) {
    const filename = stringArray[sources.filename[sourceIndex]];
    const parsedFile = parseFileNameFromSymbolication(filename);
    // Files in public repositories or archives are at a fixed version, so the
    // profiler loads them for anyone who opens the profile. Including them
    // would only make the profile bigger.
    if (
      getDownloadRecipeForSourceFile(parsedFile).type !== 'NO_KNOWN_CORS_URL'
    ) {
      continue;
    }
    const generated = originalToGenerated.get(sourceIndex);
    const bundleFilename =
      generated !== undefined ? stringArray[sources.filename[generated]] : null;
    const bundleUrl =
      bundleFilename !== null
        ? parseFileNameFromSymbolication(bundleFilename).path
        : null;
    const names =
      bundleFilename !== null ? [filename, bundleFilename] : [filename];
    candidates.push({
      sourceIndex,
      path: parsedFile.path,
      ..._pathSegmentsForFilename(parsedFile, productName, bundleUrl),
      isFromSourceMap: generated !== undefined,
      hasRemovableUrl: names.some((name) => removeURLs(name) !== name),
      isFromExtension: names.some((name) => EXTENSION_URL_REGEX.test(name)),
      isWebCode: names.some((name) => WEB_CODE_URL_REGEX.test(name)),
    });
  }
  return candidates;
}

/**
 * The candidates that make it into the shared profile. Sanitizing drops the
 * files that only the removed threads, tabs or time ranges used, which
 * `oldSourceToNewSourcePlusOne` tells, or null when it dropped none.
 */
export function filterSourceCodeSharingCandidates(
  candidates: SourceCodeSharingCandidate[],
  oldSourceToNewSourcePlusOne: Int32Array | null
): SourceCodeSharingCandidate[] {
  if (oldSourceToNewSourcePlusOne === null) {
    return candidates;
  }
  return candidates.filter(
    (candidate) => oldSourceToNewSourcePlusOne[candidate.sourceIndex] !== 0
  );
}

// Why the sharing options leave out a file, whose contents would give away
// what they remove: the URL of the page it ran on, or which extension it
// belongs to.
function _exclusionForCandidate(
  candidate: SourceCodeSharingCandidate,
  { includeUrls, includeExtension }: CheckedSharingOptions
): SourceCodeExclusion | null {
  if (!includeUrls && candidate.hasRemovableUrl) {
    return 'URLS';
  }
  if (!includeExtension && candidate.isFromExtension) {
    return 'EXTENSION';
  }
  return null;
}

/**
 * The weight of each root of the file tree, keyed by its root path segment,
 * which orders the roots. A sample counts for the innermost func that has a
 * source file, and idle samples don't count, so that the roots where the
 * profile spends its time come first.
 */
export function computeSourceTreeRootWeights(
  profile: Profile,
  stackTable: StackTable,
  candidates: SourceCodeSharingCandidate[],
  idleCategory: IndexIntoCategoryList | null
): Map<string, number> {
  const sourceToRootPathSegment = new Map<IndexIntoSourceTable, string>();
  for (const { sourceIndex, pathSegments } of candidates) {
    sourceToRootPathSegment.set(sourceIndex, pathSegments[0]);
  }

  const { frameTable, funcTable, sourceLocationTable } = profile.shared;
  const funcToSource = new Int32Array(funcTable.length);
  for (let funcIndex = 0; funcIndex < funcTable.length; funcIndex++) {
    // -1 when the func has no source.
    funcToSource[funcIndex] =
      getOriginalPositionForFrame(
        null,
        funcIndex,
        frameTable,
        funcTable,
        sourceLocationTable
      ).source ?? -1;
  }

  const rootPathSegmentWeights = new Map<string, number>();
  for (const { samples } of profile.threads) {
    const { stack, weight } = samples;
    for (let sampleIndex = 0; sampleIndex < samples.length; sampleIndex++) {
      const stackIndex = stack[sampleIndex];
      if (
        stackIndex === null ||
        stackTable.category[stackIndex] === idleCategory
      ) {
        continue;
      }
      // Walk up to the innermost func that has a source. That's usually the
      // leaf, so this is cheaper than resolving every stack up front.
      let selfStack = stackIndex;
      let source = funcToSource[frameTable.func[stackTable.frame[selfStack]]];
      while (source === -1 && stackTable.prefix[selfStack] !== -1) {
        selfStack = stackTable.prefix[selfStack];
        source = funcToSource[frameTable.func[stackTable.frame[selfStack]]];
      }
      const rootPathSegment = sourceToRootPathSegment.get(source);
      if (rootPathSegment === undefined) {
        continue;
      }
      // Weights are negative in comparison profiles.
      const sampleWeight = weight !== null ? Math.abs(weight[sampleIndex]) : 1;
      rootPathSegmentWeights.set(
        rootPathSegment,
        (rootPathSegmentWeights.get(rootPathSegment) ?? 0) + sampleWeight
      );
    }
  }
  return rootPathSegmentWeights;
}

/**
 * The files worth offering in the publish panel, in candidate order.
 */
export function computeSourceCodeSharingFiles(
  candidates: SourceCodeSharingCandidate[],
  sharingOptions: CheckedSharingOptions,
  contents: Map<IndexIntoSourceTable, string>,
  fetchableSources: Map<IndexIntoSourceTable, SourceCodeFetchSource>,
  failedSources: ReadonlySet<IndexIntoSourceTable>
): SourceCodeSharingFile[] {
  return candidates.map((candidate) => {
    const { sourceIndex } = candidate;
    const fileContents = contents.get(sourceIndex);
    let availability: SourceCodeAvailability = 'UNAVAILABLE';
    let fetchSource: SourceCodeFetchSource | null = null;
    if (fileContents !== undefined) {
      availability = 'DOWNLOADED';
    } else if (failedSources.has(sourceIndex)) {
      availability = 'FAILED';
    } else {
      fetchSource = fetchableSources.get(sourceIndex) ?? null;
      if (fetchSource !== null) {
        availability = 'FETCHABLE';
      }
    }
    return {
      sourceIndex,
      path: candidate.path,
      pathSegments: candidate.pathSegments,
      isFromWebSite: candidate.isFromWebSite,
      isFromSourceMap: candidate.isFromSourceMap,
      availability,
      fetchSource,
      excludedBy: _exclusionForCandidate(candidate, sharingOptions),
      uncompressedSize: fileContents !== undefined ? fileContents.length : null,
    };
  });
}

export function computeSourceCodeSharingStats(
  files: SourceCodeSharingFile[]
): SourceCodeSharingStats {
  let shareableFileCount = 0;
  let unavailableFileCount = 0;
  const excludedFileCounts = { URLS: 0, EXTENSION: 0 };
  for (const file of files) {
    if (file.availability === 'UNAVAILABLE') {
      unavailableFileCount++;
    }
    if (!_isShareable(file.availability)) {
      continue;
    }
    if (file.excludedBy === null) {
      shareableFileCount++;
    } else {
      excludedFileCounts[file.excludedBy]++;
    }
  }
  return { shareableFileCount, unavailableFileCount, excludedFileCounts };
}

function _isShareable(availability: SourceCodeAvailability): boolean {
  switch (availability) {
    case 'DOWNLOADED':
    case 'FETCHABLE':
      return true;
    case 'FAILED':
    case 'UNAVAILABLE':
      return false;
    default:
      throw assertExhaustiveCheck(availability);
  }
}

// Whether the user can pick the file: it's downloaded or will be fetched when
// sharing, and the sharing options don't leave it out.
function _isPickable(file: SourceCodeSharingFile): boolean {
  return _isShareable(file.availability) && file.excludedBy === null;
}

/**
 * The files the user can pick: the downloaded ones and the ones that will be
 * fetched when sharing, unless the sharing options leave them out.
 */
export function computeShareableSources(
  files: SourceCodeSharingFile[]
): Set<IndexIntoSourceTable> {
  const shareable = new Set<IndexIntoSourceTable>();
  for (const file of files) {
    if (_isPickable(file)) {
      shareable.add(file.sourceIndex);
    }
  }
  return shareable;
}

/**
 * The files the user could pick if the sharing options didn't leave them out.
 */
export function computeExcludedSources(
  files: SourceCodeSharingFile[]
): Set<IndexIntoSourceTable> {
  const excluded = new Set<IndexIntoSourceTable>();
  for (const file of files) {
    if (file.excludedBy !== null && _isShareable(file.availability)) {
      excluded.add(file.sourceIndex);
    }
  }
  return excluded;
}

// A directory or file while the tree is still being built.
type PartialTreeNode = {
  segment: string;
  children: Map<string, PartialTreeNode>;
  // Gecko keys sources by a hash of path and contents, so one path can stand
  // for several sources, like a script that changed between page loads.
  files: SourceCodeSharingFile[];
};

function _newPartialTreeNode(segment: string): PartialTreeNode {
  return { segment, children: new Map(), files: [] };
}

// Every shareable source index in the tree, in one buffer. Each row writes its
// own indexes and then its children's, so that the indexes at or below a row
// are a contiguous range, which the row gets as a view instead of a copy.
type TreeSourceIndexes = {
  buffer: Int32Array;
  length: number;
};

/**
 * Turn the flat file list into a tree. The roots for web sites come first,
 * since the browser's own code usually outweighs them, even though the site
 * is what was profiled. Within each group the roots are ordered by
 * `rootPathSegmentWeights`, heaviest first. Below them, rows are in
 * alphabetical order, directories first, so that they stay put while files
 * get fetched.
 */
export function buildSourceFileTree(
  files: SourceCodeSharingFile[],
  rootPathSegmentWeights: Map<string, number>
): SourceFileTreeNode[] {
  const root = _newPartialTreeNode('');
  const webSiteRoots = new Set<string>();
  for (const file of files) {
    if (file.isFromWebSite) {
      webSiteRoots.add(file.pathSegments[0]);
    }
    let node = root;
    for (const segment of file.pathSegments) {
      let child = node.children.get(segment);
      if (child === undefined) {
        child = _newPartialTreeNode(segment);
        node.children.set(segment, child);
      }
      node = child;
    }
    node.files.push(file);
  }

  let shareableCount = 0;
  for (const file of files) {
    if (_isPickable(file)) {
      shareableCount++;
    }
  }
  const sourceIndexes = {
    buffer: new Int32Array(shareableCount),
    length: 0,
  };

  const roots = Array.from(root.children.values(), (child) => ({
    isWebSite: webSiteRoots.has(child.segment),
    weight: rootPathSegmentWeights.get(child.segment) ?? 0,
    node: _finishTreeNode(child, '', sourceIndexes),
  }));
  roots.sort(
    (a, b) =>
      Number(b.isWebSite) - Number(a.isWebSite) ||
      b.weight - a.weight ||
      _compareTreeRows(a.node, b.node)
  );
  return roots.map(({ node }) => node);
}

const _rowNameCollator = new Intl.Collator('en', { numeric: true });

function _compareTreeRows(a: SourceFileTreeNode, b: SourceFileTreeNode) {
  const aIsDirectory = a.children.length > 0;
  const bIsDirectory = b.children.length > 0;
  if (aIsDirectory !== bIsDirectory) {
    return aIsDirectory ? -1 : 1;
  }
  return _rowNameCollator.compare(a.label, b.label);
}

// Lower is better. A row whose path has several sources shows the best
// availability among them.
function _availabilityRank(availability: SourceCodeAvailability): number {
  switch (availability) {
    case 'DOWNLOADED':
      return 0;
    case 'FETCHABLE':
      return 1;
    case 'FAILED':
      return 2;
    case 'UNAVAILABLE':
      return 3;
    default:
      throw assertExhaustiveCheck(availability);
  }
}

function _finishTreeNode(
  startNode: PartialTreeNode,
  parentPath: string,
  sourceIndexes: TreeSourceIndexes
): SourceFileTreeNode {
  // Collapse chains of only children into a single row.
  const segments = [startNode.segment];
  let node = startNode;
  while (node.files.length === 0 && node.children.size === 1) {
    node = node.children.values().next().value as PartialTreeNode;
    segments.push(node.segment);
  }

  const label = segments.join('/');
  const treePath = parentPath === '' ? label : `${parentPath}/${label}`;

  let files = node.files;
  let fileRowNode: PartialTreeNode | null = null;
  if (files.length > 0 && node.children.size > 0) {
    // A path that is both a file and a directory, like a page with inline
    // scripts and the scripts below it, gets a file row in its directory row,
    // so that the file can be picked on its own.
    fileRowNode = { segment: node.segment, children: new Map(), files };
    files = [];
  }
  // File rows show the file's real path, which the tree path can differ from:
  // it drops the leading "/" and adds the group root for internal URLs.
  const path = files.length > 0 ? files[0].path : treePath;

  const start = sourceIndexes.length;
  let availability: SourceCodeAvailability | null = null;
  let uncompressedSize = 0;
  let downloadedFileCount = 0;
  let fetchableFileCount = 0;
  // undefined until a fetchable file is seen, null once two disagree.
  let fetchSource: SourceCodeFetchSource | null | undefined;
  const mergeFetchSource = (source: SourceCodeFetchSource | null) => {
    fetchSource =
      fetchSource === undefined || fetchSource === source ? source : null;
  };
  let excludedBy: SourceCodeExclusion | null = null;
  const mergeExcludedBy = (exclusion: SourceCodeExclusion | null) => {
    if (exclusion !== null && excludedBy !== 'URLS') {
      excludedBy = exclusion;
    }
  };
  for (const file of files) {
    if (
      availability === null ||
      _availabilityRank(file.availability) < _availabilityRank(availability)
    ) {
      availability = file.availability;
    }
    if (!_isPickable(file)) {
      if (_isShareable(file.availability)) {
        mergeExcludedBy(file.excludedBy);
      }
      continue;
    }
    sourceIndexes.buffer[sourceIndexes.length++] = file.sourceIndex;
    switch (file.availability) {
      case 'DOWNLOADED':
        uncompressedSize += file.uncompressedSize ?? 0;
        downloadedFileCount++;
        break;
      case 'FETCHABLE':
        fetchableFileCount++;
        mergeFetchSource(file.fetchSource);
        break;
      case 'FAILED':
      case 'UNAVAILABLE':
        break;
      default:
        throw assertExhaustiveCheck(file.availability);
    }
  }

  const children = Array.from(node.children.values(), (child) =>
    _finishTreeNode(child, treePath, sourceIndexes)
  );
  if (fileRowNode !== null) {
    children.push({
      ..._finishTreeNode(fileRowNode, treePath, sourceIndexes),
      // A child can have the same name as the file row, but no other key ends
      // with "/".
      key: `${treePath}/`,
    });
  }
  children.sort(_compareTreeRows);
  for (const child of children) {
    uncompressedSize += child.uncompressedSize;
    downloadedFileCount += child.downloadedFileCount;
    fetchableFileCount += child.fetchableFileCount;
    if (child.fetchableFileCount > 0) {
      mergeFetchSource(child.fetchSource);
    }
    mergeExcludedBy(child.excludedBy);
  }

  return {
    key: treePath,
    label,
    path,
    availability,
    isFromSourceMap:
      files.length > 0 && files.every((file) => file.isFromSourceMap),
    sourceIndexes: sourceIndexes.buffer.subarray(start, sourceIndexes.length),
    uncompressedSize,
    downloadedFileCount,
    fetchableFileCount,
    fetchSource: fetchSource ?? null,
    excludedBy,
    children,
  };
}

/**
 * Return a copy of the profile carrying the contents of the selected files and
 * nothing else, including dropping unselected contents that were already
 * embedded. Returns the profile itself if nothing changes.
 *
 * `contents` and `selectedSourceIndexes` use the source indexes of the profile
 * before sanitizing. `oldSourceToNewSourcePlusOne` maps them to the ones of
 * `profile`, or is null when sanitizing didn't reindex the sources.
 */
export function setSharedSourceCode(
  profile: Profile,
  contents: Map<IndexIntoSourceTable, string>,
  selectedSourceIndexes: ReadonlySet<IndexIntoSourceTable>,
  oldSourceToNewSourcePlusOne: Int32Array | null
): Profile {
  const { sources } = profile.shared;
  const content: Array<string | null> = new Array(sources.length).fill(null);
  for (const oldSourceIndex of selectedSourceIndexes) {
    const sourceIndex =
      oldSourceToNewSourcePlusOne === null
        ? oldSourceIndex
        : oldSourceToNewSourcePlusOne[oldSourceIndex] - 1;
    if (sourceIndex !== -1) {
      content[sourceIndex] = contents.get(oldSourceIndex) ?? null;
    }
  }

  if (content.every((newContent, i) => newContent === sources.content[i])) {
    return profile;
  }

  return {
    ...profile,
    shared: {
      ...profile.shared,
      sources: { ...sources, content },
    },
  };
}

// The presets the publish panel offers, narrowest first.
export const OFFERED_SOURCE_SHARING_PRESETS: readonly OfferedSourceSharingPreset[] =
  ['current-file', 'web-code', 'selected-threads', 'all-files'];

// The narrowest preset that selects any file, or null if they're all empty.
export function findNarrowestNonEmptyPreset(
  filesForPresets: Record<
    OfferedSourceSharingPreset,
    ReadonlySet<IndexIntoSourceTable>
  >
): OfferedSourceSharingPreset | null {
  return (
    OFFERED_SOURCE_SHARING_PRESETS.find(
      (preset) => filesForPresets[preset].size > 0
    ) ?? null
  );
}

// The narrowest preset that picks any of `sourceIndexes`, or null if none does.
// "All files" never counts, since it isn't limited to the selected threads.
export function findNarrowestPresetWithAnyOf(
  filesForPresets: Record<
    OfferedSourceSharingPreset,
    ReadonlySet<IndexIntoSourceTable>
  >,
  sourceIndexes: ReadonlySet<IndexIntoSourceTable>
): OfferedSourceSharingPreset | null {
  return (
    OFFERED_SOURCE_SHARING_PRESETS.find(
      (preset) =>
        preset !== 'all-files' &&
        Array.from(sourceIndexes).some((sourceIndex) =>
          filesForPresets[preset].has(sourceIndex)
        )
    ) ?? null
  );
}

export function computeSourceCodeSharingSummary(
  contents: Map<IndexIntoSourceTable, string>,
  selectedSourceIndexes: ReadonlySet<IndexIntoSourceTable>
): SourceCodeSharingSummary {
  let uncompressedSize = 0;
  for (const sourceIndex of selectedSourceIndexes) {
    const fileContents = contents.get(sourceIndex);
    if (fileContents !== undefined) {
      uncompressedSize += fileContents.length;
    }
  }
  return { fileCount: selectedSourceIndexes.size, uncompressedSize };
}
