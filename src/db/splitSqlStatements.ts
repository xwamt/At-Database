/**
 * Dialect-aware SQL statement splitting and masking.
 *
 * This is NOT a full SQL parser -- it only guarantees delimiter correctness
 * (string literals, quoted identifiers, comments and PostgreSQL dollar
 * quoting), which is enough to split on top-level `;` and to hide string /
 * comment content from downstream regex-based analysis.
 */

export type SqlDialect = 'postgresql' | 'mysql';

export interface SqlStatementSlice {
  /** Statement text (without the terminating semicolon), trimmed at both ends. */
  text: string;
  /** Start offset in the original input (after leading whitespace). */
  start: number;
  /** End offset in the original input (exclusive, before the semicolon). */
  end: number;
}

const DOLLAR_TAG_RE = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/;

function maskChar(ch: string): string {
  // Newlines are preserved so masked output keeps the input's line structure.
  return ch === '\n' || ch === '\r' ? ch : ' ';
}

/**
 * Returns a string with the same length as the input where the characters
 * inside comments and string literals are replaced by spaces. Quote
 * delimiters themselves are preserved; comment markers are masked. Offsets
 * are therefore stable between input and output, so regexes can be matched
 * safely on the masked text while slicing the original.
 */
export function maskSqlStringsAndComments(sql: string, dialect: SqlDialect): string {
  const out = sql.split('');
  const n = sql.length;
  let i = 0;

  const consumeQuoted = (quote: string, backslashEscapes: boolean): void => {
    // The opening delimiter stays visible.
    i += 1;
    while (i < n) {
      const c = sql[i];
      if (backslashEscapes && c === '\\' && i + 1 < n) {
        out[i] = maskChar(sql[i]!);
        out[i + 1] = maskChar(sql[i + 1]!);
        i += 2;
        continue;
      }
      if (c === quote) {
        if (sql[i + 1] === quote) {
          // Doubled delimiter escapes itself; both chars are string content.
          out[i] = maskChar(sql[i]!);
          out[i + 1] = maskChar(sql[i + 1]!);
          i += 2;
          continue;
        }
        // Closing delimiter stays visible.
        i += 1;
        return;
      }
      out[i] = maskChar(c!);
      i += 1;
    }
  };

  while (i < n) {
    const ch = sql[i]!;

    if (ch === "'") {
      // MySQL treats backslash as an escape by default; PostgreSQL does not.
      consumeQuoted("'", dialect === 'mysql');
      continue;
    }

    if (ch === '"') {
      // PostgreSQL: quoted identifier ("" escape). MySQL: string literal by
      // default, which also honours backslash escapes.
      consumeQuoted('"', dialect === 'mysql');
      continue;
    }

    if (ch === '`' && dialect === 'mysql') {
      // Backtick-quoted identifier; backslash has no special meaning.
      consumeQuoted('`', false);
      continue;
    }

    if ((ch === '-' && sql[i + 1] === '-') || (ch === '#' && dialect === 'mysql')) {
      while (i < n && sql[i] !== '\n') {
        out[i] = maskChar(sql[i]!);
        i += 1;
      }
      continue;
    }

    if (ch === '/' && sql[i + 1] === '*') {
      // Block comments do not nest (standard behaviour in both dialects);
      // an unterminated comment swallows the rest of the input.
      const close = sql.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      while (i < end) {
        out[i] = maskChar(sql[i]!);
        i += 1;
      }
      continue;
    }

    if (ch === '$' && dialect === 'postgresql') {
      const match = DOLLAR_TAG_RE.exec(sql.slice(i));
      if (match) {
        const tag = match[0];
        const bodyStart = i + tag.length;
        const close = sql.indexOf(tag, bodyStart);
        const bodyEnd = close === -1 ? n : close;
        for (let j = bodyStart; j < bodyEnd; j += 1) {
          out[j] = maskChar(sql[j]!);
        }
        i = close === -1 ? n : close + tag.length;
        continue;
      }
    }

    i += 1;
  }

  return out.join('');
}

/**
 * Splits SQL text into individual statements on top-level semicolons.
 * Semicolons inside strings, comments and dollar-quoted bodies never end a
 * statement. The final statement may omit its semicolon. Slices whose content
 * is only whitespace or comments are dropped. For every returned slice,
 * `sql.slice(start, end) === text`.
 */
export function splitSqlStatements(sql: string, dialect: SqlDialect): SqlStatementSlice[] {
  const masked = maskSqlStringsAndComments(sql, dialect);
  const slices: SqlStatementSlice[] = [];

  let sliceStart = 0;
  for (let i = 0; i <= sql.length; i += 1) {
    const isBoundary = i === sql.length || masked[i] === ';';
    if (!isBoundary) {
      continue;
    }
    let start = sliceStart;
    let end = i;
    while (start < end && /\s/.test(sql[start]!)) {
      start += 1;
    }
    while (end > start && /\s/.test(sql[end - 1]!)) {
      end -= 1;
    }
    // Pure whitespace / pure comment slices carry no executable text.
    if (end > start && masked.slice(start, end).trim().length > 0) {
      slices.push({ text: sql.slice(start, end), start, end });
    }
    sliceStart = i + 1;
  }

  return slices;
}

const WORD_OR_PAREN_RE = /[A-Za-z_][A-Za-z0-9_]*|[()]/g;

/**
 * Returns true when `keyword` appears at parenthesis depth 0 in the masked
 * statement text (case-insensitive). Callers must pass masked text so string
 * and comment content cannot produce false positives.
 */
export function hasTopLevelKeyword(maskedStatement: string, keyword: string): boolean {
  const target = keyword.toLowerCase();
  let depth = 0;
  WORD_OR_PAREN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_OR_PAREN_RE.exec(maskedStatement)) !== null) {
    const token = match[0];
    if (token === '(') {
      depth += 1;
      continue;
    }
    if (token === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && token.toLowerCase() === target) {
      return true;
    }
  }
  return false;
}

const CTE_BODY_KEYWORDS = new Set(['select', 'insert', 'update', 'delete', 'merge', 'values', 'table']);

/**
 * For a masked statement starting with WITH, returns the main-body keyword
 * that follows the CTE definitions at depth 0 (e.g. 'select', 'insert').
 * Returns null when no recognisable body keyword is found.
 */
export function resolveCteBodyKeyword(maskedStatement: string): string | null {
  let depth = 0;
  let sawWith = false;
  WORD_OR_PAREN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_OR_PAREN_RE.exec(maskedStatement)) !== null) {
    const token = match[0];
    if (token === '(') {
      depth += 1;
      continue;
    }
    if (token === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth > 0) {
      continue;
    }
    const lower = token.toLowerCase();
    if (!sawWith) {
      if (lower === 'with') {
        sawWith = true;
      }
      continue;
    }
    if (CTE_BODY_KEYWORDS.has(lower)) {
      return lower;
    }
  }
  return null;
}
