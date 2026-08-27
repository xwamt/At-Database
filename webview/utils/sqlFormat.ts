// Import formatDialect + a single dialect instead of `format`, so the other
// ~20 dialect grammars (~279KB) can be tree-shaken out of the webview bundles.
import { formatDialect, sql } from 'sql-formatter';

export function formatSqlText(sqlText: string): string {
  try {
    return formatDialect(sqlText, {
      dialect: sql,
      keywordCase: 'upper',
      linesBetweenQueries: 1
    });
  } catch {
    return sqlText;
  }
}
