import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Le moteur de calcul est servi par le site lui-même : aucun service extérieur.
const runtime = resolve('node_modules/onnxruntime-web/dist');
const fichiers = ['ort-wasm-simd-threaded.asyncify.wasm', 'ort-wasm-simd-threaded.asyncify.mjs'];
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  base: './',
  server: { headers: isolation },
  resolve: {
    conditions: ['onnxruntime-web-use-extern-wasm', 'module', 'browser', 'development|production'],
  },
  worker: { format: 'es' },
  plugins: [
    {
      name: 'moteur-local',
      configureServer(serveur) {
        serveur.middlewares.use('/runtime', (req, res, suite) => {
          const nom = req.url?.split('?')[0]?.slice(1);
          if (!nom || !fichiers.includes(nom)) return suite();
          res.setHeader(
            'Content-Type',
            nom.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
          );
          createReadStream(resolve(runtime, nom)).pipe(res);
        });
      },
      closeBundle() {
        mkdirSync('dist/runtime', { recursive: true });
        for (const nom of fichiers) copyFileSync(resolve(runtime, nom), `dist/runtime/${nom}`);
        for (const nom of ['LICENSE', 'NOTICE']) copyFileSync(nom, `dist/${nom}`);
        // Le service worker connaît les fichiers de l'app et change avec eux.
        const assets = readdirSync('dist/assets').map((f) => `assets/${f}`);
        const empreinte = (...contenus: (string | Buffer)[]) => {
          const h = createHash('sha256');
          for (const c of contenus) h.update(c);
          return h.digest('hex').slice(0, 12);
        };
        const sw = readFileSync('dist/sw.js', 'utf8')
          .replace("VERSION = 'dev'", `VERSION = '${empreinte(readFileSync('dist/index.html'), ...assets)}'`)
          .replace(
            "VERSION_OUTILS = 'dev'",
            `VERSION_OUTILS = '${empreinte(readFileSync('package-lock.json'))}'`,
          )
          .replace('FICHIERS = []', `FICHIERS = ${JSON.stringify(assets)}`);
        if (/= 'dev'|= \[\]/.test(sw)) throw new Error('sw.js : version ou liste non remplie');
        writeFileSync('dist/sw.js', sw);
      },
    },
  ],
});
