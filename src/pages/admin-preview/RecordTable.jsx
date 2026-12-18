import { Children, cloneElement } from 'react';
import { useAdminMobile } from './useAdminMobile.js';
import './RecordTable.css';

// Use the same cells, handlers and column order on both layouts. Flattening the
// direct cells accounts for conditional actions and user-selected finance fields.
function labelledRows(rows, labels) {
  return Children.map(rows, row => {
    if (!row) return null;
    let column = 0;
    const cells = Children.toArray(row.props.children).map(cell => {
      const span = cell.props.colSpan || 1;
      const label = span === 1 ? labels[column] : undefined;
      column += span;
      return cloneElement(cell, {
        'data-column-label': label,
        role: cell.type === 'th' ? 'rowheader' : 'cell',
      });
    });
    return cloneElement(row, { role: 'row' }, cells);
  });
}

// Pass direct <tr> children, as for a native tbody. The mobile sort control
// shares the header buttons' local, page-only and server sort state.
export default function RecordTable({ sort, children, caption, colgroup, footer, className = '', ...props }) {
  const mobile = useAdminMobile();
  // Keep the same React keys across orientation changes so focused controls,
  // input selections and open row actions survive a resize.
  const rows = labelledRows(children, sort.labels);
  return <>
    {mobile && rows?.length > 0 && sort.mobileSort}
    <table {...props} className={'ap-record-table ' + className} role="table">
      {caption}
      {colgroup}
      <thead><tr>{sort.headers}</tr></thead>
      <tbody role="rowgroup">{rows}</tbody>
      {footer && <tfoot role="rowgroup">{labelledRows(footer, sort.labels)}</tfoot>}
    </table>
  </>;
}
