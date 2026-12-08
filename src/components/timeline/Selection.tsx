/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';
import clamp from 'clamp';
import { getContentRect } from 'firefox-profiler/utils/css-geometry-tools';
import {
  getPreviewSelection,
  getCommittedRange,
  getZeroAt,
  getMouseTimePosition,
  getProfileTimelineUnit,
} from 'firefox-profiler/selectors/profile';
import {
  updatePreviewSelection,
  commitRange,
  changeMouseTimePosition,
} from 'firefox-profiler/actions/profile-view';
import explicitConnect from 'firefox-profiler/utils/connect';
import classNames from 'classnames';
import { Draggable } from 'firefox-profiler/components/shared/Draggable';
import { getFormattedTimelineValue } from 'firefox-profiler/profile-logic/committed-ranges';
import './Selection.css';

import type {
  Milliseconds,
  CssPixels,
  StartEndRange,
  PreviewSelection,
} from 'firefox-profiler/types';

import type { ConnectedProps } from 'firefox-profiler/utils/connect';

type MouseHandler = (event: MouseEvent) => void;
type PointerHandler = (event: PointerEvent) => void;

type OwnProps = {
  readonly width: number;
  readonly children: React.ReactNode;
  readonly className?: string;
};

type StateProps = {
  readonly previewSelection: PreviewSelection | null;
  readonly committedRange: StartEndRange;
  readonly zeroAt: Milliseconds;
  readonly profileTimelineUnit: string;
  readonly mouseTimePosition: Milliseconds | null;
};

type DispatchProps = {
  readonly commitRange: typeof commitRange;
  readonly updatePreviewSelection: typeof updatePreviewSelection;
  readonly changeMouseTimePosition: typeof changeMouseTimePosition;
};

type Props = ConnectedProps<OwnProps, StateProps, DispatchProps>;

class TimelineRulerAndSelection extends React.PureComponent<Props> {
  _handlers: {
    pointerMoveHandler: PointerHandler;
    pointerUpHandler: PointerHandler;
    mouseClickHandler: MouseHandler;
  } | null = null;

  _container: HTMLElement | null = null;

  _containerCreated = (element: HTMLElement | null) => {
    this._container = element;
  };

  /**
   * Returns the content rect of the container if this event can start a
   * selection, and null otherwise.
   */
  _getRectIfEventStartsSelection(
    event: React.MouseEvent<HTMLElement>
  ): DOMRect | null {
    if (
      !this._container ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      // Do not start a selection if the user doesn't press with the left button
      // or if they uses a keyboard modifier. Especially on MacOS ctrl+click can
      // be used to display the context menu.
      return null;
    }

    const rect = getContentRect(this._container);
    if (
      event.pageX < rect.left ||
      event.pageX >= rect.right ||
      event.pageY < rect.top ||
      event.pageY >= rect.bottom
    ) {
      return null;
    }
    return rect;
  }

  _onMouseDown = (event: React.MouseEvent<HTMLElement>) => {
    if (this._getRectIfEventStartsSelection(event)) {
      // Don't steal focus. The -moz-user-focus: ignore declaration achieves
      // this more reliably in Gecko, so this preventDefault is mostly for other
      // browsers.
      event.preventDefault();
    }
  };

  // The pointerdown event isn't canceled, because this would prevent the mouse
  // events that the tracks rely on.
  _onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (!event.isPrimary) {
      return;
    }
    const rect = this._getRectIfEventStartsSelection(event);
    if (!rect) {
      return;
    }

    const { committedRange } = this.props;
    // A finger moves more than a mouse during a tap.
    const minSelectionStartWidth: CssPixels =
      event.pointerType === 'touch' ? 10 : 3;
    const pointerId = event.pointerId;
    const mouseDownX = event.pageX;
    const mouseDownTime =
      ((mouseDownX - rect.left) / rect.width) *
        (committedRange.end - committedRange.start) +
      committedRange.start;

    let isRangeSelecting = false;

    const getSelectionFromEvent = (event: MouseEvent) => {
      const mouseMoveX = event.pageX;
      const mouseMoveTime =
        ((mouseMoveX - rect.left) / rect.width) *
          (committedRange.end - committedRange.start) +
        committedRange.start;
      const selectionStart = clamp(
        Math.min(mouseDownTime, mouseMoveTime),
        committedRange.start,
        committedRange.end
      );
      const selectionEnd = clamp(
        Math.max(mouseDownTime, mouseMoveTime),
        committedRange.start,
        committedRange.end
      );
      return { selectionStart, selectionEnd };
    };

    const pointerMoveHandler = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) {
        return;
      }
      const isLeftButtonUsed = (event.buttons & 1) > 0;
      if (!isLeftButtonUsed) {
        // Oops, the pointerMove handler is still registered but the left button
        // isn't pressed, this means we missed the "click" event for some reason.
        // Maybe the user moved the cursor in some place where we didn't get the
        // click event because of Firefox issues such as bug 1755746 and bug 1755498.
        // Let's uninstall the event handlers and stop the selection.
        const { previewSelection } = this.props;
        isRangeSelecting = false;
        this._uninstallMoveAndClickHandlers();

        if (previewSelection) {
          const { selectionStart, selectionEnd } = previewSelection;
          this.props.updatePreviewSelection({
            selectionStart,
            selectionEnd,
            isModifying: false,
          });
        }
        return;
      }

      if (
        isRangeSelecting ||
        Math.abs(event.pageX - mouseDownX) >= minSelectionStartWidth
      ) {
        isRangeSelecting = true;
        const { selectionStart, selectionEnd } = getSelectionFromEvent(event);
        this.props.updatePreviewSelection({
          selectionStart,
          selectionEnd,
          isModifying: true,
        });
      }
    };

    const clickHandler = (event: MouseEvent) => {
      if (isRangeSelecting) {
        // This click ends the current selection gesture.
        const { selectionStart, selectionEnd } = getSelectionFromEvent(event);
        this.props.updatePreviewSelection({
          selectionStart,
          selectionEnd,
          isModifying: false,
        });
        // Stop propagation so that no thread and no call node is selected when
        // creating a preview selection.
        event.stopPropagation();
        this._uninstallMoveAndClickHandlers();
        return;
      }

      // This is a normal click where no selection is currently occurring (but
      // there may be one from a previous selection operation).

      const { previewSelection } = this.props;
      if (previewSelection) {
        // There's a selection.
        // Dismiss it but only if the click is outside the current selection.
        const clickTime =
          ((event.pageX - rect.left) / rect.width) *
            (committedRange.end - committedRange.start) +
          committedRange.start;
        const { selectionStart, selectionEnd } = previewSelection;
        if (clickTime < selectionStart || clickTime >= selectionEnd) {
          // Stop propagation so that no thread and no call node is selected
          // when removing the preview selections.
          event.stopPropagation();

          // Unset preview selection.
          this.props.updatePreviewSelection(null);
        }
      }

      // Do not stopPropagation(), so that underlying graphs get the click event.
      // In all cases, remove the event handlers.
      this._uninstallMoveAndClickHandlers();
    };

    // A touch drag isn't followed by a click event, so it ends here. This also
    // handles a canceled gesture, for example when the browser takes over to
    // scroll the tracks.
    const pointerUpHandler = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) {
        return;
      }
      if (event.type === 'pointerup' && event.pointerType !== 'touch') {
        return;
      }
      if (!isRangeSelecting) {
        if (event.type === 'pointercancel') {
          this._uninstallMoveAndClickHandlers();
        }
        // Otherwise this is a tap, which is followed by a click event.
        return;
      }

      if (event.type === 'pointerup') {
        const { selectionStart, selectionEnd } = getSelectionFromEvent(event);
        this.props.updatePreviewSelection({
          selectionStart,
          selectionEnd,
          isModifying: false,
        });
      } else {
        const { previewSelection } = this.props;
        if (previewSelection) {
          const { selectionStart, selectionEnd } = previewSelection;
          this.props.updatePreviewSelection({
            selectionStart,
            selectionEnd,
            isModifying: false,
          });
        }
      }
      this._uninstallMoveAndClickHandlers();
    };

    this._installMoveAndClickHandlers(
      pointerMoveHandler,
      pointerUpHandler,
      clickHandler
    );
  };

  _installMoveAndClickHandlers(
    pointerMoveHandler: PointerHandler,
    pointerUpHandler: PointerHandler,
    mouseClickHandler: MouseHandler
  ) {
    // Unregister any leftover old handlers, in case we didn't get a click for the previous
    // drag (e.g. when tab switching during a drag, or when ctrl+clicking on macOS).
    this._uninstallMoveAndClickHandlers();

    this._handlers = {
      pointerMoveHandler,
      pointerUpHandler,
      mouseClickHandler,
    };
    window.addEventListener('pointermove', pointerMoveHandler, true);
    window.addEventListener('pointerup', pointerUpHandler, true);
    window.addEventListener('pointercancel', pointerUpHandler, true);
    window.addEventListener('click', mouseClickHandler, true);
  }

  _uninstallMoveAndClickHandlers() {
    if (this._handlers) {
      const { pointerMoveHandler, pointerUpHandler, mouseClickHandler } =
        this._handlers;
      window.removeEventListener('pointermove', pointerMoveHandler, true);
      window.removeEventListener('pointerup', pointerUpHandler, true);
      window.removeEventListener('pointercancel', pointerUpHandler, true);
      window.removeEventListener('click', mouseClickHandler, true);
      this._handlers = null;
    }
  }

  _onMouseMove = (event: React.MouseEvent<HTMLElement>) => {
    if (!this._container) {
      return;
    }
    const { width, committedRange, changeMouseTimePosition } = this.props;
    if (width === 0) {
      // This can happen when hovering before the profile is fully loaded.
      return;
    }

    const rect = getContentRect(this._container);
    if (
      event.pageX < rect.left ||
      event.pageX >= rect.right ||
      event.pageY < rect.top ||
      event.pageY >= rect.bottom
    ) {
      changeMouseTimePosition(null);
    } else {
      const hoverPositionInPixels = event.pageX - rect.left;
      const pixelsToMouseTimePosition =
        ((committedRange.end - committedRange.start) * hoverPositionInPixels) /
          width +
        committedRange.start;
      changeMouseTimePosition(pixelsToMouseTimePosition);
    }
  };

  _onMouseLeave = () => {
    this.props.changeMouseTimePosition(null);
  };

  _makeOnMove = (
    fun: (dx: number) => { startDelta: number; endDelta: number }
  ) => {
    return (
      originalSelection: PreviewSelection,
      dx: number,
      _dy: number,
      isModifying: boolean
    ) => {
      this._onMove(originalSelection, fun, dx, isModifying);
    };
  };

  _onMove(
    originalSelection: PreviewSelection,
    selectionDeltasForDx: (dx: number) => {
      startDelta: number;
      endDelta: number;
    },
    dx: number,
    isModifying: boolean
  ) {
    const { committedRange, width, updatePreviewSelection } = this.props;
    const delta = (dx / width) * (committedRange.end - committedRange.start);
    const selectionDeltas = selectionDeltasForDx(delta);
    let selectionStart = clamp(
      originalSelection.selectionStart + selectionDeltas.startDelta,
      committedRange.start,
      committedRange.end
    );
    let selectionEnd = clamp(
      originalSelection.selectionEnd + selectionDeltas.endDelta,
      committedRange.start,
      committedRange.end
    );
    let draggingStart = isModifying && !!selectionDeltas.startDelta;
    let draggingEnd = isModifying && !!selectionDeltas.endDelta;
    if (selectionStart > selectionEnd) {
      [selectionStart, selectionEnd] = [selectionEnd, selectionStart];
      [draggingStart, draggingEnd] = [draggingEnd, draggingStart];
    }
    updatePreviewSelection({
      isModifying,
      selectionStart,
      selectionEnd,
      draggingStart,
      draggingEnd,
    });
  }

  _rangeStartOnMove = this._makeOnMove((delta) => ({
    startDelta: delta,
    endDelta: 0,
  }));

  _moveRangeOnMove = this._makeOnMove((delta) => ({
    startDelta: delta,
    endDelta: delta,
  }));

  _rangeEndOnMove = this._makeOnMove((delta) => ({
    startDelta: 0,
    endDelta: delta,
  }));

  _zoomButtonOnPointerOrMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
  };

  _zoomButtonOnClick = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    const { previewSelection, zeroAt, commitRange } = this.props;
    if (previewSelection) {
      commitRange(
        previewSelection.selectionStart - zeroAt,
        previewSelection.selectionEnd - zeroAt
      );
    }
  };

  renderSelectionOverlay(previewSelection: PreviewSelection) {
    const { committedRange, width, profileTimelineUnit } = this.props;
    const { selectionStart, selectionEnd } = previewSelection;

    if (!Number.isFinite(selectionStart) || !Number.isFinite(selectionEnd)) {
      // Do not render the selection overlay if there is no data to display in
      // the timeline. This prevents a crash on range selection if the profile
      // is completely empty.
      return null;
    }

    const beforeWidth =
      ((selectionStart - committedRange.start) /
        (committedRange.end - committedRange.start)) *
      width;
    const selectionWidth =
      ((selectionEnd - selectionStart) /
        (committedRange.end - committedRange.start)) *
      width;

    return (
      <div className="timelineSelectionOverlay">
        <div
          className="timelineSelectionDimmerBefore"
          style={{ width: `${beforeWidth}px` }}
        />
        <div className="timelineSelectionOverlayWrapper">
          <div
            className={classNames('timelineSelectionGrippy', {
              draggingStart: previewSelection.draggingStart,
              draggingEnd: previewSelection.draggingEnd,
            })}
            style={{ width: `${selectionWidth}px` }}
          >
            <Draggable
              className="timelineSelectionGrippyRangeStart"
              value={previewSelection}
              onMove={this._rangeStartOnMove}
            />
            <Draggable
              className="timelineSelectionGrippyMoveRange"
              value={previewSelection}
              onMove={this._moveRangeOnMove}
            />
            <Draggable
              className="timelineSelectionGrippyRangeEnd"
              value={previewSelection}
              onMove={this._rangeEndOnMove}
            />
          </div>
          <div className="timelineSelectionOverlayInner">
            <span
              className={classNames('timelineSelectionOverlayRange', {
                hidden: !previewSelection.isModifying,
              })}
            >
              {getFormattedTimelineValue(
                selectionEnd - selectionStart,
                profileTimelineUnit
              )}
            </span>
            <button
              className={classNames('timelineSelectionOverlayZoomButton', {
                hidden: previewSelection.isModifying,
              })}
              type="button"
              onPointerDown={this._zoomButtonOnPointerOrMouseDown}
              onMouseDown={this._zoomButtonOnPointerOrMouseDown}
              onClick={this._zoomButtonOnClick}
            />
          </div>
        </div>
        <div className="timelineSelectionDimmerAfter" />
      </div>
    );
  }

  override render() {
    const {
      children,
      previewSelection,
      className,
      mouseTimePosition,
      width,
      committedRange,
      zeroAt,
      profileTimelineUnit,
    } = this.props;

    let hoverLocation = null;

    if (mouseTimePosition !== null) {
      // If the mouseTimePosition exists, convert it to CssPixels.
      hoverLocation =
        (width * (mouseTimePosition - committedRange.start)) /
        (committedRange.end - committedRange.start);
    }

    let mousePosTimestamp = null;
    if (mouseTimePosition !== null && Number.isFinite(mouseTimePosition)) {
      // Only compute and display the timestamp when there is a mouse position
      // and the position is not NaN or Infinity which is the case when there
      // is no data in the timeline.
      mousePosTimestamp = getFormattedTimelineValue(
        mouseTimePosition - zeroAt,
        profileTimelineUnit,
        (committedRange.end - committedRange.start) / width
      );
    }

    return (
      <div
        className={classNames('timelineSelection', className)}
        ref={this._containerCreated}
        onPointerDown={this._onPointerDown}
        onMouseDown={this._onMouseDown}
        onMouseMove={this._onMouseMove}
        onMouseLeave={this._onMouseLeave}
      >
        {children}
        {previewSelection
          ? this.renderSelectionOverlay(previewSelection)
          : null}
        <div
          className="timelineSelectionHoverLine"
          style={{
            visibility:
              previewSelection?.isModifying ||
              hoverLocation === null ||
              isNaN(hoverLocation)
                ? 'hidden'
                : undefined,
            left: hoverLocation === null ? '0' : `${hoverLocation}px`,
          }}
        >
          <span className="timelineSelectionOverlayTime">
            {mousePosTimestamp}
          </span>
        </div>
      </div>
    );
  }
}

export const TimelineSelection = explicitConnect<
  OwnProps,
  StateProps,
  DispatchProps
>({
  mapStateToProps: (state) => ({
    previewSelection: getPreviewSelection(state),
    committedRange: getCommittedRange(state),
    zeroAt: getZeroAt(state),
    profileTimelineUnit: getProfileTimelineUnit(state),
    mouseTimePosition: getMouseTimePosition(state),
  }),
  mapDispatchToProps: {
    updatePreviewSelection,
    commitRange,
    changeMouseTimePosition,
  },
  component: TimelineRulerAndSelection,
});
