// Parcours de bout en bout : node --import tsx tests/e2e/parcours.ts [--reel] (après npm run build).
// SCENARIOS=ab limite aux scénarios cités ; CHROMIUM=/chemin force le navigateur.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { preview } from 'vite';

const racine = fileURLToPath(new URL('../../', import.meta.url));
const sortie = join(racine, 'tests/sortie');
const reel = process.argv.includes('--reel');
const LONG = reel ? 600_000 : 120_000;
const pages = [1, 2, 3, 4, 5, 6].map((n) => join(sortie, `page-${n}.jpg`));
const video = join(sortie, 'camera.mjpeg');

mkdirSync(sortie, { recursive: true });
if (![video, ...pages].every((f) => existsSync(f)))
  execFileSync('python3', [join(racine, 'outils/camera_factice.py')], { stdio: 'inherit' });

const manifeste = join(racine, 'dist/models/manifest.json');
assert(existsSync(manifeste), 'dist/models/manifest.json absent : lancer les modèles puis npm run build');
const factice = JSON.parse(readFileSync(manifeste, 'utf8')).version === 'factice';
assert(!(reel && factice), '--reel demandé mais dist contient les faux modèles');
if (!reel && !factice) console.warn('Attention : dist contient les vrais modèles (sans --reel).');

const serveur = await preview({ root: racine, preview: { host: '127.0.0.1' }, logLevel: 'warn' });
const url = serveur.resolvedUrls!.local[0];
const local = '/opt/pw-browsers/chromium';
const navigateur = await chromium.launch({
  executablePath: process.env.CHROMIUM || (existsSync(local) ? local : undefined),
  channel: 'chromium',
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-video-capture=${video}`,
  ],
});

const capture = (page: Page, nom: string) => page.screenshot({ path: join(sortie, `${nom}.png`) });

async function attendre(quoi: string, condition: () => Promise<boolean>, delai = LONG) {
  const fin = Date.now() + delai;
  while (!(await condition())) {
    assert(Date.now() < fin, `Délai dépassé (${delai / 1000} s) : ${quoi}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const vignettes = (page: Page) =>
  page.locator('.vignette').evaluateAll((liste) =>
    liste.map((e) => ({
      id: e.getAttribute('data-id'),
      etat: e.getAttribute('data-etat'),
      ordre: Number(e.getAttribute('data-ordre')),
    })),
  );
const compteur = async (page: Page) =>
  Number((await page.locator('#compteur').textContent())?.match(/\d+/)?.[0]);
const nombre = (page: Page, n: number) =>
  attendre(`${n} vignettes`, async () => (await vignettes(page)).length === n);

/** Attend la fin du traitement de n pages, puis vérifie états et ordre. */
async function traitees(page: Page, n: number, echecPermis = false) {
  await attendre(`${n} pages traitées`, async () => {
    const v = await vignettes(page);
    return v.length === n && v.every((p) => p.etat !== 'attente');
  });
  const v = await vignettes(page);
  const permis = ['prete', 'a_verifier', ...(echecPermis ? ['echec'] : [])];
  assert(v.every((p) => permis.includes(p.etat!)), `États inattendus : ${v.map((p) => p.etat)}`);
  assert(
    v.every((p, i) => i === 0 || p.ordre > v[i - 1].ordre),
    `data-ordre non strictement croissant : ${v.map((p) => p.ordre)}`,
  );
  assert.equal(new Set(v.map((p) => p.id)).size, n, 'data-id en double');
}

async function isolee(page: Page) {
  // Le service worker recharge la page une fois pour obtenir l'isolation.
  await page.waitForFunction(() => window.crossOriginIsolated, undefined, { timeout: 30_000 });
  await page.waitForLoadState('load');
}

async function livre(page: Page) {
  await page.locator('#nouveau-livre').click();
  await page.locator('#importer').waitFor({ state: 'attached' });
}

async function camera(page: Page) {
  await page.locator('#ouvrir-camera').click();
  await attendre('déclencheur actif', () => page.locator('#declencher').isEnabled());
}

const scenarios: Record<string, [string, (page: Page) => Promise<void>]> = {
  a: ['import de 6 images puis PDF avec OCR', async (page) => {
    await capture(page, '1-accueil');
    await livre(page);
    await capture(page, '2-livre-vide');
    await page.locator('#importer').setInputFiles(pages);
    await traitees(page, 6);
    await capture(page, '3-relecture');
    await page.locator('#exporter').click();
    await page.locator('#ocr-export').check();
    await capture(page, '4-export');
    await page.locator('#creer-pdf').click();
    const lien = page.locator('#telecharger-pdf');
    await lien.waitFor({ timeout: LONG });
    assert((await lien.getAttribute('href'))?.startsWith('blob:'), 'lien PDF sans href blob:');
    await capture(page, '5-pdf-pret');
    const [telechargement] = await Promise.all([page.waitForEvent('download'), lien.click()]);
    const pdf = join(sortie, 'livre.pdf');
    await telechargement.saveAs(pdf);
    const textes: string[] = JSON.parse(
      execFileSync(
        'python3',
        ['-c', 'import json,sys,pypdf;print(json.dumps([p.extract_text() for p in pypdf.PdfReader(sys.argv[1]).pages]))', pdf],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(textes.length, 6, `Le PDF a ${textes.length} pages au lieu de 6`);
    textes.forEach((t, i) =>
      assert.match(t, new RegExp(`PAGE\\s*${i + 1}`, 'i'), `Page ${i + 1} du PDF, texte lu : ${t.slice(0, 120)}`),
    );
  }],
  b: ['5 déclenchements à la chaîne', async (page) => {
    await livre(page);
    await camera(page);
    await capture(page, '6-camera');
    for (let i = 0; i < 5; i++) await page.locator('#declencher').click({ timeout: 15_000 });
    await attendre('compteur à 5', async () => (await compteur(page)) === 5, 30_000);
    await page.locator('#fermer-camera').click();
    await traitees(page, 5);
    assert.equal(await compteur(page), 5);
  }],
  c: ['rechargement pendant le traitement', async (page) => {
    await livre(page);
    await page.locator('#importer').setInputFiles(pages);
    await nombre(page, 6);
    const avant = await vignettes(page);
    if (!avant.some((p) => p.etat === 'attente'))
      console.warn('  (traitement déjà fini au rechargement : reprise non exercée)');
    await page.reload();
    await isolee(page);
    await attendre('les 6 pages réaffichées sur l’écran du livre après rechargement',
      async () => (await vignettes(page)).length === 6, 30_000);
    await traitees(page, 6);
    assert.deepEqual((await vignettes(page)).map((p) => p.id), avant.map((p) => p.id), 'pages perdues ou mélangées');
    await capture(page, '7-apres-rechargement');
  }],
  d: ['mode double : une prise, deux pages', async (page) => {
    await livre(page);
    await camera(page);
    const bouton = page.locator('#mode-double');
    if ((await bouton.getAttribute('aria-pressed')) !== 'true') await bouton.click();
    assert.equal(await bouton.getAttribute('aria-pressed'), 'true', '#mode-double ne s’active pas');
    await attendre('déclencheur actif', () => page.locator('#declencher').isEnabled());
    await capture(page, '8-mode-double');
    await page.locator('#declencher').click();
    await attendre('compteur à 2', async () => (await compteur(page)) === 2, 30_000);
    await page.locator('#fermer-camera').click();
    // Les moitiés d'une page simple peuvent échouer : seul le découpage est vérifié.
    await traitees(page, 2, true);
  }],
  e: ['corrections : reprendre, insérer, déplacer, tourner, recadrer, supprimer', async (page) => {
    await livre(page);
    await page.locator('#importer').setInputFiles(pages.slice(0, 4));
    await traitees(page, 4);
    const ids = async () => (await vignettes(page)).map((v) => v.id);
    const depart = await ids();
    const ouvrir = (i: number) => page.locator('.vignette').nth(i).click();
    const fermer = () => page.locator('#page-fermer').click();
    // Tourner : largeur et hauteur s'échangent.
    await ouvrir(0);
    const taille = () =>
      page.locator('#page-image').evaluate(async (i: HTMLImageElement) => {
        await i.decode();
        return [i.naturalWidth, i.naturalHeight];
      });
    let [w, h] = [0, 0];
    await attendre('image affichée', async () => {
      [w, h] = await taille().catch(() => [0, 0]);
      return w > 0;
    }, 20_000);
    await page.locator('#page-tourner').click();
    await attendre('page tournée', async () => (await taille().catch(() => [0, 0]))[0] === h, 20_000);
    assert.deepEqual(await taille(), [h, w]);
    await capture(page, '9-page');
    // Déplacer la page 1 en position 3.
    await page.locator('#page-deplacer').click();
    await page.locator('#question-nombre').fill('3');
    await page.locator('#question-oui').click();
    await attendre('page déplacée', async () => (await ids())[2] === depart[0], 10_000);
    assert.deepEqual(await ids(), [depart[1], depart[2], depart[0], depart[3]]);
    await fermer();
    // Insérer deux photos après la première.
    await ouvrir(0);
    await page.locator('#page-inserer').click();
    for (let i = 0; i < 2; i++) await page.locator('#declencher').click();
    await attendre('compteur à 6', async () => (await compteur(page)) === 6, 30_000);
    await page.locator('#fermer-camera').click();
    await traitees(page, 6);
    const avec = await ids();
    assert.deepEqual([avec[0], ...avec.slice(3)], [depart[1], depart[2], depart[0], depart[3]]);
    // Reprendre la dernière : même place, même page.
    await ouvrir(5);
    await page.locator('#page-reprendre').click();
    await page.locator('#declencher').click();
    await page.locator('#camera').waitFor({ state: 'hidden' });
    await traitees(page, 6);
    assert.deepEqual(await ids(), avec);
    // Recadrer à la main : on tire le premier coin.
    await ouvrir(3);
    await page.locator('#page-coins').click();
    await page.locator('.coin').first().waitFor();
    // La position des coins dépend de la photo affichée.
    await attendre('photo d’origine affichée', () =>
      page.locator('#coins-image').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), 20_000);
    const coin = (await page.locator('.coin').first().boundingBox())!;
    await page.mouse.move(coin.x + 24, coin.y + 24);
    await page.mouse.down();
    await page.mouse.move(coin.x + 60, coin.y + 70, { steps: 4 });
    await capture(page, '10-coins');
    await page.mouse.up();
    await page.locator('#coins-valider').click();
    await fermer();
    await traitees(page, 6);
    // Supprimer.
    await ouvrir(1);
    await page.locator('#page-supprimer').click();
    await page.locator('#question-oui').click();
    await nombre(page, 5);
    assert.deepEqual(await ids(), avec.filter((_, i) => i !== 1));
  }],
  f: ['hors connexion après une première visite', async (page) => {
    await livre(page);
    await page.locator('#importer').setInputFiles(pages.slice(0, 1));
    await traitees(page, 1);
    await attendre('texte lu', async () =>
      (await page.locator('#etat').textContent())!.includes('texte lu') === false, 60_000);
    await page.context().setOffline(true);
    await page.reload();
    await page.locator('#importer').waitFor({ state: 'attached' });
    await page.locator('#importer').setInputFiles(pages.slice(1, 3));
    await traitees(page, 3);
    await page.locator('#exporter').click();
    await page.locator('#creer-pdf').click();
    await page.locator('#telecharger-pdf').waitFor({ timeout: LONG });
    assert(!/sans texte/.test((await page.locator('#export-etat').textContent())!), 'OCR absent hors connexion');
    await page.context().setOffline(false);
  }],
  g: ['caméra en largeur', async (page) => {
    await page.setViewportSize({ width: 915, height: 412 });
    await livre(page);
    await camera(page);
    await page.locator('#mode-double').click();
    await capture(page, '11-largeur');
    await page.locator('#declencher').click();
    await attendre('compteur à 2', async () => (await compteur(page)) === 2, 30_000);
    await page.locator('#fermer-camera').click();
  }],
  h: ['gros livre : 300 pages dans un seul PDF', async (page) => {
    await livre(page);
    await page.locator('#importer').setInputFiles(pages.slice(0, 1));
    await traitees(page, 1);
    // Copie la page 299 fois, avec une image alourdie à 700 Ko comme une vraie page.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((oui) => {
        const r = indexedDB.open('scan-livre');
        r.onsuccess = () => oui(r.result);
      });
      const lire = (nom: string, cle?: string) =>
        new Promise<any>((oui) => {
          const m = db.transaction(nom).objectStore(nom);
          const r = cle ? m.get(cle) : m.getAll();
          r.onsuccess = () => oui(r.result);
        });
      const [p] = await lire('pages'),
        image = await lire('images', p.id),
        vignette = await lire('vignettes', p.id);
      const lourde = new Blob([image, new Uint8Array(Math.max(0, 700_000 - image.size))], { type: 'image/jpeg' });
      const tx = db.transaction(['pages', 'images', 'vignettes'], 'readwrite');
      for (let i = 2; i <= 300; i++) {
        const id = `copie-${i}`;
        tx.objectStore('pages').put({ ...p, id, ordre: i });
        tx.objectStore('images').put(lourde, id);
        tx.objectStore('vignettes').put(vignette, id);
      }
      await new Promise((oui) => (tx.oncomplete = oui));
      db.close();
    });
    await page.reload();
    await nombre(page, 300);
    await page.locator('#exporter').click();
    await page.locator('#ocr-export').uncheck();
    const debut = Date.now();
    await page.locator('#creer-pdf').click();
    await page.locator('#telecharger-pdf').waitFor({ timeout: LONG });
    const memoire = await page.evaluate(() => (performance as any).memory.usedJSHeapSize / 1e6);
    console.log(`  ${await page.locator('#export-etat').textContent()} en ${(Date.now() - debut) / 1000} s, mémoire JS ${memoire.toFixed(0)} Mo`);
    assert(memoire < 150, 'Les images sont restées en mémoire');
    const [t] = await Promise.all([page.waitForEvent('download'), page.locator('#telecharger-pdf').click()]);
    const pdf = join(sortie, 'gros.pdf');
    await t.saveAs(pdf);
    const n = execFileSync('python3', ['-c', 'import sys,pypdf;print(len(pypdf.PdfReader(sys.argv[1]).pages))', pdf], { encoding: 'utf8' });
    assert.equal(Number(n), 300);
    unlinkSync(pdf);
  }],
  i: ['livre ouvert et courbé : deux pages lisibles, gauche avant droite', async (page) => {
    execFileSync('python3', [join(racine, 'outils/double_page.py')], { stdio: 'inherit' });
    await livre(page);
    await camera(page);
    await page.locator('#mode-double').click();
    await page.locator('#fermer-camera').click();
    await page.locator('#importer').setInputFiles(join(sortie, 'double.jpg'));
    await traitees(page, 2);
    for (const n of [0, 1]) {
      await page.locator('.vignette').nth(n).click();
      await page.locator('#page-image[src]').waitFor();
      await capture(page, `12-courbe-${n + 1}`);
      console.log(`  page ${n + 1} : ${await page.locator('#page-message').textContent()}`);
      await page.locator('#page-fermer').click();
    }
    await page.locator('#exporter').click();
    await page.locator('#creer-pdf').click();
    const lien = page.locator('#telecharger-texte');
    await lien.waitFor({ timeout: LONG });
    const texte = await page.evaluate(
      async () => (await fetch((document.getElementById('telecharger-texte') as HTMLAnchorElement).href)).text(),
    );
    const mots = ['facteur', 'meunier', 'barques', 'cloche'].map((m) => texte.split(m).length - 1);
    console.log(`  mots retrouvés (sur 15 chacun) : ${mots.join(', ')}`);
    assert(/PAGE 1[^]*PAGE 2/.test(texte), `Pages absentes ou inversées : ${texte.slice(0, 300)}`);
    if (reel) assert(mots.every((m) => m >= 13), 'Texte mal lu après aplatissement');
  }],
  j: ['Android : le PDF passe par la fenêtre Enregistrer, sans nouvel onglet', async (page) => {
    await livre(page);
    await page.locator('#importer').setInputFiles(pages.slice(0, 2));
    await traitees(page, 2);
    await page.locator('#exporter').click();
    await page.locator('#ocr-export').uncheck();
    await page.locator('#creer-pdf').click();
    const lien = page.locator('#telecharger-pdf');
    await lien.waitFor({ timeout: LONG });
    // La fenêtre du téléphone est remplacée par un vrai fichier du stockage privé du navigateur.
    await page.evaluate(() => {
      const w = window as any;
      Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 16) Chrome/143 Mobile' });
      w.demandes = [];
      w.reponse = 'AbortError';
      w.showSaveFilePicker = async (options: { suggestedName: string }) => {
        w.demandes.push(options.suggestedName);
        if (w.reponse) throw new DOMException('', w.reponse);
        return (await navigator.storage.getDirectory()).getFileHandle('essai.pdf', { create: true });
      };
    });
    let sorties = 0;
    page.on('download', () => sorties++);
    page.context().on('page', () => sorties++);
    const toast = page.locator('#toast'),
      demandes = () => page.evaluate(() => (window as any).demandes as string[]);
    // Fenêtre fermée sans choisir : aucun message. Autre erreur : un message qui propose Partager.
    await lien.click();
    await attendre('première demande', async () => (await demandes()).length === 1, 5000);
    assert(!/impossible/i.test((await toast.textContent()) ?? ''), 'Annuler ne doit pas afficher une erreur');
    await page.evaluate(() => ((window as any).reponse = 'NotAllowedError'));
    await lien.click();
    await attendre('message d’erreur', async () => /impossible/i.test((await toast.textContent()) ?? ''), 5000);
    await page.evaluate(() => ((window as any).reponse = ''));
    await lien.click();
    await attendre('message de fin', async () => /enregistré/i.test((await toast.textContent()) ?? ''), 10_000);
    const octets = await page.evaluate(async () => {
      const f = await (await (await navigator.storage.getDirectory()).getFileHandle('essai.pdf')).getFile();
      return Array.from(new Uint8Array(await f.arrayBuffer()));
    });
    const pdf = join(sortie, 'android.pdf');
    writeFileSync(pdf, Buffer.from(octets));
    const n = execFileSync('python3', ['-c', 'import sys,pypdf;print(len(pypdf.PdfReader(sys.argv[1]).pages))', pdf], { encoding: 'utf8' });
    assert.equal(Number(n), 2);
    assert((await demandes()).every((nom) => nom.endsWith('.pdf')), 'Nom proposé sans .pdf');
    assert.equal(sorties, 0, 'Un téléchargement ou un onglet s’est ouvert');
  }],
};

let echecs = 0;
try {
  for (const [cle, [titre, jouer]] of Object.entries(scenarios)) {
    if (!(process.env.SCENARIOS ?? 'abcdefghij').includes(cle)) continue;
    const contexte = await navigateur.newContext({
      viewport: { width: 412, height: 915 },
      hasTouch: true,
      isMobile: true,
      locale: 'fr-FR',
      permissions: ['camera'],
    });
    // tsx ajoute des appels à __name dans les fonctions envoyées au navigateur.
    await contexte.addInitScript('globalThis.__name = (f) => f');
    const page = await contexte.newPage();
    page.setDefaultTimeout(30_000);
    const erreurs: string[] = [];
    page.on('pageerror', (e) => erreurs.push(`page : ${e.stack ?? e.message}`));
    page.on('console', (m) => {
      const ou = m.location().url;
      // onnxruntime écrit ses avertissements « [W:onnxruntime » sur la sortie d'erreur.
      if (m.type() === 'error' && !/\[W:onnxruntime|^Estimating resolution/.test(m.text()) &&
        // Notes de Tesseract sur une zone au bord de l'image. Le texte lu est vérifié dans a, f et i.
        !(ou.includes('/ocr/tesseract-core') && /^Error in (box|pix)\w+:/.test(m.text())) && !ou.endsWith('favicon.ico'))
        erreurs.push(`console : ${m.text()} (${ou})`);
    });
    console.log(`(${cle}) ${titre}…`);
    try {
      await page.goto(url);
      await isolee(page);
      await page.locator('#nouveau-livre').waitFor();
      await jouer(page);
      assert.deepEqual(erreurs, [], `Erreurs dans le navigateur :\n${erreurs.join('\n')}`);
      console.log(`(${cle}) OK`);
    } catch (erreur) {
      echecs++;
      await capture(page, `echec-${cle}`).catch(() => {});
      console.error(`(${cle}) ÉCHEC : ${(erreur as Error).message}`);
      if (erreurs.length) console.error(erreurs.join('\n'));
    } finally {
      await contexte.close();
    }
  }
} finally {
  await navigateur.close();
  await new Promise((r) => serveur.httpServer.close(r));
}
process.exit(echecs ? 1 : 0);
