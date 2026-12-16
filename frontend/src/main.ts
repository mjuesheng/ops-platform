import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import { router } from './app/router';
import './shell.css';

const app = createApp(App);
app.use(createPinia()).use(router);
void router.isReady().then(() => app.mount('#app'));
