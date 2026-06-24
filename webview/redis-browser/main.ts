import { createApp } from 'vue';
import './index.css';

const panelId = document.body.dataset.panelId ?? '';
const connectionId = document.body.dataset.connectionId ?? '';
const connectionLabel = document.body.dataset.connectionLabel ?? '';
const initialKey = document.body.dataset.initialKey ?? '';

createApp({
  template: `
    <div class="redis-browser-shell">
      <p class="redis-browser-shell__title">Redis: {{ connectionLabel }}</p>
      <p v-if="initialKey" class="redis-browser-shell__hint">Selected key: {{ initialKey }}</p>
    </div>
  `,
  setup() {
    return { panelId, connectionId, connectionLabel, initialKey };
  }
}).mount('#app');
