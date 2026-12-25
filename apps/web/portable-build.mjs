import { readerPolicy } from '../server/web-assets.ts';
import { build } from 'esbuild';
import { build as buildVite } from 'vite';
import vue from '@vitejs/plugin-vue';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import manifest from '../../package.json' with { type: 'json' };

const base = resolve('apps/web'),
  src = resolve(base, 'src');
const notices = [
  ['GEN CryptoTracer', 'LICENSE'],
  ['gen-vue', 'vendor/gen-vue/LICENSE'],
  ['Instrument Sans', 'apps/web/public/fonts/Instrument-Sans-OFL.txt'],
  ['IBM Plex Mono', 'apps/web/public/fonts/IBM-Plex-Mono-OFL.txt'],
  ['DM Sans', 'node_modules/@ogen-technologies/gen-vue/dist/assets/fonts/dm-sans/LICENSE'],
  ['Manrope', 'node_modules/@ogen-technologies/gen-vue/dist/assets/fonts/manrope/LICENSE'],
  ['@noble/hashes', 'node_modules/@noble/hashes/LICENSE'],
  ['@sqlite.org/sqlite-wasm', 'vendor/sqlite-wasm/LICENSE-Apache-2.0'],
];
const options = {
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  write: false,
  minify: true,
  legalComments: 'inline',
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': '"file:///atlas.js"' },
};
const [ui, reader, layout, wasm, licenseTexts, favicon] = await Promise.all([
  buildVite({
    configFile: false,
    root: base,
    publicDir: false,
    plugins: [vue()],
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      target: 'es2022',
      minify: 'esbuild',
      license: { fileName: 'dependency-licenses.md' },
      lib: {
        entry: resolve(src, 'portable/main.ts'),
        name: 'CryptoTracerReader',
        formats: ['iife'],
      },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  }),
  build({
    ...options,
    entryPoints: [resolve(src, 'portable/reader.worker.ts')],
    outfile: 'read.js',
  }),
  build({ ...options, entryPoints: [resolve(src, 'map/layout.worker.ts')], outfile: 'layout.js' }),
  readFile(fileURLToPath(import.meta.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm'))),
  Promise.all(notices.map(async ([name, path]) => name + '\n\n' + await readFile(path, 'utf8'))),
  readFile(resolve(base, 'public/favicon.png'), 'base64'),
]);
const script = (id, js) =>
  '<script id="' +
  id +
  '" type="application/octet-stream">' +
  js.replace(/<\/script/gi, '<\\/script') +
  '</script>';
const output = (Array.isArray(ui) ? ui[0] : ui).output;
const uiJs = output.find((asset) => asset.type === 'chunk').code;
const css = output.find(
  (asset) => asset.type === 'asset' && asset.fileName.endsWith('.css'),
).source;
const dependencyLicenses = output.find(asset => asset.fileName === 'dependency-licenses.md').source;
const licenses = [...licenseTexts, dependencyLicenses].join('\n\n');
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  `<meta name="generator" content="GEN CryptoTracer v${manifest.version}">` +
  "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta http-equiv=\"Content-Security-Policy\" content=\"" + readerPolicy + "\"><title>CryptoTracer · Shared case</title><style>" +
  css +
  `</style><link rel="icon" sizes="48x48" type="image/png" href="data:image/png;base64,${favicon}"></head><body><div id="root" class="uix-theme" data-design="ogen" data-theme="dark" data-appearance="0"></div>` +
  script('archive-meta', '@@TRACER_META@@') +
  script('archive-data', '@@TRACER_DATA@@') +
  script('archive-wasm', wasm.toString('base64')) +
  script('archive-worker', reader.outputFiles[0].text) +
  script('archive-layout', layout.outputFiles[0].text) +
  script('license-notices', licenses) +
  '<script>' +
  uiJs.replace(/<\/script/gi, '<\\/script') +
  '</script></body></html>';
await mkdir('dist/web', { recursive: true });
await Promise.all([
  writeFile('dist/web/portable.html', html),
  writeFile('dist/web/LICENSES.txt', licenses),
]);
