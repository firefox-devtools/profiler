/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
/**
 * This module wraps all the interaction with the CodeMirror API into a
 * SourceViewEditor class.
 *
 * This module is intended to be imported asynchronously, so that all the
 * CodeMirror code can be split into a separate bundle chunk.
 *
 * This file implements the following features:
 *  - Display source code with syntax highlighting.
 *  - Display a gutter with:
 *    - "Total" timings for each line
 *    - "Self" timings for each line
 *    - The line number for each line
 *  - Highlight source code lines which have a non-zero timing, by applying
 *    a cm-nonZeroLine class to them. This highlight line goes across the entire
 *    width of the editor, it covers both the gutter and the main area.
 */
import {
  EditorView,
  GutterMarker,
  gutter,
  lineNumbers,
} from '@codemirror/view';
import { EditorState, Compartment, Text } from '@codemirror/state';
import {
  LanguageDescription,
  type LanguageSupport,
  syntaxHighlighting,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { classHighlighter } from '@lezer/highlight';
import { cpp } from '@codemirror/lang-cpp';
import { rust } from '@codemirror/lang-rust';
import { javascript } from '@codemirror/lang-javascript';
import clamp from 'clamp';

import type { LineTimings } from 'firefox-profiler/types';
import type { FormattedLineLabels } from 'firefox-profiler/profile-logic/js-format/formatted-source';
import {
  timingsExtension,
  updateTimingsEffect,
  createHighlightedLineExtension,
  createCodeViewerExtension,
  type CodeFindBarPortal,
} from 'firefox-profiler/utils/codemirror-shared';

// This "compartment" allows us to swap the syntax highlighting language when
// the file path changes.
const languageConf = new Compartment();

// This "compartment" allows us to swap the highlighted line when it changes.
const highlightedLineConf = new Compartment();

// This "compartment" allows us to reconfigure the line number formatter when
// startLine or the line labels change.
const lineNumbersConf = new Compartment();

// Paths with a URL scheme, like https:// or file://, belong to web content.
const URL_SCHEME_REGEXP = /^[a-z][a-z0-9+.-]*:\/\//i;

// Detect the right language based on the file extension. For local paths,
// languages other than the ones bundled here come from
// @codemirror/language-data as a LanguageDescription, which is loaded on
// demand into its own chunk.
function _languageForPath(
  path: string | null
): LanguageSupport | LanguageDescription | null {
  if (path === null) {
    return null;
  }
  if (path.endsWith('.rs')) {
    return rust();
  }
  if (path.endsWith('.tsx')) {
    return javascript({ typescript: true, jsx: true });
  }
  if (path.endsWith('.ts') || path.endsWith('.mts') || path.endsWith('.cts')) {
    return javascript({ typescript: true });
  }
  if (path.endsWith('.jsx')) {
    return javascript({ jsx: true });
  }
  if (
    path.endsWith('.js') ||
    path.endsWith('.jsm') ||
    path.endsWith('.mjs') ||
    path.endsWith('.cjs')
  ) {
    return javascript();
  }
  if (
    path.endsWith('.c') ||
    path.endsWith('.cc') ||
    path.endsWith('.cpp') ||
    path.endsWith('.cxx') ||
    path.endsWith('.h') ||
    path.endsWith('.hh') ||
    path.endsWith('.hpp') ||
    path.endsWith('.hxx') ||
    path.endsWith('.m') ||
    path.endsWith('.mm')
  ) {
    return cpp();
  }

  // Web content keeps the JavaScript fallback below: inline scripts share the
  // page URL, which can end in .html, .md or .php, or in a query string.
  if (!URL_SCHEME_REGEXP.test(path)) {
    const fileName = path.slice(path.search(/[^/\\]*$/));
    const description = LanguageDescription.matchFilename(languages, fileName);
    if (description !== null) {
      return description;
    }
  }

  // Fallback to JavaScript highlighting. Inline scripts share the page URL, so
  // their path won't have a .js extension. This may be incorrect for
  // unknown/unsupported file types, but is the best guess for the common case.
  return javascript();
}

// Pretty-printed code is passed as an array of lines, most of which are
// slices of the original code. Building the document from the lines avoids
// building the formatted code as one big string. It's also much faster than
// applying the formatting as many small changes, because CodeMirror copies the
// whole line for each change, and minified code has very long lines.
function _toDoc(text: string | string[]): string | Text {
  return typeof text === 'string' ? text : Text.of(text);
}

// A language that still has to be loaded shows the source without
// highlighting until SourceViewEditor._loadLanguage applies it.
function _languageExt(
  language: LanguageSupport | LanguageDescription | null
): LanguageSupport | [] {
  if (language instanceof LanguageDescription) {
    return language.support ?? [];
  }
  return language ?? [];
}

class LineLabelMarker extends GutterMarker {
  label: string;

  constructor(label: string) {
    super();
    this.label = label;
  }

  override eq(other: LineLabelMarker) {
    return this.label === other.label;
  }

  override toDOM() {
    return document.createTextNode(this.label);
  }
}

// Creates a gutter which shows pretty-printed lines with the positions in the
// original code where they start. It has the class of the line number gutter,
// so that it looks the same.
function _formattedLineNumbers(lineLabels: FormattedLineLabels) {
  return gutter({
    class: 'cm-lineNumbers',
    lineMarker(view, line) {
      const label = lineLabels.getLabel(
        view.state.doc.lineAt(line.from).number
      );
      return new LineLabelMarker(label);
    },
  });
}

// Creates the line number gutter. Line numbers are offset by startLine - 1,
// unless the code is pretty-printed and has line labels.
function _lineNumbersExt(
  startLine: number,
  lineLabels: FormattedLineLabels | null
) {
  if (lineLabels !== null) {
    return _formattedLineNumbers(lineLabels);
  }
  if (startLine <= 1) {
    return lineNumbers();
  }
  return lineNumbers({
    formatNumber: (n) => String(n + startLine - 1),
  });
}

export class SourceViewEditor {
  _view: EditorView;
  _language: LanguageSupport | LanguageDescription | null;

  // Create a CodeMirror editor and add it as a child element of domParent.
  // The text can be a string or an array of lines.
  constructor(
    initialText: string | string[],
    path: string,
    timings: LineTimings,
    highlightedLine: number | null,
    startLine: number,
    lineLabels: FormattedLineLabels | null,
    domParent: Element,
    onFindBarChange: (findBar: CodeFindBarPortal | null) => void
  ) {
    this._language = _languageForPath(path);
    let state = EditorState.create({
      doc: _toDoc(initialText),
      extensions: [
        timingsExtension,
        lineNumbersConf.of(_lineNumbersExt(startLine, lineLabels)),
        languageConf.of(_languageExt(this._language)),
        highlightedLineConf.of(createHighlightedLineExtension(highlightedLine)),
        syntaxHighlighting(classHighlighter),
        createCodeViewerExtension(onFindBarChange),
      ],
    });
    state = state.update({
      effects: updateTimingsEffect.of(timings),
    }).state;
    this._view = new EditorView({
      state,
      parent: domParent,
    });
    this._loadLanguage();
  }

  updateLanguageForFilePath(path: string | null) {
    this._language = _languageForPath(path);
    this._view.dispatch({
      effects: languageConf.reconfigure(_languageExt(this._language)),
    });
    this._loadLanguage();
  }

  // Load the current language if it isn't loaded yet, and apply it unless the
  // file path changed to another language in the meantime.
  _loadLanguage() {
    const language = this._language;
    if (!(language instanceof LanguageDescription) || language.support) {
      return;
    }
    language.load().then(
      (support) => this._applyLoadedLanguage(language, support),
      (error) => {
        console.error(`Couldn't load the ${language.name} language`, error);
        // Fall back to JavaScript highlighting, as for unknown file types.
        this._applyLoadedLanguage(language, javascript());
      }
    );
  }

  _applyLoadedLanguage(
    language: LanguageDescription,
    support: LanguageSupport
  ) {
    if (this._language === language) {
      this._view.dispatch({
        effects: languageConf.reconfigure(support),
      });
    }
  }

  setContents(text: string | string[]) {
    // The CodeMirror way of replacing the entire contents is to insert new text
    // and overwrite the full range of existing text.
    this._view.dispatch(
      this._view.state.update({
        changes: {
          insert: _toDoc(text),
          from: 0,
          to: this._view.state.doc.length,
        },
      })
    );
  }

  setTimings(timings: LineTimings) {
    // Update the value of the timings field by dispatching an updateTimingsEffect.
    this._view.dispatch({
      effects: updateTimingsEffect.of(timings),
    });
  }

  setHighlightedLine(lineNumber: number | null) {
    // Update the highlighted line by reconfiguring the compartment.
    this._view.dispatch({
      effects: highlightedLineConf.reconfigure(
        createHighlightedLineExtension(lineNumber)
      ),
    });
  }

  setLineNumbers(startLine: number, lineLabels: FormattedLineLabels | null) {
    // Reconfigure the line numbers extension to display the new numbers.
    this._view.dispatch({
      effects: lineNumbersConf.reconfigure(
        _lineNumbersExt(startLine, lineLabels)
      ),
    });
  }

  scrollToLine(lineNumber: number) {
    // Clamp the line number to the document's line count.
    lineNumber = clamp(lineNumber, 1, this._view.state.doc.lines);

    // Convert the line number into a position.
    const pos = this._view.state.doc.line(lineNumber).from;
    // Dispatch the scroll action.
    this._view.dispatch({
      effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 0 }),
    });
    // Trigger a measure flush, to work around
    // https://github.com/codemirror/codemirror.next/issues/676
    this._view.coordsAtPos(0);
  }
}
