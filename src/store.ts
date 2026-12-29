/** Stockage du téléphone (IndexedDB). Chaque photo est écrite avant tout calcul. */
import { numeroter, trier, type Place } from './ordre';
import type { Cote, Livre, Page, Reglages, Texte } from './types';

const NOM = 'scan-livre';
type Magasin = 'livres' | 'pages' | 'photos' | 'images' | 'vignettes' | 'textes';
const TOUS: Magasin[] = ['livres', 'pages', 'photos', 'images', 'vignettes', 'textes'];

let base: Promise<IDBDatabase> | undefined;

function ouvrir(): Promise<IDBDatabase> {
  base ??= new Promise<IDBDatabase>((oui, non) => {
    const demande = indexedDB.open(NOM, 1);
    demande.onupgradeneeded = () => {
      const db = demande.result;
      db.createObjectStore('livres', { keyPath: 'id' });
      const pages = db.createObjectStore('pages', { keyPath: 'id' });
      pages.createIndex('livreId', 'livreId');
      pages.createIndex('etat', 'etat');
      for (const nom of ['photos', 'images', 'vignettes', 'textes']) db.createObjectStore(nom);
    };
    demande.onsuccess = () => {
      demande.result.onversionchange = () => demande.result.close();
      oui(demande.result);
    };
    demande.onerror = () => non(demande.error);
  }).catch((erreur) => {
    base = undefined;
    throw erreur;
  });
  return base;
}

const attendre = <T>(demande: IDBRequest<T>) =>
  new Promise<T>((oui, non) => {
    demande.onsuccess = () => oui(demande.result);
    demande.onerror = () => non(demande.error);
  });

/** Exécute ``action`` dans une transaction et attend qu'elle soit écrite. */
async function transaction<T>(
  magasins: Magasin[],
  mode: 'readonly' | 'readwrite',
  action: (lire: (nom: Magasin) => IDBObjectStore) => Promise<T>,
): Promise<T> {
  const db = await ouvrir();
  const tx = db.transaction(magasins, mode, { durability: 'strict' });
  const fini = new Promise<void>((oui, non) => {
    tx.oncomplete = () => oui();
    tx.onabort = () => non(tx.error ?? new Error('Écriture annulée'));
    tx.onerror = () => {};
  });
  fini.catch(() => {});
  try {
    const resultat = await action((nom) => tx.objectStore(nom));
    await fini;
    return resultat;
  } catch (erreur) {
    try {
      tx.abort();
    } catch {
      /* Déjà terminée. */
    }
    throw erreur;
  }
}

export const nouvelId = () => crypto.randomUUID();

export const REGLAGES: Reglages = {
  couleur: 'propre',
  double: false,
  auto: false,
  retirerDoigts: false,
  ocr: true,
  langues: ['fra'],
};

// ---- Livres

export const livres = () =>
  transaction(['livres'], 'readonly', async (m) =>
    ((await attendre(m('livres').getAll())) as Livre[]).sort((a, b) => b.modifieLe - a.modifieLe),
  );

export const livre = (id: string) =>
  transaction(['livres'], 'readonly', (m) =>
    attendre(m('livres').get(id) as IDBRequest<Livre | undefined>),
  );

export async function creerLivre(titre: string, reglages: Reglages = REGLAGES): Promise<Livre> {
  const maintenant = Date.now();
  const neuf: Livre = {
    id: nouvelId(),
    titre,
    creeLe: maintenant,
    modifieLe: maintenant,
    reglages: { ...reglages },
  };
  await transaction(['livres'], 'readwrite', (m) => attendre(m('livres').put(neuf)));
  return neuf;
}

export const modifierLivre = (id: string, titre?: string, reglages?: Partial<Reglages>) =>
  transaction(['livres'], 'readwrite', async (m) => {
    const l = (await attendre(m('livres').get(id))) as Livre | undefined;
    if (!l) return undefined;
    const neuf = {
      ...l,
      titre: titre ?? l.titre,
      reglages: { ...l.reglages, ...reglages },
      modifieLe: Date.now(),
    };
    await attendre(m('livres').put(neuf));
    return neuf;
  });

export const supprimerLivre = (id: string) =>
  transaction(TOUS, 'readwrite', async (m) => {
    const pages = (await attendre(m('pages').index('livreId').getAll(id))) as Page[];
    for (const p of pages) {
      m('pages').delete(p.id);
      m('photos').delete(p.photoId);
      m('images').delete(p.id);
      m('vignettes').delete(p.id);
      m('textes').delete(p.id);
    }
    m('livres').delete(id);
  });

// ---- Pages

export const pagesDe = (livreId: string) =>
  transaction(['pages'], 'readonly', async (m) =>
    trier((await attendre(m('pages').index('livreId').getAll(livreId))) as Page[]),
  );

export const page = (id: string) =>
  transaction(['pages'], 'readonly', (m) =>
    attendre(m('pages').get(id) as IDBRequest<Page | undefined>),
  );

export const pagesEnAttente = () =>
  transaction(['pages'], 'readonly', async (m) =>
    trier((await attendre(m('pages').index('etat').getAll('attente'))) as Page[]),
  );

/** Écrit la photo et crée ses pages (une, ou deux en double page) dans une seule transaction. */
export const ajouterPhoto = (livreId: string, photo: Blob, cotes: Cote[], place: Place) =>
  transaction(['livres', 'pages', 'photos'], 'readwrite', async (m) => {
    const l = (await attendre(m('livres').get(livreId))) as Livre | undefined;
    if (!l) throw new Error('Ce livre n’existe plus.');
    const existantes = (await attendre(m('pages').index('livreId').getAll(livreId))) as Page[];
    const { ordres, renumerotees } = numeroter(existantes, place, cotes.length);
    if (renumerotees)
      for (const p of existantes) m('pages').put({ ...p, ordre: renumerotees.get(p.id)! });
    const photoId = nouvelId();
    m('photos').put(photo, photoId);
    const neuves = cotes.map(
      (cote, k): Page => ({
        id: nouvelId(),
        livreId,
        ordre: ordres[k],
        photoId,
        cote,
        etat: 'attente',
        tour: 0,
        essais: 0,
        version: 1,
      }),
    );
    for (const p of neuves) m('pages').put(p);
    m('livres').put({ ...l, modifieLe: Date.now() });
    return neuves;
  });

/** Supprime la photo ``photoId`` si aucune page du livre ne l'utilise encore. */
async function oublierPhoto(m: (nom: Magasin) => IDBObjectStore, livreId: string, photoId: string) {
  const restantes = (await attendre(m('pages').index('livreId').getAll(livreId))) as Page[];
  if (!restantes.some((p) => p.photoId === photoId)) m('photos').delete(photoId);
}

/** Remplace la photo d'une page. La page garde sa place. */
export const remplacerPhoto = (id: string, photo: Blob) =>
  transaction(['pages', 'photos'], 'readwrite', async (m) => {
    const p = (await attendre(m('pages').get(id))) as Page | undefined;
    if (!p) return undefined;
    const photoId = nouvelId();
    m('photos').put(photo, photoId);
    const neuve = remiseEnAttente({ ...p, photoId, cote: 'seule', coins: undefined, tour: 0 });
    await attendre(m('pages').put(neuve));
    await oublierPhoto(m, p.livreId, p.photoId);
    return neuve;
  });

export const remiseEnAttente = (p: Page): Page => ({
  ...p,
  etat: 'attente',
  message: undefined,
  texte: undefined,
  ocrEchec: undefined,
  essais: 0,
  version: p.version + 1,
});

/** Lit, modifie et réécrit une page sans perdre un changement fait entre-temps. */
export const modifierPage = (id: string, changer: (p: Page) => Page | undefined) =>
  transaction(['pages'], 'readwrite', async (m) => {
    const p = (await attendre(m('pages').get(id))) as Page | undefined;
    const neuve = p && changer(p);
    if (neuve) await attendre(m('pages').put(neuve));
    return neuve;
  });

/** Remet toutes les pages qui ont encore leur photo dans la file. */
export const retraiterLivre = (livreId: string) =>
  transaction(['pages'], 'readwrite', async (m) => {
    const pages = (await attendre(m('pages').index('livreId').getAll(livreId))) as Page[];
    for (const p of pages) if (p.photoId) m('pages').put(remiseEnAttente(p));
  });

/** Enregistre l'image finale, sauf si la page a changé pendant le calcul. */
export const enregistrerImage = (
  id: string,
  version: number,
  image: Blob,
  vignette: Blob,
  changement: Partial<Page>,
) =>
  transaction(['pages', 'images', 'vignettes'], 'readwrite', async (m) => {
    const p = (await attendre(m('pages').get(id))) as Page | undefined;
    if (!p || p.version !== version) return undefined;
    const neuve: Page = {
      ...p,
      message: undefined,
      texte: undefined,
      ocrEchec: undefined,
      ...changement,
      version: p.version + 1,
    };
    m('images').put(image, id);
    m('vignettes').put(vignette, id);
    await attendre(m('pages').put(neuve));
    return neuve;
  });

export const supprimerPage = (id: string) =>
  transaction(['pages', 'photos', 'images', 'vignettes', 'textes'], 'readwrite', async (m) => {
    const p = (await attendre(m('pages').get(id))) as Page | undefined;
    if (!p) return;
    m('pages').delete(id);
    m('images').delete(id);
    m('vignettes').delete(id);
    m('textes').delete(id);
    await oublierPhoto(m, p.livreId, p.photoId);
  });

export const deplacerPage = (id: string, place: Place) =>
  transaction(['pages'], 'readwrite', async (m) => {
    const p = (await attendre(m('pages').get(id))) as Page | undefined;
    if (!p || ('apres' in place && place.apres === id)) return;
    const autres = (
      (await attendre(m('pages').index('livreId').getAll(p.livreId))) as Page[]
    ).filter((q) => q.id !== id);
    const { ordres, renumerotees } = numeroter(autres, place, 1);
    if (renumerotees)
      for (const q of autres) m('pages').put({ ...q, ordre: renumerotees.get(q.id)! });
    m('pages').put({ ...p, ordre: ordres[0] });
  });

/** Libère l'espace : les pages finies perdent leur photo d'origine, pas leur image. */
export const supprimerPhotos = (livreId: string) =>
  transaction(['pages', 'photos'], 'readwrite', async (m) => {
    const pages = (await attendre(m('pages').index('livreId').getAll(livreId))) as Page[];
    const finies = pages.filter((p) => p.etat === 'prete' || p.etat === 'a_verifier');
    const gardees = new Set(pages.filter((p) => !finies.includes(p)).map((p) => p.photoId));
    for (const p of finies)
      if (p.photoId && !gardees.has(p.photoId)) {
        m('photos').delete(p.photoId);
        m('pages').put({ ...p, photoId: '' });
      }
  });

/** Enregistre le texte reconnu, sauf si l'image a changé pendant l'OCR. */
export const enregistrerTexte = (id: string, version: number, contenu: Texte | undefined) =>
  transaction(['pages', 'textes'], 'readwrite', async (m) => {
    const p = (await attendre(m('pages').get(id))) as Page | undefined;
    if (!p || p.version !== version) return undefined;
    const neuve: Page = { ...p, texte: !!contenu, ocrEchec: !contenu };
    if (contenu) m('textes').put(contenu, id);
    await attendre(m('pages').put(neuve));
    return neuve;
  });

export const texte = (id: string) =>
  transaction(['textes'], 'readonly', (m) =>
    attendre(m('textes').get(id) as IDBRequest<Texte | undefined>),
  );

/** Oublie les textes d'un livre, par exemple quand sa langue change. */
export const oublierTextes = (livreId: string) =>
  transaction(['pages'], 'readwrite', async (m) => {
    const pages = (await attendre(m('pages').index('livreId').getAll(livreId))) as Page[];
    for (const p of pages) m('pages').put({ ...p, texte: undefined, ocrEchec: undefined });
  });

const blob = (magasin: 'photos' | 'images' | 'vignettes') => (cle: string) =>
  transaction([magasin], 'readonly', (m) =>
    attendre(m(magasin).get(cle) as IDBRequest<Blob | undefined>),
  );
export const photo = blob('photos');
export const image = blob('images');
export const vignette = blob('vignettes');
