import { createPinia } from 'pinia';
import { createApp } from 'vue';
import { createBridge, type VsCodeApi } from '../adapters/vscode-bridge';
import SlowQueryView from '../views/SlowQueryView.vue';

declare const acquireVsCodeApi: () => VsCodeApi;

const vscode = acquireVsCodeApi();
const bridge = createBridge(vscode);

const app = createApp(SlowQueryView, {
  vscode,
  bridge,
  panelId: document.body.dataset.panelId ?? '',
  connectionId: document.body.dataset.connectionId ?? '',
  connectionLabel: document.body.dataset.connectionLabel ?? '',
  driver: (document.body.dataset.driver as 'postgresql' | 'mysql') ?? 'mysql'
});

app.use(createPinia());
app.mount('#app');
