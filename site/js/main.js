import { createApp } from 'vue';
import { vueStarter } from '@alt-javascript/boot-vue';
import contexts from './config/contexts.js';
import { bootConfig } from './config/config.js';
import App from './vue/App.js';

try {
  await vueStarter({ createApp, contexts: [contexts], config: bootConfig, rootComponent: App });
} catch (error) {
  document.querySelector('#startup').hidden = false;
  document.querySelector('#startup p').textContent = error.message;
}
