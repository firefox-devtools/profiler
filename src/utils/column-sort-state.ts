/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export type SingleColumnSortState = {
  column: string;
  ascending: boolean;
};

/**
 * The state of the column sort in a TreeView.
 *
 * `entries` is ordered primary-first: `entries[0]` is the primary sort column
 * and later entries are tiebreakers. When the user clicks a column, that
 * column becomes the new primary and the previous primary demotes to the
 * first tiebreaker — think of it as a stack pushed at the front.
 */
export class ColumnSortState {
  entries: SingleColumnSortState[];

  constructor(entries: SingleColumnSortState[]) {
    this.entries = entries;
  }

  withToggledSortForColumn(
    column: string,
    prefersDescending: boolean
  ): ColumnSortState {
    const current = this.current();
    const entries = this.entries.filter((c) => c.column !== column);

    entries.unshift({
      column,
      ascending:
        current && current.column === column
          ? !current.ascending
          : !prefersDescending,
    });
    return new ColumnSortState(entries);
  }

  current(): SingleColumnSortState | null {
    return this.entries.length > 0 ? this.entries[0] : null;
  }

  equals(other: ColumnSortState): boolean {
    const a = this.entries;
    const b = other.entries;
    if (a.length !== b.length) {
      return false;
    }
    return a.every(
      (s, i) => s.column === b[i].column && s.ascending === b[i].ascending
    );
  }

  /**
   * Sort `items` by all columns in `entries`. `entries[0]` is the primary key
   * and later entries are tiebreakers. `compareColumn(a, b, column)` must
   * return the sign of (a - b) for that column — i.e. ascending order. The
   * composite comparator walks entries primary-first and returns the first
   * non-zero result.
   */
  sortItems<T>(
    items: T[],
    compareColumn: (a: T, b: T, column: string) => number
  ): T[] {
    const sorted = items.slice();
    const entries = this.entries;
    sorted.sort((a, b) => {
      for (let i = 0; i < entries.length; i++) {
        const { column, ascending } = entries[i];
        const cmp = compareColumn(a, b, column);
        if (cmp !== 0) {
          return ascending ? cmp : -cmp;
        }
      }
      return 0;
    });
    return sorted;
  }
}

export type SortableColumn = {
  column: string;
  prefersDescending: boolean;
};
