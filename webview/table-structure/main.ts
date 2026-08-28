import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { createBridge, type VsCodeApi } from '../adapters/vscode-bridge';
import App from '../views/TableStructure.vue';

declare const acquireVsCodeApi: () => VsCodeApi;

const vscode = acquireVsCodeApi();
const bridge = createBridge(vscode);
const panelId = document.body.dataset.panelId ?? '';
const target = document.body.dataset.target
  ? (JSON.parse(decodeURIComponent(document.body.dataset.target)) as {
      database?: string;
      table?: string;
      schema?: string;
      driver?: string;
      connectionLabel?: string;
    })
  : {};

createApp(App, {
  vscode,
  bridge,
  panelId,
  database: target.database ?? '',
  table: target.table ?? '',
  schema: target.schema ?? undefined,
  driver: target.driver ?? '',
  connectionLabel: target.connectionLabel ?? ''
})
  .use(createPinia())
  .mount('#app');
