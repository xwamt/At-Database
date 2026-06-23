import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { createBridge, type VsCodeApi } from '../adapters/vscode-bridge';
import App from '../views/QueryWorkspace.vue';

declare const acquireVsCodeApi: () => VsCodeApi;

const vscode = acquireVsCodeApi();
const bridge = createBridge(vscode);
const persisted = bridge.getState<{ sql?: string; history?: string[] }>();
const panelId = document.body.dataset.panelId ?? '';
const initialSql = persisted?.sql ?? document.body.dataset.initialSql ?? 'SELECT 1';

createApp(App, { vscode, bridge, panelId, initialSql, history: persisted?.history ?? [] })
  .use(createPinia())
  .mount('#app');
