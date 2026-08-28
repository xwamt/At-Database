/**
 * Prefix whitelist for the read-only MCP tools (`db_query`, `db_explain_query`).
 *
 * `WITH` is allowed even though PostgreSQL permits data-modifying CTEs;
 * the connection account's own privileges remain the final line of defense,
 * which the tool descriptions state explicitly.
 */
const READ_ONLY_PREFIXES = /^(select|with|explain|show)\b/i;

/** Strips leading `--` line comments and `/* ... *\/` block comments. */
const LEADING_COMMENTS = /^\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)*/;

export function isReadOnlyStatement(sql: string): boolean {
  const stripped = sql.replace(LEADING_COMMENTS, '').trimStart();
  return READ_ONLY_PREFIXES.test(stripped);
}
