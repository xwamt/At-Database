import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from '../views/QueryWorkspaceShell.vue';

createApp(App).use(createPinia()).mount('#app');
