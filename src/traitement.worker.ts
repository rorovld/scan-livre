/** Transforme une photo en page propre, hors du fil principal. Une seule page à la fois. */
import {
  cleanDocument,
  emptyMask,
  estimatePaper,
  maskCount,
  pageConfidence,
  rotatePixels,
  suggestFingers,
} from './moteur/cleanup';
import { outputSize, render } from './moteur/geometry';
import { Models, readManifest } from './moteur/models';
import { scan, type ScanDebug } from './moteur/scanner';
import { sharpenPixels } from './moteur/sharpen';
import type { Mask, Pixels } from './moteur/types';
import { coinsValides, grilleDesCoins, limiter, moitie, trouverReliure } from './geometrie';
import type { Coins, Cote, Couleur } from './types';

export type Demande = {
  id: number;
  base: string;
  photo: Blob;
  cote: Cote;
  coins?: Coins;
  tour: number;
  couleur: Couleur;
  retirerDoigts: boolean;
};
export type Reponse =
  | { type: 'moteur'; texte: string }
  | {
      type: 'page';
      id: number;
      image: Blob;
      vignette: Blob;
      largeur: number;
      hauteur: number;
      message?: string;
      secondes: number;
    }
  /** ``moteur`` : le moteur n'a pas pu se charger, la page n'est pas en cause. */
  | { type: 'erreur'; id: number; message: string; moteur: boolean };

const PIXELS_PHOTO = 12_600_000;
const PIXELS_PAGE = 4_000_000;
const COTE_MAX = 3200;

class MoteurIndisponible extends Error {}

let modeles: Promise<Models> | undefined;
const repondre = (r: Reponse) => self.postMessage(r);

function charger(base: string): Promise<Models> {
  modeles ??= (async () => {
    const m = new Models(await readManifest(base), base, (e) => {
      if (e.type !== 'progress') return;
      const pour = e.fraction === undefined ? '' : ` ${Math.round(e.fraction * 100)} %`;
      repondre({
        type: 'moteur',
        texte: (e.stage.startsWith('Downloading') ? 'Téléchargement du moteur' : 'Préparation') + pour,
      });
    });
    await m.load();
    try {
      await m.warmup();
    } catch (erreur) {
      if (m.backend !== 'webgpu') throw erreur;
      await m.fallback();
      await m.warmup();
    }
    repondre({ type: 'moteur', texte: '' });
    return m;
  })().catch((erreur) => {
    modeles = undefined;
    throw new MoteurIndisponible(String(erreur?.message ?? erreur));
  });
  return modeles;
}

async function decoder(photo: Blob): Promise<Pixels> {
  const bitmap = await createImageBitmap(photo, { imageOrientation: 'from-image' });
  try {
    const [w, h] = limiter(bitmap.width, bitmap.height, PIXELS_PHOTO);
    const toile = new OffscreenCanvas(w, h),
      ctx = toile.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    return { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data };
  } finally {
    bitmap.close();
  }
}

function versToile(image: Pixels): OffscreenCanvas {
  const toile = new OffscreenCanvas(image.width, image.height);
  toile
    .getContext('2d')!
    .putImageData(
      new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height),
      0,
      0,
    );
  return toile;
}

function reduire(source: OffscreenCanvas, w: number, h: number): OffscreenCanvas {
  const toile = new OffscreenCanvas(w, h),
    ctx = toile.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return toile;
}

function griser(image: Pixels) {
  const d = image.data;
  for (let i = 0; i < d.length; i += 4)
    d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
}

function colorer(
  image: Pixels,
  { couleur, retirerDoigts }: Demande,
  doigts: Mask | undefined,
  nettete: number,
): Pixels {
  const vide = emptyMask(image.width, image.height);
  const masque = retirerDoigts && doigts && maskCount(doigts) ? doigts : vide;
  const papier = estimatePaper(image, doigts ?? vide);
  if (couleur === 'original')
    return sharpenPixels(cleanDocument(image, masque, false, papier), nettete);
  const propre = cleanDocument(image, masque, true, papier, { excluded: doigts ?? masque });
  if (couleur === 'gris') griser(propre);
  return propre;
}

// Les aperçus d'étape de Flattener ne servent pas ici.
const rien = async () => {};
const sansEtapes = {
  page: rien,
  mesh: rien,
  image: rien,
  mask: rien,
  paper: rien,
} as unknown as NonNullable<ScanDebug['steps']>;

const enFrancais = (m: string) =>
  /No clear page/.test(m)
    ? 'Page non trouvée. La photo est gardée entière : place les coins à la main.'
    : /folds over|outside the photo|too small|shape could not/.test(m)
      ? 'Page mal lue. La photo est gardée entière : place les coins ou reprends la photo.'
      : /direction is uncertain/.test(m)
        ? 'Sens du texte incertain : vérifie qu’elle est à l’endroit.'
        : /may be bent/.test(m)
          ? 'La page reste courbée près d’un bord.'
          : /unstable/.test(m)
            ? ''
            : 'Page à vérifier.';

const erreurDePage = (m: string) =>
  /No clear page|folds over|outside the photo|too small|shape could not|Page detection failed|orientation could not/.test(
    m,
  );

async function traiter(d: Demande) {
  const m = await charger(d.base),
    debut = performance.now();
  let image = await decoder(d.photo),
    page: Pixels | undefined,
    doigts: Mask | undefined,
    nettete = 0.4,
    message = '';
  if (d.coins && coinsValides(d.coins)) {
    const grille = grilleDesCoins(d.coins);
    const [h, w] = outputSize(grille, image, COTE_MAX);
    page = render(image, grille, h, w);
  } else {
    if (d.cote !== 'seule') image = moitie(image, d.cote, trouverReliure(image));
    const options = {
      quality: 'fast' as const,
      orient: true,
      maxSide: COTE_MAX,
      sharpen: d.couleur === 'original',
      cleanColor: d.couleur !== 'original',
    };
    const lancer = () => scan(image, m, options, () => {}, { steps: sansEtapes });
    try {
      let s;
      try {
        s = await lancer();
      } catch (erreur) {
        // Une panne de la puce graphique : on recommence sur le processeur.
        if (m.backend !== 'webgpu' || erreurDePage(String(erreur))) throw erreur;
        await m.fallback();
        s = await lancer();
      }
      page = s.result;
      nettete = s.sharpen;
      message = s.warnings.map(enFrancais).filter(Boolean).join(' ');
      const t = emptyMask(page.width, page.height);
      doigts = suggestFingers(
        pageConfidence(s.grid, s.probability, s.gw, s.gh, t.width, t.height),
        t.width,
        t.height,
        page,
      );
    } catch (erreur) {
      const texte = erreur instanceof Error ? erreur.message : String(erreur);
      if (!erreurDePage(texte)) throw erreur;
      // La page n'est jamais perdue : la photo entière prend sa place.
      message = enFrancais(texte);
      const toile = versToile(image),
        [w, h] = limiter(image.width, image.height, PIXELS_PAGE);
      const petite = reduire(toile, w, h);
      page = { width: w, height: h, data: petite.getContext('2d')!.getImageData(0, 0, w, h).data };
    }
  }
  let finale = colorer(page, d, doigts, nettete);
  if (d.tour % 4) finale = rotatePixels(finale, d.tour % 4);
  const toile = versToile(finale),
    e = 360 / Math.max(finale.width, finale.height);
  const [blob, vignette] = await Promise.all([
    toile.convertToBlob({ type: 'image/jpeg', quality: 0.86 }),
    reduire(
      toile,
      Math.max(1, Math.round(finale.width * e)),
      Math.max(1, Math.round(finale.height * e)),
    ).convertToBlob({ type: 'image/jpeg', quality: 0.75 }),
  ]);
  repondre({
    type: 'page',
    id: d.id,
    image: blob,
    vignette,
    largeur: finale.width,
    hauteur: finale.height,
    message: message || undefined,
    secondes: (performance.now() - debut) / 1000,
  });
}

self.onmessage = async ({ data }: MessageEvent<Demande>) => {
  try {
    await traiter(data);
  } catch (erreur) {
    repondre({
      type: 'erreur',
      id: data.id,
      message: erreur instanceof Error ? erreur.message : String(erreur),
      moteur: erreur instanceof MoteurIndisponible,
    });
  }
};
