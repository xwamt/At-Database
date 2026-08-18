import { createPinia } from 'pinia';
import { createApp } from 'vue';
import { createBridge, type VsCodeApi } from '../adapters/vscode-bridge';
import SchemaDiffView from '../views/SchemaDiffView.vue';

declare const acquireVsCodeApi: () => VsCodeApi;

const vscode = acquireVsCodeApi();
const bridge = createBridge(vscode);

const app = createApp(SchemaDiffView, {
  vscode,
  bridge,
  panelId: document.body.dataset.panelId ?? '',
  sourceConn: document.body.dataset.srcConn ?? '',
  sourceDb: document.body.dataset.srcDb ?? '',
  targetConn: document.body.dataset.tgtConn ?? '',
  targetDb: document.body.dataset.tgtDb ?? '',
  driver: (document.body.dataset.driver as 'postgresql' | 'mysql') ?? 'mysql'
});

app.use(createPinia());
app.mount('#app');
