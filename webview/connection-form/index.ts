declare const acquireVsCodeApi: () => { postMessage(m: unknown): void };
const vscode = acquireVsCodeApi();

const form = document.querySelector<HTMLFormElement>('#form');
const testBtn = document.querySelector<HTMLButtonElement>('#test');
const testStatus = document.querySelector<HTMLElement>('#test-status');

function payloadFromForm(): Record<string, unknown> {
  const data = new FormData(form!);
  return {
    label: data.get('label'),
    host: data.get('host'),
    port: Number(data.get('port')),
    database: data.get('database'),
    username: data.get('username'),
    password: data.get('password'),
    ssl: (form?.querySelector<HTMLInputElement>('[name=ssl]'))?.checked ?? false
  };
}

form?.addEventListener('submit', (e) => {
  e.preventDefault();
  vscode.postMessage({ type: 'submit', payload: payloadFromForm() });
});

testBtn?.addEventListener('click', () => {
  vscode.postMessage({ type: 'testConnection', payload: payloadFromForm() });
});

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.type === 'testResult' && testStatus) {
    testStatus.textContent = message.ok ? `✓ ${message.message}` : `✗ ${message.message}`;
  }
});
