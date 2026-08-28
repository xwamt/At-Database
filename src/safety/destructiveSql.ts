import {
  hasTopLevelKeyword,
  maskSqlStringsAndComments,
  resolveCteBodyKeyword,
  splitSqlStatements,
  type SqlDialect
} from '../db/splitSqlStatements';

export interface SqlSafetyFinding {
  statementIndex: number;
  /** Offending statement text (trimmed, truncated to 500 chars). */
  statement: string;
  /** e.g. 'DROP statement' / 'ALTER ... DROP' / 'DELETE without WHERE' */
  reason: string;
}

export interface SqlSafetyAnalysis {
  dangerous: boolean;
  findings: SqlSafetyFinding[];
  /** Backwards compatibility for old consumers: reason of the first finding. */
  reason?: string;
}

const MAX_FINDING_STATEMENT_LENGTH = 500;

/**
 * Detects destructive statements. The input is split into individual
 * statements and every regex is matched against masked text only (string
 * literals and comments blanked out), so `SELECT 'drop table x'` or
 * `-- delete all` can no longer produce false positives.
 */
export function analyzeSqlSafety(sql: string, dialect: SqlDialect = 'postgresql'): SqlSafetyAnalysis {
  const findings: SqlSafetyFinding[] = [];
  const statements = splitSqlStatements(sql, dialect);

  statements.forEach((slice, index) => {
    const masked = maskSqlStringsAndComments(slice.text, dialect);
    const reason = classifyStatement(masked);
    if (reason) {
      findings.push({
        statementIndex: index,
        statement: truncateStatement(slice.text.trim()),
        reason
      });
    }
  });

  if (findings.length === 0) {
    return { dangerous: false, findings: [] };
  }
  return { dangerous: true, findings, reason: findings[0]!.reason };
}

function classifyStatement(masked: string): string | undefined {
  if (/^\s*drop\b/i.test(masked)) {
    return 'DROP statement';
  }
  if (/^\s*truncate\b/i.test(masked)) {
    return 'TRUNCATE statement';
  }
  if (/^\s*alter\b/i.test(masked) && /\bdrop\b/i.test(masked)) {
    return 'ALTER ... DROP';
  }
  if (/^\s*delete\b/i.test(masked) && !hasTopLevelKeyword(masked, 'where')) {
    return 'DELETE without WHERE';
  }
  if (/^\s*update\b/i.test(masked) && !hasTopLevelKeyword(masked, 'where')) {
    return 'UPDATE without WHERE';
  }
  if (/^\s*with\b/i.test(masked)) {
    const body = resolveCteBodyKeyword(masked);
    if ((body === 'delete' || body === 'update') && !hasTopLevelKeyword(masked, 'where')) {
      return body === 'delete' ? 'DELETE without WHERE' : 'UPDATE without WHERE';
    }
  }
  return undefined;
}

function truncateStatement(statement: string): string {
  return statement.length > MAX_FINDING_STATEMENT_LENGTH
    ? `${statement.slice(0, MAX_FINDING_STATEMENT_LENGTH)}…`
    : statement;
}
