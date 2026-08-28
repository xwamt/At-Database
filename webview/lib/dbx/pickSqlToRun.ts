/**
 * Selection-priority execution (TASK-SQL-02): a non-empty selection runs
 * instead of the whole document; an empty or whitespace-only selection falls
 * back to the full text.
 */
export function pickSqlToRun(fullText: string, selectionText: string): string {
  if (selectionText.trim().length === 0) {
    return fullText;
  }
  return selectionText;
}
