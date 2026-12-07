/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as React from 'react';

export type OnMove<T> = (
  originalValue: T,
  dx: number,
  dy: number,
  isModifying: boolean
) => void;

type Props<T> = {
  value: T;
  onMove: OnMove<T>;
  className: string;
  children?: React.ReactNode;
};

type State = {
  dragging: boolean;
};

/**
 * A component that reports dragging with a mouse (left mouse button only), a
 * finger or a pen in its onMove handler.
 * While the pointer is pressed, onMove is called on each pointer move with
 * three arguments: the value of its 'value' field at pointerdown time, and the
 * x and y deltas compared to the pointer position at pointerdown.
 * During the drag, the additional className 'dragging' is set on the element.
 */
export class Draggable<T> extends React.PureComponent<Props<T>, State> {
  _container: HTMLDivElement | null = null;
  _handlers: {
    pointerMoveHandler: (param: PointerEvent) => void;
    pointerUpHandler: (param: PointerEvent) => void;
  } | null = null;
  override state = {
    dragging: false,
  };

  _takeContainerRef = (c: HTMLDivElement | null) => {
    this._container = c;
  };

  _onMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!this._container || e.button !== 0) {
      return;
    }

    e.stopPropagation();
    e.preventDefault();
  };

  _onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!this._container || e.button !== 0 || !e.isPrimary) {
      return;
    }

    e.stopPropagation();
    this.setState({ dragging: true });

    const mouseDownX = e.pageX;
    const mouseDownY = e.pageY;
    const startValue = this.props.value;
    const pointerId = e.pointerId;
    let dx = 0;
    let dy = 0;

    const pointerMoveHandler = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) {
        return;
      }
      dx = e.pageX - mouseDownX;
      dy = e.pageY - mouseDownY;
      this.props.onMove(startValue, dx, dy, true);
      // Note: no stopPropagation, so that other handlers (eg: screenshot
      // hovers) can also get the event and handle it.
      e.preventDefault();
    };

    const pointerUpHandler = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) {
        return;
      }
      if (e.type === 'pointerup') {
        dx = e.pageX - mouseDownX;
        dy = e.pageY - mouseDownY;
      }
      // A pointercancel event has no usable position, in this case the drag
      // ends at the last known position.
      this.props.onMove(startValue, dx, dy, false);
      e.stopPropagation();
      e.preventDefault();
      this._uninstallMoveAndUpHandlers();
      this.setState({ dragging: false });
    };

    this._installMoveAndUpHandlers(pointerMoveHandler, pointerUpHandler);
  };

  _installMoveAndUpHandlers(
    pointerMoveHandler: (param: PointerEvent) => void,
    pointerUpHandler: (param: PointerEvent) => void
  ) {
    // Unregister any leftover old handlers, in case we didn't get a mouseup for the previous
    // drag (e.g. when tab switching during a drag, or when ctrl+clicking on macOS).
    this._uninstallMoveAndUpHandlers();

    this._handlers = { pointerMoveHandler, pointerUpHandler };
    window.addEventListener('pointermove', pointerMoveHandler, true);
    window.addEventListener('pointerup', pointerUpHandler, true);
    window.addEventListener('pointercancel', pointerUpHandler, true);
  }

  _uninstallMoveAndUpHandlers() {
    if (this._handlers) {
      const { pointerMoveHandler, pointerUpHandler } = this._handlers;
      window.removeEventListener('pointermove', pointerMoveHandler, true);
      window.removeEventListener('pointerup', pointerUpHandler, true);
      window.removeEventListener('pointercancel', pointerUpHandler, true);
      this._handlers = null;
    }
  }

  override componentWillUnmount() {
    this._uninstallMoveAndUpHandlers();
  }

  override render() {
    const { children, className } = this.props;
    return (
      <div
        className={this.state.dragging ? className + ' dragging' : className}
        onPointerDown={this._onPointerDown}
        onMouseDown={this._onMouseDown}
        ref={this._takeContainerRef}
      >
        {children}
      </div>
    );
  }
}
