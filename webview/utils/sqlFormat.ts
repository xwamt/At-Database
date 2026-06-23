import { format } from 'sql-formatter';

export function formatSqlText(sql: string): string {
  try {
    return format(sql, {
      language: 'sql',
      keywordCase: 'upper',
      linesBetweenQueries: 1
    });
  } catch {
    return sql;
  }
}
