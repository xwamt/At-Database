const DEFAULT_LIMIT = 1000;

/**
 * Matches statements this guard already wrapped, so re-running the guard on
 * its own output (e.g. paginated SQL passed back through executeQuery) does
 * not stack another subquery on every call.
 */
const ALREADY_WRAPPED_RE = /^select\s+\*\s+from\s*\([\s\S]+\)\s+as\s+atdb_limited\s+limit\s+\d+\s*$/i;

/**
 * Caps result sets by wrapping the statement in a limited subquery instead of
 * appending `LIMIT`. Wrapping also covers CTEs (`WITH ... SELECT`) and avoids
 * being fooled by a `LIMIT` that only applies to an inner subquery.
 */
export function ensureSelectLimit(sql: string, limit = DEFAULT_LIMIT): string {
  const trimmed = sql.trim().replace(/;+\s*$/, '');
  if (!/^(select|with)\b/i.test(trimmed)) {
    return trimmed;
  }
  if (ALREADY_WRAPPED_RE.test(trimmed)) {
    return trimmed;
  }
  return `SELECT * FROM (${trimmed}) AS atdb_limited LIMIT ${limit}`;
}
