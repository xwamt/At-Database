const DEFAULT_LIMIT = 1000;

export function ensureSelectLimit(sql: string, limit = DEFAULT_LIMIT): string {
  const trimmed = sql.trim().replace(/;+\s*$/, '');
  if (!/^select\b/i.test(trimmed)) {
    return trimmed;
  }
  if (/\blimit\s+\d+/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed} LIMIT ${limit}`;
}
