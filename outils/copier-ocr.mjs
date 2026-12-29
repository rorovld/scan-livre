// Copie dans public/ocr/ tout ce que tesseract.js charge à l'exécution (même origine, sans CDN).
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const racine = fileURLToPath(new URL('..', import.meta.url));
const modules = `${racine}node_modules/`;
const dest = `${racine}public/ocr/`;
mkdirSync(dest, { recursive: true });

const copier = (source, nom) => copyFileSync(modules + source, dest + nom);

copier('tesseract.js/dist/worker.min.js', 'worker.min.js');
// Les .wasm.js contiennent le wasm ; getCore.js en demande un seul, selon le processeur.
for (const v of ['relaxedsimd-lstm', 'simd-lstm', 'lstm']) {
  copier(`tesseract.js-core/tesseract-core-${v}.wasm.js`, `tesseract-core-${v}.wasm.js`);
}
for (const l of ['fra', 'eng', 'spa', 'deu']) {
  copier(`@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`, `${l}.traineddata.gz`);
}
console.log('OCR copié dans public/ocr/');
