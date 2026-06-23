import { defaultKeymap } from '@codemirror/commands';
import { sql } from '@codemirror/lang-sql';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

declare const acquireVsCodeApi: () => { postMessage(m: unknown): void };
const vscode = acquireVsCodeApi();

const editorEl = document.querySelector<HTMLElement>('#editor')!;
const gridEl = document.querySelector<HTMLElement>('#grid')!;
const statusEl = document.querySelector<HTMLElement>('#status')!;
const runBtn = document.querySelector<HTMLButtonElement>('#run')!;

const initialSql = document.body.dataset.initialSql ?? 'SELECT 1';

const view = new EditorView({
  state: EditorState.create({
    doc: initialSql,
    extensions: [
      sql(),
      keymap.of([
        ...defaultKeymap,
        {
          key: 'Mod-Enter',
          run: () => {
            runQuery();
            return true;
          }
        }
      ]),
      EditorView.lineWrapping
    ]
  }),
  parent: editorEl
});

function runQuery(): void {
  const sqlText = view.state.doc.toString();
  statusEl.textContent = 'Running...';
  vscode.postMessage({ type: 'executeQuery', sql: sqlText });
}

runBtn.addEventListener('click', runQuery);

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (msg?.type === 'queryResult') {
    renderGrid(msg.result);
    statusEl.textContent = `${msg.result.rowCount} row(s)${msg.result.truncated ? ' (truncated)' : ''}`;
  }
  if (msg?.type === 'queryError') {
    statusEl.textContent = `Error: ${msg.message}`;
    gridEl.innerHTML = '';
  }
});

function renderGrid(result: { columns: { name: string }[]; rows: Record<string, unknown>[] }): void {
  const headers = result.columns.map((column) => `<th>${escapeHtml(column.name)}</th>`).join('');
  const body = result.rows
    .map(
      (row) =>
        `<tr>${result.columns.map((column) => `<td>${escapeHtml(String(row[column.name] ?? ''))}</td>`).join('')}</tr>`
    )
    .join('');
  gridEl.innerHTML = `<table><thead><tr>${headers}</tr></thead><tbody>${body}</tbody></table>`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
