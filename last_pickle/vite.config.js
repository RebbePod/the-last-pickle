import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [{
    name: 'self-hosted-ocr',
    async closeBundle() {
      const base = 'node_modules/tesseract.js-core';
      const output = 'dist/ocr';
      await mkdir(output, { recursive: true });
      const cores = (await readdir(base)).filter(name => name.endsWith('-lstm.wasm.js') || name.endsWith('-lstm.wasm'));
      await Promise.all([
        ...cores.map(name => copyFile(`${base}/${name}`, `${output}/${name}`)),
        copyFile('node_modules/tesseract.js/dist/worker.min.js', `${output}/worker.min.js`),
        copyFile('node_modules/tesseract.js/dist/worker.min.js.LICENSE.txt', `${output}/worker.min.js.LICENSE.txt`),
        copyFile(`${base}/LICENSE`, `${output}/core.LICENSE.txt`),
        copyFile('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', `${output}/eng.traineddata.gz`),
      ]);
    },
  }],
});
