import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { createBridge, type VsCodeApi } from '../adapters/vscode-bridge';
import App from '../views/ConnectionForm.vue';

declare const acquireVsCodeApi: () => VsCodeApi;

const vscode = acquireVsCodeApi();
const bridge = createBridge(vscode);
const initialConnection = document.body.dataset.initialConnection
  ? (JSON.parse(decodeURIComponent(document.body.dataset.initialConnection)) as Record<string, unknown>)
  : null;

createApp(App, { vscode, bridge, initial: initialConnection }).use(createPinia()).mount('#app');
