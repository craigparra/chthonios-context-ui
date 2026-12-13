// Stage pinned browser distributions so the deployed site has no CDN dependency.
import { mkdir, copyFile, readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'site/vendor');
await mkdir(output, { recursive: true });

async function copy(pkg, file, target) {
  await copyFile(path.join(root, 'node_modules', pkg, file), path.join(output, target));
}

for (const name of ['boot-vue', 'boot', 'cdi', 'common', 'logger', 'config']) {
  const pkg = '@alt-javascript/' + name;
  const file = 'alt-javascript-' + name + '-esm.js';
  const source = await readFile(path.join(root, 'node_modules', pkg, 'dist', file), 'utf8');
  const local = source.replaceAll(/https:\/\/cdn\.jsdelivr\.net\/npm\/@alt-javascript\/[\w-]+@3\/dist\/(alt-javascript-[\w-]+\.js)/g, './$1');
  await writeFile(path.join(output, file), local);
}
await copy('vue', 'dist/vue.esm-browser.prod.js', 'vue.js');
await copy('cytoscape', 'dist/cytoscape.esm.min.mjs', 'cytoscape.js');
await copy('marked', 'lib/marked.esm.js', 'marked.js');
await copy('js-yaml', 'dist/js-yaml.mjs', 'js-yaml.mjs');
await copy('dompurify', 'dist/purify.es.mjs', 'purify.js');
await copy('@phosphor-icons/web', 'src/regular/style.css', 'icons.css');
await copy('@phosphor-icons/web', 'src/regular/Phosphor.woff2', 'Phosphor.woff2');
for (const family of ['playfair-display', 'dm-sans', 'source-sans-3']) {
  for (const weight of [400, 600]) {
    const file = family + '-latin-' + weight + '-normal.woff2';
    await copy('@fontsource/' + family, 'files/' + file, file);
  }
}
const packages = JSON.parse(await readFile(path.join(root, 'package.json'))).dependencies;
await mkdir(path.join(output, 'licenses'), { recursive: true });
for (const pkg of Object.keys(packages)) {
  const files = await readdir(path.join(root, 'node_modules', pkg));
  for (const file of files.filter(name => /^(licen[sc]e|ofl)(\.|$)/i.test(name))) {
    await copy(pkg, file, 'licenses/' + pkg.replace('/', '-') + '-' + file);
  }
}
