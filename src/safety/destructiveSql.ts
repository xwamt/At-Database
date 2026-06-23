export interface SqlSafetyAnalysis {
  dangerous: boolean;
  reason?: string;
}

const TRAILING_SEMICOLONS = /;+\s*$/g;
const HAS_WHERE = /\bwhere\b/i;

export function analyzeSqlSafety(sql: string): SqlSafetyAnalysis {
  const trimmed = sql.trim().replace(TRAILING_SEMICOLONS, '');
  if (!trimmed) {
    return { dangerous: false };
  }

  if (/\bdrop\b/i.test(trimmed)) {
    return { dangerous: true, reason: 'DROP statement' };
  }

  if (/\btruncate\b/i.test(trimmed)) {
    return { dangerous: true, reason: 'TRUNCATE statement' };
  }

  if (/\bdelete\b/i.test(trimmed) && !HAS_WHERE.test(trimmed)) {
    return { dangerous: true, reason: 'DELETE without WHERE' };
  }

  if (/\bupdate\b/i.test(trimmed) && !HAS_WHERE.test(trimmed)) {
    return { dangerous: true, reason: 'UPDATE without WHERE' };
  }

  return { dangerous: false };
}
