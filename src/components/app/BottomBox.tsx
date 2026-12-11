/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import React, { lazy, Suspense } from 'react';
import classNames from 'classnames';

import { SourceView } from '../shared/SourceView';
import { AssemblyView } from '../shared/AssemblyView';
import { FullscreenToggleButton } from './FullscreenToggleButton';
import { ResizableWithSplitter } from '../shared/ResizableWithSplitter';
import { AssemblyViewToggleButton } from './AssemblyViewToggleButton';
import { PrettyPrintToggleButton } from './PrettyPrintToggleButton';
import { AssemblyViewNativeSymbolNavigator } from './AssemblyViewNativeSymbolNavigator';
import { CodeLoadingOverlay } from './CodeLoadingOverlay';
import { CodeErrorOverlay } from './CodeErrorOverlay';
import { LocalizedErrorBoundary } from './ErrorBoundary';
import {
  getSourceViewScrollGeneration,
  getSourceViewScrollToLineNumber,
  getSourceViewHighlightedLine,
  getSourceViewScrollToColumnNumber,
  getSourceViewHighlightedColumn,
  getSourceViewIsPrettyPrinted,
  getAssemblyViewIsOpen,
  getAssemblyViewNativeSymbol,
  getAssemblyViewScrollGeneration,
  getAssemblyViewScrollToInstructionAddress,
  getAssemblyViewHighlightedInstruction,
  getIsBottomBoxFullscreen,
} from 'firefox-profiler/selectors/url-state';
import {
  closeBottomBox,
  toggleBottomBoxFullscreen,
  setSourceViewPrettyPrint,
} from 'firefox-profiler/actions/profile-view';
import { selectedThreadSelectors } from 'firefox-profiler/selectors/per-thread';
import { parseFileNameFromSymbolication } from 'firefox-profiler/utils/special-paths';
import {
  getSourceViewCode,
  getAssemblyViewCode,
  getSourceViewFormatDialect,
  getSourceViewFormatting,
} from 'firefox-profiler/selectors/code';
import type {
  SourceViewFormatting,
  FormattedLineLabels,
} from 'firefox-profiler/profile-logic/js-format/formatted-source';
import {
  getSourceViewFile,
  getSourceViewStartLine,
} from 'firefox-profiler/selectors/profile';
import explicitConnect from 'firefox-profiler/utils/connect';

import type { ConnectedProps } from 'firefox-profiler/utils/connect';
import type {
  LineTimings,
  AddressTimings,
  SourceCodeStatus,
  AssemblyCodeStatus,
  NativeSymbolInfo,
  SourceCodeLoadingError,
  ApiQueryError,
} from 'firefox-profiler/types';
import type { CodeErrorOverlayProps } from './CodeErrorOverlay';

import { Localized } from '@fluent/react';

import './BottomBox.css';

const IonGraphView = lazy(() =>
  import('../shared/IonGraphView').then((module) => ({
    default: module.IonGraphView,
  }))
);

type StateProps = {
  readonly isFullscreen: boolean;
  readonly sourceViewFile: string | null;
  readonly sourceViewCode: SourceCodeStatus | void;
  readonly sourceViewScrollGeneration: number;
  readonly sourceViewScrollToLineNumber?: number;
  readonly sourceViewHighlightedLine: number | null;
  readonly sourceViewScrollToColumnNumber?: number;
  readonly sourceViewHighlightedColumn: number | null;
  readonly sourceViewStartLine: number;
  readonly sourceViewCanPrettyPrint: boolean;
  readonly sourceViewIsPrettyPrinted: boolean;
  readonly sourceViewFormatting: SourceViewFormatting | null;
  readonly globalLineTimings: LineTimings;
  readonly assemblyViewIsOpen: boolean;
  readonly assemblyViewNativeSymbol: NativeSymbolInfo | null;
  readonly assemblyViewCode: AssemblyCodeStatus | void;
  readonly assemblyViewScrollGeneration: number;
  readonly assemblyViewScrollToInstructionAddress?: number;
  readonly assemblyViewHighlightedInstruction: number | null;
  readonly globalAddressTimings: AddressTimings;
};

type DispatchProps = {
  readonly closeBottomBox: typeof closeBottomBox;
  readonly toggleBottomBoxFullscreen: typeof toggleBottomBoxFullscreen;
  readonly setSourceViewPrettyPrint: typeof setSourceViewPrettyPrint;
};

type Props = ConnectedProps<{}, StateProps, DispatchProps>;

type DisplayedLines = {
  formattedLines: string[] | null;
  formattedLineLabels: FormattedLineLabels | null;
  startLine: number;
  scrollToLineNumber?: number;
  highlightedLine: number | null;
};

/**
 * The line numbers in the state refer to the code as it is. If the code is
 * pretty-printed, convert them to the lines of the formatted code. The
 * formatted code starts at line 1, even for inline scripts.
 */
function _getDisplayedLines(
  formatting: SourceViewFormatting | null,
  startLine: number,
  scrollToLineNumber: number | undefined,
  scrollToColumnNumber: number | undefined,
  highlightedLine: number | null,
  highlightedColumn: number | null
): DisplayedLines {
  if (formatting === null) {
    return {
      formattedLines: null,
      formattedLineLabels: null,
      startLine,
      scrollToLineNumber,
      highlightedLine,
    };
  }
  const { lines, mapPositionToLine, lineLabels } = formatting;
  return {
    formattedLines: lines,
    formattedLineLabels: lineLabels,
    startLine: 1,
    scrollToLineNumber:
      scrollToLineNumber !== undefined
        ? mapPositionToLine(scrollToLineNumber, scrollToColumnNumber ?? null)
        : undefined,
    highlightedLine:
      highlightedLine !== null
        ? mapPositionToLine(highlightedLine, highlightedColumn)
        : null,
  };
}

export function SourceCodeErrorOverlay({ errors }: CodeErrorOverlayProps) {
  return (
    <div className="sourceCodeErrorOverlay">
      <div>
        <Localized id="BottomBox--source-code-not-available-title">
          <h3>Source code not available</h3>
        </Localized>
        <Localized
          id="SourceView--source-not-available-text"
          elems={{
            a: (
              <a
                href="https://github.com/firefox-devtools/profiler/issues/3741"
                target="_blank"
                rel="noopener noreferrer"
              />
            ),
          }}
        >
          <p>
            See
            <a
              href="https://github.com/firefox-devtools/profiler/issues/3741"
              target="_blank"
              rel="noopener noreferrer"
            >
              issue #3741
            </a>
            for supported scenarios and planned improvements.
          </p>
        </Localized>
        <CodeErrorOverlay errors={errors} />
      </div>
    </div>
  );
}

export function AssemblyCodeErrorOverlay({ errors }: CodeErrorOverlayProps) {
  return (
    <div className="assemblyCodeErrorOverlay">
      <div>
        <Localized id="BottomBox--assembly-code-not-available-title">
          <h3>Assembly code not available</h3>
        </Localized>
        <Localized
          id="BottomBox--assembly-code-not-available-text"
          elems={{
            a: (
              <a
                href="https://github.com/firefox-devtools/profiler/issues/4520"
                target="_blank"
                rel="noopener noreferrer"
              />
            ),
          }}
        >
          <p>
            See
            <a
              href="https://github.com/firefox-devtools/profiler/issues/4520"
              target="_blank"
              rel="noopener noreferrer"
            >
              issue #4520
            </a>
            for supported scenarios and planned improvements.
          </p>
        </Localized>
        <CodeErrorOverlay errors={errors} />
      </div>
    </div>
  );
}

class BottomBoxImpl extends React.PureComponent<Props> {
  _sourceView = React.createRef<SourceView>();
  _assemblyView = React.createRef<AssemblyView>();

  override componentDidMount() {
    document.addEventListener('keydown', this._onKeyDown);
  }

  override componentWillUnmount() {
    document.removeEventListener('keydown', this._onKeyDown);
  }

  _onKeyDown = (event: KeyboardEvent) => {
    // Ignore keys that something else already handled, for example the
    // Escape key that closes the find bar in the source view.
    if (event.defaultPrevented) {
      return;
    }
    if (event.key === 'Escape' && this.props.isFullscreen) {
      this.props.toggleBottomBoxFullscreen();
    }
  };

  _onChangeSourceViewPrettyPrint = (isPrettyPrinted: boolean) => {
    this.props.setSourceViewPrettyPrint(isPrettyPrinted);
  };

  _onClickCloseButton = () => {
    this.props.closeBottomBox();
    // Close the fullscreen if we're closing the bottom box
    if (this.props.isFullscreen) {
      this.props.toggleBottomBoxFullscreen();
    }
  };

  override render() {
    const {
      isFullscreen,
      sourceViewFile,
      sourceViewCode,
      globalLineTimings,
      sourceViewScrollGeneration,
      sourceViewScrollToLineNumber,
      sourceViewHighlightedLine,
      sourceViewScrollToColumnNumber,
      sourceViewHighlightedColumn,
      sourceViewStartLine,
      sourceViewCanPrettyPrint,
      sourceViewIsPrettyPrinted,
      sourceViewFormatting,
      assemblyViewIsOpen,
      assemblyViewScrollGeneration,
      assemblyViewScrollToInstructionAddress,
      assemblyViewHighlightedInstruction,
      assemblyViewNativeSymbol,
      assemblyViewCode,
      globalAddressTimings,
    } = this.props;
    const sourceCode =
      sourceViewCode && sourceViewCode.type === 'AVAILABLE'
        ? sourceViewCode.code
        : '';
    const path =
      sourceViewFile !== null
        ? parseFileNameFromSymbolication(sourceViewFile).path
        : null;
    const assemblyCode =
      assemblyViewCode && assemblyViewCode.type === 'AVAILABLE'
        ? assemblyViewCode.instructions
        : [];
    const sourceIsIonGraph = path !== null && path.endsWith('iongraph.json');
    const displaySourceView = sourceViewFile !== null && !sourceIsIonGraph;
    const displayIonGraph = sourceViewFile !== null && sourceIsIonGraph;
    const sourceViewLines = _getDisplayedLines(
      sourceViewFormatting,
      sourceViewStartLine,
      sourceViewScrollToLineNumber,
      sourceViewScrollToColumnNumber,
      sourceViewHighlightedLine,
      sourceViewHighlightedColumn
    );

    // The bottom box has one or more side-by-side panes.
    // At the moment it always has either one or two panes:
    //  - It always has the source view pane
    //  - It also has the assembly view pane, if the assembly view is open.

    // These trailing header buttons go into the bottom-box-bar of the last pane.
    const trailingHeaderButtons = (
      <div className="bottom-box-header-trailing-buttons">
        {assemblyViewIsOpen ? <AssemblyViewNativeSymbolNavigator /> : null}
        <AssemblyViewToggleButton />
        <FullscreenToggleButton />
        <Localized id="SourceView--close-button" attrs={{ title: true }}>
          <button
            className={classNames(
              'bottom-close-button',
              'photon-button',
              'photon-button-ghost'
            )}
            title="Close the source view"
            type="button"
            onClick={this._onClickCloseButton}
          />
        </Localized>
      </div>
    );

    return (
      <div
        className={classNames(
          'bottom-box',
          isFullscreen ? 'bottom-box-fullscreen' : null
        )}
      >
        <div className="bottom-box-pane">
          <div className="bottom-box-bar">
            <h3 className="bottom-box-title">{path ?? '(no source file)'}</h3>
            <div className="bottom-box-header-buttons">
              {displaySourceView && sourceViewCanPrettyPrint ? (
                <PrettyPrintToggleButton
                  isPrettyPrinted={sourceViewIsPrettyPrinted}
                  onChange={this._onChangeSourceViewPrettyPrint}
                />
              ) : null}
              {assemblyViewIsOpen ? null : trailingHeaderButtons}
            </div>
          </div>
          <div className="bottom-sourceview-wrapper">
            {displayIonGraph ? (
              <Localized
                id="BottomBox--ion-graph-error-boundary-message"
                attrs={{ message: true }}
              >
                <LocalizedErrorBoundary
                  key={sourceViewFile}
                  message="Uh oh, some unknown error happened while displaying the IonGraph."
                >
                  <Suspense fallback={null}>
                    <IonGraphView
                      timings={globalLineTimings}
                      sourceCode={sourceCode}
                    />
                  </Suspense>
                </LocalizedErrorBoundary>
              </Localized>
            ) : null}
            {displaySourceView ? (
              <SourceView
                timings={globalLineTimings}
                sourceCode={sourceCode}
                formattedLines={sourceViewLines.formattedLines}
                formattedLineLabels={sourceViewLines.formattedLineLabels}
                canPrettyPrint={sourceViewCanPrettyPrint}
                filePath={path}
                scrollGeneration={sourceViewScrollGeneration}
                scrollToLineNumber={sourceViewLines.scrollToLineNumber}
                highlightedLine={sourceViewLines.highlightedLine}
                startLine={sourceViewLines.startLine}
                ref={this._sourceView}
              />
            ) : null}
            {sourceViewCode !== undefined &&
            sourceViewCode.type === 'LOADING' ? (
              <CodeLoadingOverlay source={sourceViewCode.source} />
            ) : null}
            {sourceViewCode !== undefined && sourceViewCode.type === 'ERROR' ? (
              <SourceCodeErrorOverlay errors={sourceViewCode.errors} />
            ) : null}
          </div>
        </div>

        {assemblyViewIsOpen ? (
          <ResizableWithSplitter
            splitterPosition="start"
            controlledProperty="width"
            percent={true}
            initialSize="50%"
          >
            <div className="bottom-box-pane">
              <div className="bottom-box-bar">
                <h3 className="bottom-box-title">
                  {assemblyViewNativeSymbol !== null
                    ? assemblyViewNativeSymbol.name
                    : '(no native symbol)'}
                </h3>
                {trailingHeaderButtons}
              </div>
              <div className="bottom-assemblyview-wrapper">
                {assemblyViewNativeSymbol !== null ? (
                  <AssemblyView
                    timings={globalAddressTimings}
                    assemblyCode={assemblyCode}
                    nativeSymbol={assemblyViewNativeSymbol}
                    scrollGeneration={assemblyViewScrollGeneration}
                    scrollToInstructionAddress={
                      assemblyViewScrollToInstructionAddress
                    }
                    highlightedInstruction={assemblyViewHighlightedInstruction}
                    ref={this._assemblyView}
                  />
                ) : null}
                {assemblyViewCode !== undefined &&
                assemblyViewCode.type === 'LOADING' ? (
                  <CodeLoadingOverlay source={assemblyViewCode.source} />
                ) : null}
                {assemblyViewCode !== undefined &&
                assemblyViewCode.type === 'ERROR' ? (
                  <AssemblyCodeErrorOverlay
                    errors={convertErrors(assemblyViewCode.errors)}
                  />
                ) : null}
              </div>
            </div>
          </ResizableWithSplitter>
        ) : null}
      </div>
    );
  }
}

function convertErrors(errors: ApiQueryError[]): SourceCodeLoadingError[] {
  // Copy the array so that the types work out.
  return errors.map((e) => e);
}

export const BottomBox = explicitConnect<{}, StateProps, DispatchProps>({
  mapStateToProps: (state) => ({
    isFullscreen: getIsBottomBoxFullscreen(state),
    sourceViewFile: getSourceViewFile(state),
    sourceViewCode: getSourceViewCode(state),
    globalLineTimings: selectedThreadSelectors.getSourceViewLineTimings(state),
    sourceViewScrollGeneration: getSourceViewScrollGeneration(state),
    sourceViewScrollToLineNumber: getSourceViewScrollToLineNumber(state),
    sourceViewHighlightedLine: getSourceViewHighlightedLine(state),
    sourceViewScrollToColumnNumber: getSourceViewScrollToColumnNumber(state),
    sourceViewHighlightedColumn: getSourceViewHighlightedColumn(state),
    sourceViewStartLine: getSourceViewStartLine(state),
    sourceViewCanPrettyPrint: getSourceViewFormatDialect(state) !== null,
    sourceViewIsPrettyPrinted: getSourceViewIsPrettyPrinted(state),
    sourceViewFormatting: getSourceViewFormatting(state),
    assemblyViewNativeSymbol: getAssemblyViewNativeSymbol(state),
    assemblyViewCode: getAssemblyViewCode(state),
    globalAddressTimings:
      selectedThreadSelectors.getAssemblyViewAddressTimings(state),
    assemblyViewScrollGeneration: getAssemblyViewScrollGeneration(state),
    assemblyViewScrollToInstructionAddress:
      getAssemblyViewScrollToInstructionAddress(state),
    assemblyViewHighlightedInstruction:
      getAssemblyViewHighlightedInstruction(state),
    assemblyViewIsOpen: getAssemblyViewIsOpen(state),
  }),
  mapDispatchToProps: {
    closeBottomBox,
    toggleBottomBoxFullscreen,
    setSourceViewPrettyPrint,
  },
  component: BottomBoxImpl,
});
