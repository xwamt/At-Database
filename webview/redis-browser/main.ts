import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { createBridge, type VsCodeApi } from '../adapters/vscode-bridge';
import App from '../views/RedisBrowser.vue';
import './index.css';

declare const acquireVsCodeApi: () => VsCodeApi;

const vscode = acquireVsCodeApi();
const bridge = createBridge(vscode);
const panelId = document.body.dataset.panelId ?? '';
const connectionId = document.body.dataset.connectionId ?? '';
const connectionLabel = document.body.dataset.connectionLabel ?? '';
const initialKey = document.body.dataset.initialKey ?? '';

createApp(App, {
  vscode,
  bridge,
  panelId,
  connectionId,
  connectionLabel,
  initialKey: initialKey || undefined
})
  .use(createPinia())
  .mount('#app');
