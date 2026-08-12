import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { createBridge, type VsCodeApi } from '../adapters/vscode-bridge';
import App from '../views/TableDataView.vue';

declare const acquireVsCodeApi: () => VsCodeApi;

const vscode = acquireVsCodeApi();
const bridge = createBridge(vscode);
const panelId = document.body.dataset.panelId ?? '';
const tableName = document.body.dataset.tableName ?? '';
const database = document.body.dataset.database ?? '';
const schema = document.body.dataset.schema ?? '';
const driver = document.body.dataset.driver ?? 'postgresql';
const connectionLabel = document.body.dataset.connectionLabel ?? '';

createApp(App, {
  vscode,
  bridge,
  panelId,
  tableName,
  database,
  schema,
  driver,
  connectionLabel,
  columnCount: 0
})
  .use(createPinia())
  .mount('#app');
