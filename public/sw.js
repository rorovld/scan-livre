// Service worker : isolation multi-origine (GitHub Pages ne permet pas de régler les en-têtes) et hors-ligne.
// vite.config.ts remplit ces trois lignes à la construction.
const VERSION = 'dev'; // empreinte de l'app
const VERSION_OUTILS = 'dev'; // empreinte des bibliothèques (moteur de calcul, OCR)
const FICHIERS = []; // fichiers de l'app, gardés dès l'installation
const PREFIXE = 'scan-livre-sw-';
const CACHE = `${PREFIXE}app-${VERSION}`;
const CACHE_OUTILS = `${PREFIXE}outils-${VERSION_OUTILS}`;
const BASE = new URL(self.registration.scope).pathname;

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(['./', 'manifest.webmanifest', ...FICHIERS])),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      // Uniquement nos caches : « flattener-models-v1 » appartient au moteur.
      .then((noms) =>
        Promise.all(
          noms.filter((n) => n.startsWith(PREFIXE) && n !== CACHE && n !== CACHE_OUTILS).map((n) => caches.delete(n)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isoler(reponse) {
  if (reponse.status === 0) return reponse;
  const headers = new Headers(reponse.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  const sansCorps = [101, 204, 205, 304].includes(reponse.status);
  return new Response(sansCorps ? null : reponse.body, {
    status: reponse.status,
    statusText: reponse.statusText,
    headers,
  });
}

function garder(evenement, cache, requete, reponse) {
  if (reponse.status !== 200) return;
  // Un stockage plein ne doit pas casser la réponse.
  evenement.waitUntil(cache.put(requete, reponse.clone()).catch(() => {}));
}

async function reseauDabord(e) {
  const cache = await caches.open(CACHE);
  try {
    const reponse = await fetch(e.request);
    garder(e, cache, e.request, reponse);
    return reponse;
  } catch (erreur) {
    const navigation = e.request.mode === 'navigate';
    const copie =
      (await cache.match(e.request, { ignoreVary: true, ignoreSearch: navigation })) ||
      (navigation && (await cache.match('./', { ignoreVary: true })));
    if (copie) return copie;
    throw erreur;
  }
}

async function cacheDabord(e, nom) {
  const cache = await caches.open(nom);
  const copie = await cache.match(e.request, { ignoreVary: true });
  if (copie) return copie;
  const reponse = await fetch(e.request);
  garder(e, cache, e.request, reponse);
  return reponse;
}

self.addEventListener('fetch', (e) => {
  const requete = e.request;
  const url = new URL(requete.url);
  if (requete.method !== 'GET' || url.origin !== self.location.origin) return;
  if (requete.cache === 'only-if-cached' && requete.mode !== 'same-origin') return;

  const chemin = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length) : null;
  let reponse;
  // Ni les requêtes partielles ni les modèles .onnx (déjà mis en cache par le moteur).
  if (chemin === null || requete.headers.has('range') || chemin.endsWith('.onnx'))
    reponse = fetch(requete);
  else if (
    requete.mode === 'navigate' ||
    chemin === 'manifest.webmanifest' ||
    chemin === 'models/manifest.json'
  )
    reponse = reseauDabord(e);
  else if (/^(assets|icones)\//.test(chemin)) reponse = cacheDabord(e, CACHE);
  else if (/^(runtime|ocr)\//.test(chemin)) reponse = cacheDabord(e, CACHE_OUTILS);
  else reponse = fetch(requete);
  e.respondWith(reponse.then(isoler));
});
