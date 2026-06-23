import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from '../views/TableStructureShell.vue';

createApp(App).use(createPinia()).mount('#app');
