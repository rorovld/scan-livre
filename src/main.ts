import { Camera } from './camera';
import { FileTraitement } from './file';
import { coinsValides } from './geometrie';
import { texteBrut } from './ocr';
import { trier, type Place } from './ordre';
import { ecrirePdf, type PagePdf } from './pdf';
import * as store from './store';
import type { Coins, Cote, Livre, Page, Reglages } from './types';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const bouton = (id: string, action: () => unknown) => {
  $(id).onclick = () => {
    void Promise.resolve(action()).catch(signaler);
  };
};
const pluriel = (n: number, mot: string) => `${n} ${mot}${n > 1 ? 's' : ''}`;

let livre: Livre | undefined;
let pages: Page[] = [];
/** Compte les changements faits par la file. */
let changements = 0;
let moteur = { texte: '', erreur: false };

// ---- Messages et questions

let finToast = 0;
function dire(texte: string) {
  const toast = $('toast');
  toast.textContent = texte;
  // Au-dessus des dialogues ouverts.
  toast.hidePopover?.();
  toast.showPopover?.();
  toast.classList.add('visible');
  window.clearTimeout(finToast);
  finToast = window.setTimeout(() => {
    toast.classList.remove('visible');
    toast.hidePopover?.();
  }, 4000);
}

function signaler(erreur: unknown) {
  console.warn(erreur);
  dire(
    erreur instanceof DOMException && erreur.name === 'QuotaExceededError'
      ? 'Stockage plein. Supprime un vieux livre ou des photos d’origine.'
      : erreur instanceof Error
        ? erreur.message
        : 'Une erreur est survenue.',
  );
}

/** Pose une question. Rend null si on annule, sinon le nombre saisi (ou 1). */
function demander(texte: string, oui: string, nombre?: { valeur: number; max: number }) {
  const d = $<HTMLDialogElement>('question'),
    champ = $<HTMLInputElement>('question-nombre');
  $('question-texte').textContent = texte;
  $('question-oui').textContent = oui;
  champ.hidden = !nombre;
  if (nombre) Object.assign(champ, { value: String(nombre.valeur), max: String(nombre.max) });
  return new Promise<number | null>((repondre) => {
    let reponse: number | null = null;
    $('question-oui').onclick = () => {
      reponse = nombre ? Math.round(Number(champ.value)) || nombre.valeur : 1;
      d.close();
    };
    $('question-non').onclick = () => d.close();
    d.onclose = () => repondre(reponse);
    d.showModal();
  });
}

// ---- File de traitement

const file = new FileTraitement(
  (p) => {
    changements++;
    if (p.livreId !== livre?.id) return;
    const i = pages.findIndex((q) => q.id === p.id);
    if (i >= 0) pages[i] = p;
    actualiser();
    if (pageOuverte === p.id) void montrerPage(p.id);
  },
  (texte, erreur) => {
    moteur = { texte, erreur };
    actualiser();
  },
);

// ---- Accueil

const adresses = new Map<Element, string>();
function mettreImage(img: HTMLImageElement, blob: Blob | undefined) {
  const ancienne = adresses.get(img);
  if (ancienne) URL.revokeObjectURL(ancienne);
  adresses.delete(img);
  if (!blob) {
    img.removeAttribute('src');
    return;
  }
  const url = URL.createObjectURL(blob);
  adresses.set(img, url);
  img.src = url;
}

async function afficherAccueil() {
  livre = undefined;
  file.livreCourant = '';
  $('livre').hidden = true;
  $('accueil').hidden = false;
  const liste = await store.livres();
  $('vide').hidden = liste.length > 0;
  const elements = await Promise.all(
    liste.map(async (l) => {
      const li = document.createElement('li'),
        b = document.createElement('button'),
        img = document.createElement('img'),
        titre = document.createElement('strong'),
        detail = document.createElement('span');
      const p = await store.pagesDe(l.id);
      titre.textContent = l.titre;
      detail.textContent = `${pluriel(p.length, 'page')} · ${new Date(l.modifieLe).toLocaleDateString('fr-FR')}`;
      img.alt = '';
      if (p[0]) mettreImage(img, await store.vignette(p[0].id));
      b.append(img, titre, detail);
      b.onclick = () => (location.hash = `livre=${l.id}`);
      li.append(b);
      return li;
    }),
  );
  if (livre) return; // Un livre s'est ouvert pendant la lecture.
  for (const img of $('livres').querySelectorAll('img')) mettreImage(img, undefined);
  $('livres').replaceChildren(...elements);
  const e = await navigator.storage?.estimate?.();
  if (e?.quota)
    $('espace').textContent =
      `${((e.usage ?? 0) / 1e9).toFixed(1)} Go utilisés, ${(((e.quota ?? 0) - (e.usage ?? 0)) / 1e9).toFixed(0)} Go disponibles`;
}

bouton('nouveau-livre', async () => {
  void navigator.storage?.persist?.();
  const jour = new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  const dernier = (await store.livres())[0];
  const l = await store.creerLivre(`Livre du ${jour}`, dernier?.reglages);
  location.hash = `livre=${l.id}`;
});

// ---- Écran d'un livre

async function ouvrirLivre(id: string) {
  const l = await store.livre(id);
  if (!l) {
    location.hash = '';
    return;
  }
  livre = l;
  file.livreCourant = id;
  pages = [];
  await relire();
  $<HTMLInputElement>('titre').value = l.titre;
  for (const img of $('pages').querySelectorAll('img')) mettreImage(img, undefined);
  $('pages').replaceChildren();
  vignettes.clear();
  $('accueil').hidden = true;
  $('livre').hidden = false;
  actualiser();
  file.reveiller();
}

/** Relit les pages. Recommence si une page a changé pendant la lecture. */
async function relire() {
  const id = livre?.id;
  if (!id) return;
  let lues: Page[], avant: number;
  do {
    avant = changements;
    lues = await store.pagesDe(id);
  } while (avant !== changements);
  if (livre?.id === id) pages = lues;
  actualiser();
}

const vignettes = new Map<string, { el: HTMLButtonElement; version: number }>();
const NOMS = { attente: 'en attente', prete: '', a_verifier: 'à vérifier', echec: 'échec' };

let prevu = 0;
/** Met l'écran à jour au plus une fois par image affichée. */
function actualiser() {
  prevu ||= requestAnimationFrame(() => {
    prevu = 0;
    dessiner();
  });
}

function dessiner() {
  if (!livre) return;
  pages = trier(pages);
  const grille = $('pages'),
    presentes = new Set(pages.map((p) => p.id));
  for (const [id, v] of vignettes)
    if (!presentes.has(id)) {
      mettreImage(v.el.querySelector('img')!, undefined);
      v.el.remove();
      vignettes.delete(id);
    }
  pages.forEach((p, i) => {
    let v = vignettes.get(p.id);
    if (!v) {
      const el = document.createElement('button');
      el.className = 'vignette';
      el.dataset.id = p.id;
      const img = document.createElement('img');
      img.alt = '';
      el.append(img, document.createElement('span'), document.createElement('em'));
      el.onclick = () => void montrerPage(p.id).catch(signaler);
      vignettes.set(p.id, (v = { el, version: 0 }));
    }
    const { el } = v;
    el.dataset.etat = p.etat;
    el.dataset.ordre = String(p.ordre);
    el.querySelector('span')!.textContent = String(i + 1);
    el.querySelector('em')!.textContent = NOMS[p.etat];
    if (grille.children[i] !== el) grille.insertBefore(el, grille.children[i] ?? null);
    if (v.version !== p.version && p.etat !== 'attente') {
      v.version = p.version;
      void store.vignette(p.id).then((b) => mettreImage(el.querySelector('img')!, b));
    }
  });
  const attente = pages.filter((p) => p.etat === 'attente').length,
    verifier = pages.filter((p) => p.etat === 'a_verifier' || p.etat === 'echec').length,
    lues = pages.filter((p) => p.texte).length;
  $('livre-vide').hidden = pages.length > 0;
  $<HTMLButtonElement>('exporter').disabled = !pages.length;
  $('etat').classList.toggle('erreur', moteur.erreur);
  $('etat').textContent = attente
    ? [
        moteur.texte || `Traitement : ${pages.length - attente} sur ${pages.length}`,
        !moteur.erreur && file.secondes ? `${file.secondes.toFixed(1)} s par page` : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : pages.length
      ? [
          pluriel(pages.length, 'page'),
          verifier ? `${verifier} à vérifier` : '',
          livre.reglages.ocr && lues < pages.length ? `texte lu : ${lues}` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : '';
}

bouton('retour', () => (location.hash = ''));
$('titre').onchange = () => {
  const titre = $<HTMLInputElement>('titre').value.trim();
  if (livre && titre) void store.modifierLivre(livre.id, titre).then((l) => l && (livre = l));
};
$('titre').onkeydown = (e) => {
  if (e.key === 'Enter') $('titre').blur();
};

// ---- Ajout de photos

const cotes = (double: boolean): Cote[] => (double ? ['gauche', 'droite'] : ['seule']);

const camera = new Camera();

function scanner(place: Place) {
  const l = livre;
  if (!l) return;
  let ici = place;
  file.pauseOcr = true;
  camera.ouvrir(
    {
      double: l.reglages.double,
      auto: l.reglages.auto,
      titre: 'apres' in place ? 'Insertion' : '',
      photo: async (blob) => {
        const neuves = await store.ajouterPhoto(l.id, blob, cotes(l.reglages.double), ici);
        if ('apres' in ici) ici = { apres: neuves[neuves.length - 1].id };
        // Une insertion peut renuméroter les autres pages.
        if ('apres' in ici) await relire();
        else pages.push(...neuves);
        actualiser();
        file.reveiller();
        return pages.length;
      },
      reglage: (r) => void regler(r).catch(signaler),
      ferme: finCamera,
    },
    pages.length,
  );
}

function finCamera() {
  file.pauseOcr = false;
  file.reveiller();
  actualiser();
}

bouton('ouvrir-camera', () => scanner({ fin: true }));

$('importer').onchange = () => {
  const champ = $<HTMLInputElement>('importer'),
    choisis = [...(champ.files ?? [])],
    l = livre;
  champ.value = '';
  if (!l) return;
  void (async () => {
    for (const f of choisis) {
      // Copie en mémoire : le fichier choisi peut disparaître avant le traitement.
      const copie = new Blob([await f.arrayBuffer()], { type: f.type });
      const neuves = await store.ajouterPhoto(l.id, copie, cotes(l.reglages.double), { fin: true });
      if (livre?.id === l.id) pages.push(...neuves);
      actualiser();
      file.reveiller();
    }
  })().catch(signaler);
};

// ---- Une page

let pageOuverte = '';
let imageMontree = '';
const dialoguePage = $<HTMLDialogElement>('page');
dialoguePage.onclose = () => {
  pageOuverte = imageMontree = '';
  mettreImage($<HTMLImageElement>('page-image'), undefined);
};
const courante = () => pages.find((p) => p.id === pageOuverte);

async function montrerPage(id: string) {
  const i = pages.findIndex((p) => p.id === id),
    p = pages[i];
  if (!p) {
    dialoguePage.close();
    return;
  }
  pageOuverte = id;
  if (!dialoguePage.open) dialoguePage.showModal();
  $('page-numero').textContent = `Page ${i + 1} sur ${pages.length}`;
  $('page-message').textContent =
    p.etat === 'attente' ? 'Traitement en cours…' : (p.message ?? (p.texte ? 'Texte reconnu' : ''));
  $('page-ok').hidden = p.etat !== 'a_verifier';
  $<HTMLButtonElement>('page-avant').disabled = i === 0;
  $<HTMLButtonElement>('page-apres').disabled = i === pages.length - 1;
  $<HTMLButtonElement>('page-coins').disabled = !p.photoId;
  $<HTMLButtonElement>('page-tourner').disabled = p.etat === 'attente' || p.etat === 'echec';
  // Le texte vient d'être lu, par exemple : l'image affichée est déjà la bonne.
  const cle = `${id}/${p.version}/${p.etat}`;
  if (cle === imageMontree) return;
  imageMontree = cle;
  const blob =
    (p.etat !== 'echec' ? await store.image(id) : undefined) ??
    (p.photoId ? await store.photo(p.photoId) : undefined);
  if (imageMontree === cle) mettreImage($<HTMLImageElement>('page-image'), blob);
}

const voisine = (pas: number) => {
  const q = pages[pages.findIndex((p) => p.id === pageOuverte) + pas];
  if (q) return montrerPage(q.id);
};
bouton('page-fermer', () => dialoguePage.close());
bouton('page-avant', () => voisine(-1));
bouton('page-apres', () => voisine(1));
$('page-vue').onclick = () => $('page-vue').classList.toggle('zoom');

function remplacer(p: Page | undefined) {
  if (!p) return;
  const i = pages.findIndex((q) => q.id === p.id);
  if (i >= 0) pages[i] = p;
  actualiser();
  if (pageOuverte === p.id) void montrerPage(p.id);
}

bouton('page-ok', async () => {
  remplacer(
    await store.modifierPage(pageOuverte, (p) => ({ ...p, etat: 'prete', message: undefined })),
  );
});

bouton('page-reprendre', () => {
  const p = courante();
  if (!p) return;
  const numero = pages.indexOf(p) + 1;
  dialoguePage.close();
  file.pauseOcr = true;
  camera.ouvrir(
    {
      double: false,
      auto: false,
      unique: true,
      titre: `Page ${numero}`,
      photo: async (blob) => {
        remplacer(await store.remplacerPhoto(p.id, blob));
        file.reveiller();
        return pages.length;
      },
      reglage: () => {},
      ferme: finCamera,
    },
    pages.length,
  );
});

/** Dessine une image tournée d'un quart de tour, ou réduite. */
async function redessiner(blob: Blob, quart: boolean, cote?: number, qualite = 0.92) {
  const b = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    const e = cote ? Math.min(1, cote / Math.max(b.width, b.height)) : 1,
      w = Math.round(b.width * e),
      h = Math.round(b.height * e),
      toile = document.createElement('canvas');
    [toile.width, toile.height] = quart ? [h, w] : [w, h];
    const ctx = toile.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    if (quart) {
      ctx.translate(h, 0);
      ctx.rotate(Math.PI / 2);
    }
    ctx.drawImage(b, 0, 0, w, h);
    const jpeg = await new Promise<Blob | null>((oui) => toile.toBlob(oui, 'image/jpeg', qualite));
    if (!jpeg) throw new Error('Image illisible');
    return { jpeg, largeur: toile.width, hauteur: toile.height };
  } finally {
    b.close();
  }
}

bouton('page-tourner', async () => {
  const p = courante(),
    image = p && (await store.image(p.id));
  if (!p || !image) return;
  const { jpeg, largeur, hauteur } = await redessiner(image, true),
    { jpeg: petite } = await redessiner(jpeg, false, 360, 0.75);
  remplacer(
    await store.enregistrerImage(p.id, p.version, jpeg, petite, {
      etat: 'prete',
      largeur,
      hauteur,
      tour: (p.tour + 1) % 4,
    }),
  );
  file.reveiller();
});

bouton('page-inserer', () => {
  const id = pageOuverte;
  dialoguePage.close();
  scanner({ apres: id });
});

bouton('page-deplacer', async () => {
  const p = courante();
  if (!p) return;
  const ici = pages.indexOf(p) + 1;
  const voulu = await demander(`Nouvelle position (1 à ${pages.length})`, 'Déplacer', {
    valeur: ici,
    max: pages.length,
  });
  if (voulu === null || voulu === ici) return;
  const autres = pages.filter((q) => q !== p),
    rang = Math.max(1, Math.min(pages.length, voulu));
  await store.deplacerPage(p.id, rang === 1 ? { debut: true } : { apres: autres[rang - 2].id });
  await relire();
  await montrerPage(p.id);
});

bouton('page-supprimer', async () => {
  const p = courante();
  if (!p) return;
  const i = pages.indexOf(p);
  if ((await demander(`Supprimer la page ${i + 1} ?`, 'Supprimer')) === null) return;
  await store.supprimerPage(p.id);
  await relire();
  const suivante = pages[i] ?? pages[i - 1];
  if (suivante) await montrerPage(suivante.id);
  else dialoguePage.close();
});

// ---- Recadrage à la main

const dialogueCoins = $<HTMLDialogElement>('coins');
let coins: Coins = [];
const poignees = [...document.querySelectorAll<HTMLButtonElement>('.coin')];

function placerCoins() {
  coins.forEach(([x, y], i) => {
    poignees[i].style.left = `${x * 100}%`;
    poignees[i].style.top = `${y * 100}%`;
  });
  $('coins-forme').setAttribute('points', coins.map(([x, y]) => `${x * 100},${y * 100}`).join(' '));
  $<HTMLButtonElement>('coins-valider').disabled = !coinsValides(coins);
}

/** Le doigt cache le coin : la loupe montre ce qu'il y a dessous. */
function montrerLoupe([x, y]: [number, number]) {
  const loupe = $<HTMLCanvasElement>('loupe'),
    ctx = loupe.getContext('2d')!,
    img = $<HTMLImageElement>('coins-image'),
    cote = Math.max(img.naturalWidth, img.naturalHeight) * 0.08;
  loupe.hidden = false;
  loupe.classList.toggle('a-droite', x < 0.5);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 120, 120);
  ctx.drawImage(
    img,
    x * img.naturalWidth - cote / 2,
    y * img.naturalHeight - cote / 2,
    cote,
    cote,
    0,
    0,
    120,
    120,
  );
  ctx.strokeStyle = '#f59e0b';
  ctx.beginPath();
  ctx.moveTo(60, 48);
  ctx.lineTo(60, 72);
  ctx.moveTo(48, 60);
  ctx.lineTo(72, 60);
  ctx.stroke();
}

poignees.forEach((p, i) => {
  p.onpointerdown = (e) => {
    p.setPointerCapture(e.pointerId);
    montrerLoupe(coins[i]);
  };
  p.onpointermove = (e) => {
    if (!p.hasPointerCapture(e.pointerId)) return;
    const r = $('coins-cadre').getBoundingClientRect();
    const borne = (v: number) => Math.max(0, Math.min(1, v));
    coins[i] = [borne((e.clientX - r.left) / r.width), borne((e.clientY - r.top) / r.height)];
    placerCoins();
    montrerLoupe(coins[i]);
  };
  p.onpointerup = p.onpointercancel = () => ($('loupe').hidden = true);
});

bouton('page-coins', async () => {
  const p = courante(),
    photo = p?.photoId ? await store.photo(p.photoId) : undefined;
  if (!p || !photo) return;
  const [g, d] = p.cote === 'gauche' ? [0.05, 0.5] : p.cote === 'droite' ? [0.5, 0.95] : [0.08, 0.92];
  coins = p.coins?.map(([x, y]) => [x, y] as [number, number]) ?? [
    [g, 0.08],
    [d, 0.08],
    [d, 0.92],
    [g, 0.92],
  ];
  mettreImage($<HTMLImageElement>('coins-image'), photo);
  placerCoins();
  dialogueCoins.showModal();
});
dialogueCoins.onclose = () => mettreImage($<HTMLImageElement>('coins-image'), undefined);

async function finirCoins(choisis: Coins | undefined) {
  dialogueCoins.close();
  remplacer(
    await store.modifierPage(pageOuverte, (p) =>
      store.remiseEnAttente({ ...p, coins: choisis, tour: 0 }),
    ),
  );
  file.reveiller();
}
bouton('coins-annuler', () => dialogueCoins.close());
bouton('coins-auto', () => finirCoins(undefined));
bouton('coins-valider', () => finirCoins(coins));

// ---- Réglages

async function regler(r: Partial<Reglages>) {
  if (!livre) return;
  Object.assign(livre.reglages, r);
  await store.modifierLivre(livre.id, undefined, r);
}

const dialogueReglages = $<HTMLDialogElement>('reglages');
bouton('ouvrir-reglages', () => {
  if (!livre) return;
  const r = livre.reglages;
  $<HTMLSelectElement>('couleur').value = r.couleur;
  $<HTMLSelectElement>('langue').value = r.langues.join('+');
  $<HTMLInputElement>('ocr').checked = r.ocr;
  $<HTMLInputElement>('doigts').checked = r.retirerDoigts;
  dialogueReglages.showModal();
});
bouton('reglages-fermer', () => dialogueReglages.close());
dialogueReglages.onclose = () =>
  void (async () => {
    if (!livre) return;
    const avant = { ...livre.reglages },
      r: Partial<Reglages> = {
        couleur: $<HTMLSelectElement>('couleur').value as Reglages['couleur'],
        langues: $<HTMLSelectElement>('langue').value.split('+'),
        ocr: $<HTMLInputElement>('ocr').checked,
        retirerDoigts: $<HTMLInputElement>('doigts').checked,
      };
    await regler(r);
    const faites = pages.filter((p) => p.etat !== 'attente' && p.photoId).length;
    if (
      (avant.couleur !== r.couleur || avant.retirerDoigts !== r.retirerDoigts) &&
      faites &&
      (await demander(`Appliquer aussi aux ${pluriel(faites, 'page')} déjà faites ?`, 'Appliquer'))
    )
      await store.retraiterLivre(livre.id);
    if (avant.langues.join() !== r.langues!.join()) await store.oublierTextes(livre.id);
    await relire();
    file.reveiller();
  })().catch(signaler);

bouton('liberer', async () => {
  if (!livre) return;
  const ok = await demander(
    'Supprimer les photos d’origine des pages finies ? Les pages restent, mais tu ne pourras plus les recadrer ni changer leur rendu.',
    'Supprimer',
  );
  if (ok === null) return;
  await store.supprimerPhotos(livre.id);
  await relire();
  dire('Photos d’origine supprimées');
});

bouton('supprimer-livre', async () => {
  if (!livre) return;
  const ok = await demander(
    `Supprimer « ${livre.titre} » et ses ${pluriel(pages.length, 'page')} ? C’est définitif.`,
    'Supprimer',
  );
  if (ok === null) return;
  const id = livre.id;
  livre = undefined;
  dialogueReglages.close();
  await store.supprimerLivre(id);
  location.hash = '';
});

// ---- Export

const dialogueExport = $<HTMLDialogElement>('export');
let exportEnCours = 0;
let adressesExport: string[] = [];

function viderExport() {
  adressesExport.forEach((a) => URL.revokeObjectURL(a));
  adressesExport = [];
  $('export-pret').hidden = true;
  $('export-barre').hidden = true;
  $('export-etat').textContent = '';
  $<HTMLButtonElement>('creer-pdf').disabled = false;
}

bouton('exporter', () => {
  if (!livre) return;
  viderExport();
  const verifier = pages.filter((p) => p.etat === 'a_verifier').length,
    echecs = pages.filter((p) => p.etat === 'echec').length;
  $('export-resume').textContent = [
    `${pluriel(pages.length, 'page')}, dans l’ordre des vignettes.`,
    verifier ? `${verifier} à vérifier.` : '',
    echecs ? `${pluriel(echecs, 'page')} en échec : la photo d’origine sera utilisée.` : '',
  ].join(' ');
  $<HTMLInputElement>('ocr-export').checked = livre.reglages.ocr;
  dialogueExport.showModal();
});
bouton('export-fermer', () => dialogueExport.close());
dialogueExport.onclose = () => {
  exportEnCours++;
  file.pauseOcr = false;
  viderExport();
  file.reveiller();
};

/**
 * Sur Android, Chrome ouvre un PDF téléchargé dans un nouvel onglet. Depuis l'app installée,
 * cet onglet reste vide (about:blank). La fenêtre « Enregistrer » du téléphone l'évite.
 */
const fenetreEnregistrer = () =>
  /Android/.test(navigator.userAgent)
    ? (window as { showSaveFilePicker?(o: { suggestedName: string }): Promise<FileSystemFileHandle> })
        .showSaveFilePicker
    : undefined;

async function enregistrer(contenu: Blob, nom: string) {
  try {
    const fichier = await fenetreEnregistrer()!.call(window, { suggestedName: nom });
    dire('Enregistrement…');
    const sortie = await fichier.createWritable();
    await sortie.write(contenu);
    await sortie.close();
    dire(`${nom} est enregistré.`);
  } catch (e) {
    if ((e as Error)?.name !== 'AbortError') dire('Enregistrement impossible. Utilise « Partager ».');
  }
}

bouton('creer-pdf', async () => {
  const l = livre;
  if (!l) return;
  const numero = ++exportEnCours,
    annule = () => numero !== exportEnCours,
    avecTexte = $<HTMLInputElement>('ocr-export').checked,
    barre = $<HTMLProgressElement>('export-barre'),
    avancer = (texte: string, fraction: number) => {
      $('export-etat').textContent = texte;
      barre.value = fraction;
    };
  viderExport();
  $<HTMLButtonElement>('creer-pdf').disabled = true;
  barre.hidden = false;
  let veille: WakeLockSentinel | undefined;
  try {
    veille = await navigator.wakeLock?.request('screen');
  } catch {
    /* L'écran pourra s'éteindre. */
  }
  try {
    file.reveiller();
    for (;;) {
      if (annule()) return;
      const reste = pages.filter((p) => p.etat === 'attente').length;
      if (!reste) break;
      avancer(
        moteur.erreur ? moteur.texte : `Traitement des pages : ${reste} restantes`,
        1 - reste / pages.length,
      );
      await new Promise((r) => setTimeout(r, 300));
    }
    file.pauseOcr = true;
    const liste = await store.pagesDe(l.id),
      finales: PagePdf[] = [],
      textes: string[] = [];
    for (let i = 0; i < liste.length; i++) {
      let p = liste[i];
      if (avecTexte && !p.texte && p.etat !== 'echec') {
        const etape = `Lecture du texte : page ${i + 1} sur ${liste.length}`;
        avancer(etape, i / liste.length);
        p = await file.lire(p, l.reglages.langues, (f) => {
          if (!annule()) avancer(etape, (i + f) / liste.length);
        });
      }
      if (annule()) return;
      const image = p.etat === 'echec' ? undefined : await store.image(p.id);
      if (image && p.largeur && p.hauteur) {
        const texte = avecTexte && p.texte ? await store.texte(p.id) : undefined;
        finales.push({ jpeg: image, largeur: p.largeur, hauteur: p.hauteur, texte });
        textes.push(texte ? texteBrut(texte) : '');
      } else {
        const photo = p.photoId ? await store.photo(p.photoId) : undefined;
        if (!photo) throw new Error(`La page ${i + 1} n’a plus d’image. Reprends-la.`);
        try {
          finales.push(await redessiner(photo, false, 3200, 0.86));
        } catch {
          throw new Error(`La page ${i + 1} est illisible. Reprends-la ou supprime-la.`);
        }
        textes.push('');
      }
      avancer(`Préparation : page ${i + 1} sur ${liste.length}`, (i + 1) / liste.length);
    }
    if (annule()) return;
    const nom = l.titre.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'livre',
      pdf = ecrirePdf(finales, l.titre);
    const lier = (id: string, contenu: Blob, extension: string) => {
      const a = $<HTMLAnchorElement>(id),
        url = URL.createObjectURL(contenu);
      adressesExport.push(url);
      a.href = url;
      a.download = `${nom}.${extension}`;
      a.hidden = false;
      a.onclick = (e) => {
        if (!fenetreEnregistrer()) return;
        e.preventDefault();
        void enregistrer(contenu, a.download);
      };
    };
    lier('telecharger-pdf', pdf, 'pdf');
    $('telecharger-texte').hidden = true;
    if (textes.some(Boolean))
      lier('telecharger-texte', new Blob([textes.join('\n\n')], { type: 'text/plain' }), 'txt');
    const partage = { files: [new File([pdf], `${nom}.pdf`, { type: 'application/pdf' })] };
    $('partager-pdf').hidden = !navigator.canShare?.(partage);
    $('partager-pdf').onclick = () =>
      void navigator.share(partage).catch((e) => {
        if (e?.name !== 'AbortError') dire('Partage impossible. Télécharge le PDF.');
      });
    const sansTexte = avecTexte ? textes.filter((t) => !t).length : 0;
    avancer(
      `PDF prêt : ${pluriel(finales.length, 'page')}, ${(pdf.size / 1e6).toFixed(1)} Mo` +
        (sansTexte ? `. ${pluriel(sansTexte, 'page')} sans texte reconnu` : ''),
      1,
    );
    barre.hidden = true;
    $('export-pret').hidden = false;
  } catch (erreur) {
    if (annule()) return;
    barre.hidden = true;
    $('export-etat').textContent = erreur instanceof Error ? erreur.message : 'Le PDF a échoué.';
  } finally {
    void veille?.release().catch(() => {});
    if (!annule()) {
      file.pauseOcr = false;
      $<HTMLButtonElement>('creer-pdf').disabled = false;
      await relire();
    }
  }
});

// ---- Démarrage

function naviguer() {
  for (const d of document.querySelectorAll('dialog[open]')) (d as HTMLDialogElement).close();
  const id = /livre=([\w-]+)/.exec(location.hash)?.[1];
  void (id ? ouvrirLivre(id) : afficherAccueil()).catch(signaler);
}
window.addEventListener('hashchange', naviguer);

let invitation: (Event & { prompt(): Promise<void> }) | undefined;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  invitation = e as typeof invitation;
  $('installer').hidden = false;
});
bouton('installer', async () => {
  await invitation?.prompt();
  $('installer').hidden = true;
});

/** Le service worker donne le mode hors connexion et l'isolation, qui accélère le calcul. */
async function serviceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  await navigator.serviceWorker.register('./sw.js');
  await navigator.serviceWorker.ready;
  if (!window.crossOriginIsolated && !sessionStorage.getItem('recharge')) {
    sessionStorage.setItem('recharge', '1');
    location.reload();
    await new Promise(() => {});
  }
}

void serviceWorker()
  .catch((e) => console.warn('Service worker absent', e))
  .then(() => {
    naviguer();
    file.reveiller();
  });
