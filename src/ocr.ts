/** Reconnaissance du texte avec Tesseract, entièrement sur le téléphone. */
import type { Block, Worker } from 'tesseract.js';
import type { Ligne, Texte } from './types';

const CONFIANCE_MIN = 30;

let ouvrier: Worker | null = null;
let cle = '';
let suivi: ((fraction: number) => void) | undefined;
let file: Promise<unknown> = Promise.resolve();

/** Un seul travail à la fois. */
function enFile<T>(travail: () => Promise<T>): Promise<T> {
  const resultat = file.then(travail);
  file = resultat.catch(() => {});
  return resultat;
}

async function arreter(): Promise<void> {
  const o = ouvrier;
  ouvrier = null;
  cle = '';
  await o?.terminate();
}

async function obtenir(langues: string[]): Promise<Worker> {
  const voulue = langues.join('+');
  if (ouvrier && cle === voulue) return ouvrier;
  await arreter();
  const module = await import('tesseract.js');
  const { createWorker, OEM, PSM } = module.default ?? module;
  const base = new URL('ocr/', document.baseURI).href;
  const o = await createWorker(langues, OEM.LSTM_ONLY, {
    workerPath: `${base}worker.min.js`,
    corePath: base,
    langPath: base,
    workerBlobURL: false,
    logger: (m) => {
      if (m.status === 'recognizing text') suivi?.(m.progress);
    },
    // Sans cela, tesseract.js lève une exception hors promesse en plus du rejet.
    errorHandler: () => {},
  });
  await o.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
  ouvrier = o;
  cle = voulue;
  return o;
}

function lignesDe(blocs: Block[]): Ligne[] {
  const lignes: Ligne[] = [];
  for (const bloc of blocs) {
    for (const paragraphe of bloc.paragraphs) {
      const debut = lignes.length;
      for (const l of paragraphe.lines) {
        const mots = l.words
          .filter((m) => m.text.trim() && m.confidence >= CONFIANCE_MIN)
          .map((m) => ({ t: m.text.trim(), ...m.bbox }));
        if (!mots.length) continue;
        lignes.push({ mots, base: (l.baseline.y0 + l.baseline.y1) / 2, hauteur: l.bbox.y1 - l.bbox.y0 });
      }
      if (lignes.length > debut) lignes[lignes.length - 1].fin = true;
    }
  }
  return lignes;
}

export function reconnaitre(image: Blob, langues: string[], progres?: (fraction: number) => void): Promise<Texte> {
  const choix = langues.length ? [...langues] : ['fra'];
  return enFile(async () => {
    try {
      const o = await obtenir(choix);
      suivi = progres;
      const { data } = await o.recognize(image, {}, { blocks: true, text: false });
      return { lignes: lignesDe(data.blocks ?? []), langues: choix, confiance: data.confidence };
    } catch (erreur) {
      await arreter().catch(() => {});
      throw erreur;
    } finally {
      suivi = undefined;
    }
  });
}

export function fermerOcr(): Promise<void> {
  return enFile(arreter);
}

export function texteBrut(texte: Texte): string {
  const paragraphes: string[] = [];
  let courant = '';
  for (const ligne of texte.lignes) {
    const suite = ligne.mots.map((m) => m.t).join(' ');
    if (!courant) courant = suite;
    else if (/\p{L}[-‐\u00ad]$/u.test(courant) && /^\p{Ll}/u.test(suite)) courant = courant.slice(0, -1) + suite;
    else courant += ` ${suite}`;
    if (ligne.fin) {
      paragraphes.push(courant);
      courant = '';
    }
  }
  if (courant) paragraphes.push(courant);
  return paragraphes.join('\n\n');
}
