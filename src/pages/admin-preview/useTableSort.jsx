import React, { useCallback, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { orderRows } from './tableSort.js';
import './tableSort.css';

// Each column is [heading, property name or value function, optional settings].
// Omit the accessor for action cells. A tuple of values sorts a compound cell
// by its primary line first, then by its secondary line.
export function useTableSort(columns, { onChange, grid = false, pageOnly = false, server = false } = {}) {
  // A page-only sort rearranges the current page without changing which
  // records are on it. Clearing it reveals the underlying result order again.
  const [resultSort, setResultSort] = useState(null);
  const [pageSort, setPageSort] = useState(null);
  // Server-paged views can unmount the table while fetching the new order.
  const focusColumn = useRef(null);
  const isLocal = column => Boolean(pageOnly || column?.[2]?.pageOnly);
  const columnFor = (selection, local) => {
    const column = selection && columns[selection.index];
    return column && column[0] === selection.label && isLocal(column) === local ? column : null;
  };
  const resultColumn = columnFor(resultSort, false);
  const pageColumn = columnFor(pageSort, true);
  const sort = pageColumn ? pageSort : resultColumn ? resultSort : null;
  const serverOrder = resultColumn ? resultSort.serverOrder : null;
  const accessor = serverOrder ? null : resultColumn?.[1];
  const resultDirection = resultSort?.direction;
  const orderBeforePaging = useCallback(rows => orderRows(rows, accessor, resultDirection), [accessor, resultDirection]);
  const orderPage = rows => orderRows(rows, pageColumn?.[1], pageSort?.direction);
  const Header = grid ? 'span' : 'th';
  const headers = columns.map(([label, accessor, options = {}], index) => {
    const direction = sort?.index === index ? sort.direction : 0;
    const current = direction === 1 ? 'ascending' : direction === -1 ? 'descending' : undefined;
    const next = direction === 1 ? -1 : direction === -1 ? 0 : 1;
    const local = isLocal(columns[index]);
    const Icon = direction === 1 ? ArrowUp : direction === -1 ? ArrowDown : ArrowUpDown;
    const action = next ? 'sort ' + (next === 1 ? 'ascending' : 'descending') : 'restore original order';
    const title = [label, current && 'sorted ' + current, action, local && 'this page only'].filter(Boolean).join(', ');
    return <Header key={index} className={options.className} scope={grid ? undefined : 'col'}
      role={grid === 'table' ? 'columnheader' : undefined} aria-sort={grid === true ? undefined : current}>
      {accessor ? <button type="button" className="ap-column-sort" data-active={Boolean(direction)}
        ref={node => {
          if (!node || focusColumn.current !== index) return;
          focusColumn.current = null;
          if (document.activeElement === document.body) node.focus({ preventScroll: true });
        }}
        title={title} aria-label={title} onClick={event => {
          if (server && !local && event.detail === 0) focusColumn.current = index;
          const selection = next ? { index, label, direction: next } : null;
          if (local) setPageSort(selection);
          else {
            setPageSort(null);
            const serverOrder = server ? { field: accessor, ascending: next === 1 } : null;
            setResultSort(selection && { ...selection, serverOrder });
          }
          onChange?.(local);
        }}>
        {label}<Icon aria-hidden="true" size={13} />
        {local && Boolean(direction) && <small>This page</small>}
      </button> : label}
    </Header>;
  });
  return {
    headers,
    order: pageColumn ? orderPage : orderBeforePaging,
    orderBeforePaging,
    orderPage,
    serverOrder,
    label: sort?.label,
    description: sort && sort.label + (sort.direction === 1 ? ' ascending' : ' descending'),
    reset: () => { setResultSort(null); setPageSort(null); },
  };
}
