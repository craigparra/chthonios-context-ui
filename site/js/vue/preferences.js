import { reactive, watch } from 'vue';
const key = 'chthonios.context.appearance';
let saved;
try { saved = JSON.parse(localStorage.getItem(key)); } catch { /* Storage is optional. */ }
export const appearance = reactive({
  theme: saved?.theme === 'crisp' ? 'crisp' : 'ink',
  mode: ['dark', 'light'].includes(saved?.mode) ? saved.mode : 'system',
});
const system = matchMedia('(prefers-color-scheme: dark)');
function apply() {
  const root = document.documentElement.dataset;
  root.theme = appearance.theme;
  root.mode = appearance.mode === 'system' ? (system.matches ? 'dark' : 'light') : appearance.mode;
}
watch(appearance, () => {
  apply();
  try { localStorage.setItem(key, JSON.stringify(appearance)); } catch { /* Apply in memory. */ }
});
system.addEventListener('change', apply);
apply();
