const collator = new Intl.Collator('en-ZA', { numeric: true, sensitivity: 'base' });

function missing(value) {
  return value == null || (typeof value === 'number' && !Number.isFinite(value))
    || (typeof value === 'string' && !value.trim());
}

function compare(left, right, direction) {
  if (missing(left) || missing(right)) return Number(missing(left)) - Number(missing(right));
  if (Array.isArray(left) && Array.isArray(right)) {
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const result = compare(left[i], right[i], direction);
      if (result) return result;
    }
    return 0;
  }
  return direction * (typeof left === 'number' && typeof right === 'number'
    ? left - right : collator.compare(left, right));
}

// Compute each key once. Stable ties preserve the screen's default ordering,
// and the original array (including any saved seeding order) is never mutated.
export function orderRows(rows, accessor, direction) {
  if (!accessor || rows.length < 2) return rows;
  return rows.map((row, index) => ({
    row, value: typeof accessor === 'function' ? accessor(row, index) : row[accessor],
  })).sort((a, b) => compare(a.value, b.value, direction)).map(item => item.row);
}
