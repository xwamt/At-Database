import {
  maskSqlStringsAndComments,
  resolveCteBodyKeyword,
  splitSqlStatements,
  type SqlDialect
} from './splitSqlStatements';

const DEFAULT_LIMIT = 1000;

/**
 * Matches statements this guard already wrapped, so re-running the guard on
 * its own output (e.g. paginated SQL passed back through executeQuery) does
 * not stack another subquery on every call.
 */
const ALREADY_WRAPPED_RE = /^select\s+\*\s+from\s*\([\s\S]+\)\s+as\s+atdb_limited\s+limit\s+\d+\s*$/i;

function stripTrailingSemicolons(sql: string): string {
  return sql.trim().replace(/;+\s*$/, '');
}

/**
 * Caps the result set of a single statement by wrapping it in a limited
 * subquery. Wrapping (instead of appending `LIMIT`) also covers CTEs
 * (`WITH ... SELECT`) and avoids being fooled by a `LIMIT` that only applies
 * to an inner subquery. Idempotent: an already wrapped statement is returned
 * unchanged. Non-SELECT statements -- including PostgreSQL writable CTEs like
 * `WITH ... INSERT/UPDATE/DELETE`, which cannot live inside a FROM subquery --
 * are returned as-is.
 */
export function ensureStatementLimit(
  statement: string,
  dialect: SqlDialect,
  limit = DEFAULT_LIMIT
): string {
  return guardSingleStatement(statement, dialect, limit);
}

/**
 * Caps SELECT result sets.
 *
 * With a dialect, the text is first split with {@link splitSqlStatements} and
 * each statement is wrapped individually; the guarded statements are joined
 * back with `;\n`. Multi-statement text is NEVER wrapped into one subquery --
 * `SELECT * FROM (stmt1; stmt2) sub LIMIT n` would be broken SQL.
 *
 * Legacy callers (PgClient / MysqlClient / MCP bridge) still invoke this with
 * `(sql)` or `(sql, limit)`; that path treats the input as a single statement
 * exactly like before, because those call sites cannot pass a dialect and in
 * the product flow they only ever receive one statement at a time.
 */
export function ensureSelectLimit(
  sql: string,
  dialectOrLimit?: SqlDialect | number,
  limit?: number
): string {
  if (typeof dialectOrLimit === 'string') {
    const dialect = dialectOrLimit;
    const cap = limit ?? DEFAULT_LIMIT;
    const statements = splitSqlStatements(sql, dialect);
    if (statements.length === 0) {
      return stripTrailingSemicolons(sql);
    }
    return statements
      .map((slice) => guardSingleStatement(slice.text, dialect, cap))
      .join(';\n');
  }
  const cap = dialectOrLimit ?? DEFAULT_LIMIT;
  return guardSingleStatement(sql, 'postgresql', cap);
}

function guardSingleStatement(statement: string, dialect: SqlDialect, limit: number): string {
  const trimmed = stripTrailingSemicolons(statement);
  if (!/^(select|with)\b/i.test(trimmed)) {
    return trimmed;
  }
  if (ALREADY_WRAPPED_RE.test(trimmed)) {
    return trimmed;
  }
  if (/^with\b/i.test(trimmed)) {
    const body = resolveCteBodyKeyword(maskSqlStringsAndComments(trimmed, dialect));
    if (body !== 'select') {
      // Writable CTEs (or unparseable WITH statements) must not be wrapped.
      return trimmed;
    }
  }
  // A trailing line comment would swallow the closing parenthesis; terminate
  // it with a newline before closing the wrapper in that case.
  const close = statementEndsInsideCommentOrString(trimmed, dialect) ? '\n)' : ')';
  return `SELECT * FROM (${trimmed}${close} AS atdb_limited LIMIT ${limit}`;
}

function statementEndsInsideCommentOrString(statement: string, dialect: SqlDialect): boolean {
  // Probe: a char appended after the statement stays unmasked only when the
  // scanner ends in the normal state.
  return !maskSqlStringsAndComments(`${statement} x`, dialect).endsWith(' x');
}
