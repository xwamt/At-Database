export interface GridSearchMatch {
  kind: 'cell' | 'column';
  row: number; // -1 for column header matches
  col: number;
}

export interface GridSearchRow {
  columns: string[];
  cells: string[];
}

function containsQuery(value: string, query: string): boolean {
  return value.toLowerCase().includes(query.toLowerCase());
}

export function findGridMatches(rows: GridSearchRow[], query: string): GridSearchMatch[] {
  if (!query) {
    return [];
  }

  const matches: GridSearchMatch[] = [];

  for (let row = 0; row < rows.length; row++) {
    const { cells } = rows[row];
    for (let col = 0; col < cells.length; col++) {
      if (containsQuery(cells[col], query)) {
        matches.push({ kind: 'cell', row, col });
      }
    }
  }

  const columns = rows[0]?.columns ?? [];
  for (let col = 0; col < columns.length; col++) {
    if (containsQuery(columns[col], query)) {
      matches.push({ kind: 'column', row: -1, col });
    }
  }

  return matches;
}

export function findNavigableMatches(rows: GridSearchRow[], query: string): GridSearchMatch[] {
  if (!query) {
    return [];
  }
  return findGridMatches(rows, query).filter(
    (match) =>
      match.kind === 'cell' ||
      containsQuery(rows[0]?.columns[match.col] ?? '', query)
  );
}
