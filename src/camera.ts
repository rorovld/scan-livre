// Adapté de Flattener (camera.ts), licence Apache-2.0 : la caméra reste ouverte entre deux photos.
import {
  containVideo,
  guidance,
  previewInPhoto,
  smoothOutline,
  type Gray,
  type Guidance,
} from './moteur/camera-outline';
import type { CameraReply, CameraRequest, PageOutline } from './moteur/types';
import { Declencheur } from './declencheur';
import { limiter } from './geometrie';

const $ = <T extends Element>(id: string) => document.getElementById(id) as unknown as T;
const PIXELS_MAX = 12_600_000;

type Appareil = {
  getPhotoCapabilities(): Promise<{
    imageWidth?: { max?: number };
    imageHeight?: { max?: number };
  }>;
  takePhoto(reglages?: { imageWidth?: number; imageHeight?: number }): Promise<Blob>;
};
const ClasseAppareil = (
  globalThis as unknown as { ImageCapture?: new (piste: MediaStreamTrack) => Appareil }
).ImageCapture;

const CONSEILS: Record<Guidance, string> = {
  none: 'Vise une page',
  shape: 'Vise une seule page',
  clipped: 'Recule : la page est coupée',
  close: 'Recule un peu',
  small: 'Approche-toi de la page',
  tilted: 'Tiens le téléphone bien à plat',
  ok: 'Page trouvée',
};

export type OptionsCamera = {
  double: boolean;
  auto: boolean;
  /** Une seule photo, puis la caméra se ferme (page à reprendre). */
  unique?: boolean;
  titre?: string;
  /** Enregistre la photo. La photo suivante attend la fin de l'écriture. */
  photo: (blob: Blob) => Promise<number>;
  reglage: (r: { double?: boolean; auto?: boolean }) => void;
  ferme: () => void;
};

const avecDelai = <T>(p: Promise<T>, ms: number) =>
  Promise.race([
    p,
    new Promise<T>((_, non) => window.setTimeout(() => non(new Error('délai')), ms)),
  ]);

function enGris(source: CanvasImageSource, w: number, h: number, long: number): Gray {
  const e = long / Math.max(w, h),
    toile = document.createElement('canvas');
  toile.width = Math.max(1, Math.round(w * e));
  toile.height = Math.max(1, Math.round(h * e));
  const ctx = toile.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, toile.width, toile.height);
  const px = ctx.getImageData(0, 0, toile.width, toile.height).data,
    data = new Float32Array(toile.width * toile.height);
  for (let i = 0; i < data.length; i++)
    data[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  return { width: toile.width, height: toile.height, data };
}

async function ajuster(blob: Blob) {
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    const { width, height } = bitmap,
      gris = enGris(bitmap, width, height, 256);
    if (width * height <= PIXELS_MAX) return { blob, gris };
    const toile = document.createElement('canvas');
    [toile.width, toile.height] = limiter(width, height, PIXELS_MAX);
    toile.getContext('2d')!.drawImage(bitmap, 0, 0, toile.width, toile.height);
    return { blob: await enJpeg(toile, 0.93), gris };
  } finally {
    bitmap.close();
  }
}

const enJpeg = (toile: HTMLCanvasElement, qualite: number) =>
  new Promise<Blob>((oui, non) =>
    toile.toBlob((b) => (b ? oui(b) : non(new Error('Photo illisible'))), 'image/jpeg', qualite),
  );

export class Camera {
  private dialogue = $<HTMLDialogElement>('camera');
  private video = $<HTMLVideoElement>('video');
  private trace = $<SVGPathElement>('contour');
  private calque = $<HTMLElement>('calque');
  private bouton = $<HTMLButtonElement>('declencher');
  private toile = document.createElement('canvas');
  private ctx = this.toile.getContext('2d', { willReadFrequently: true })!;
  private options!: OptionsCamera;
  private flux?: MediaStream;
  private detecteur?: Worker;
  private occupe = false;
  private session = 0;
  private boucle = 0;
  private contour: PageOutline | null = null;
  private contourLe = 0;
  private enPrise = false;
  private enFermeture = false;
  private prise: Promise<unknown> = Promise.resolve();
  private declencheur = new Declencheur();
  private modePhoto = new Map<string, 'max' | 'defaut' | 'non'>();
  private veille?: { release(): Promise<void> };
  private lampe = false;

  constructor() {
    this.bouton.onclick = () => void this.prendre();
    $<HTMLButtonElement>('fermer-camera').onclick = () => void this.fermer();
    $<HTMLButtonElement>('camera-reessayer').onclick = () => void this.demarrer();
    $<HTMLButtonElement>('mode-double').onclick = () => {
      this.options.double = !this.options.double;
      this.options.reglage({ double: this.options.double });
      this.afficherModes();
      void this.orienter();
    };
    $<HTMLButtonElement>('mode-auto').onclick = () => {
      this.options.auto = !this.options.auto;
      this.options.reglage({ auto: this.options.auto });
      this.declencheur = new Declencheur();
      this.afficherModes();
    };
    $<HTMLButtonElement>('lampe').onclick = () => void this.allumer(!this.lampe);
    this.dialogue.addEventListener('cancel', (e) => {
      e.preventDefault();
      void this.fermer();
    });
    // Une télécommande Bluetooth ou un clavier envoie Entrée ou Espace.
    this.dialogue.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        void this.prendre();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!this.dialogue.open) return;
      if (document.hidden) this.arreter();
      else void this.demarrer();
    });
    window.addEventListener('pagehide', () => this.arreter());
    this.video.addEventListener('resize', () => this.placer());
    new ResizeObserver(() => this.placer()).observe($('viseur'));
  }

  get ouverte() {
    return this.dialogue.open;
  }

  ouvrir(options: OptionsCamera, total: number) {
    if (this.dialogue.open) return;
    this.options = options;
    this.compter(total);
    $('camera-titre').textContent = options.titre ?? '';
    $<HTMLImageElement>('derniere').hidden = true;
    $<HTMLElement>('mode-double').hidden = !!options.unique;
    $<HTMLElement>('mode-auto').hidden = !!options.unique;
    this.declencheur = new Declencheur();
    this.afficherModes();
    this.dialogue.showModal();
    void this.orienter();
    void this.demarrer();
  }

  async fermer() {
    if (!this.dialogue.open || this.enFermeture) return;
    this.enFermeture = true;
    await this.prise; // Une photo en cours n'est jamais perdue.
    this.enFermeture = false;
    this.arreter();
    this.dialogue.close();
    try {
      (screen.orientation as unknown as { unlock?(): void }).unlock?.();
      if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      /* Rien à défaire. */
    }
    this.options.ferme();
  }

  private compter(n: number) {
    $('compteur').textContent = `${n} page${n > 1 ? 's' : ''}`;
  }

  private afficherModes() {
    const { double, auto, unique } = this.options;
    $('mode-double').setAttribute('aria-pressed', String(double && !unique));
    $('mode-auto').setAttribute('aria-pressed', String(auto && !unique));
    this.dialogue.classList.toggle('double', double && !unique);
    $<HTMLElement>('decompte').style.setProperty('--avance', '0');
  }

  /** En double page, le téléphone se tient en largeur, même si la rotation est bloquée. */
  private async orienter() {
    try {
      const ecran = screen.orientation as unknown as {
        lock?(o: string): Promise<void>;
        unlock?(): void;
      };
      if (this.options.double && !this.options.unique) {
        if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
        await ecran.lock?.('landscape');
      } else {
        ecran.unlock?.();
        if (document.fullscreenElement) await document.exitFullscreen();
      }
    } catch {
      /* L'app marche aussi sans rotation forcée. */
    }
  }

  private dire(texte: string) {
    if ($('camera-etat').textContent !== texte) $('camera-etat').textContent = texte;
  }

  private arreter() {
    this.session++;
    window.clearInterval(this.boucle);
    this.detecteur?.terminate();
    this.detecteur = undefined;
    this.occupe = false;
    this.flux?.getTracks().forEach((p) => p.stop());
    this.flux = undefined;
    this.video.srcObject = null;
    this.bouton.disabled = true;
    this.enPrise = false;
    this.lampe = false;
    this.effacer();
    void this.veille?.release().catch(() => {});
    this.veille = undefined;
  }

  private async demarrer() {
    this.arreter();
    const session = this.session;
    $<HTMLElement>('camera-erreur').hidden = true;
    this.dire('Ouverture de la caméra…');
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error('Ce navigateur ne peut pas ouvrir la caméra. Utilise Chrome.');
      const flux = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 2560 },
          height: { ideal: 1920 },
          frameRate: { ideal: 24, max: 30 },
        },
      });
      if (session !== this.session) {
        flux.getTracks().forEach((p) => p.stop());
        return;
      }
      this.flux = flux;
      this.video.srcObject = flux;
      await this.video.play();
      if (session !== this.session) return;
      const piste = flux.getVideoTracks()[0];
      piste.addEventListener('ended', () => {
        if (session === this.session) this.echouer('La caméra s’est arrêtée.');
      });
      const capacites = (piste.getCapabilities?.() ?? {}) as { torch?: boolean };
      $<HTMLElement>('lampe').hidden = !capacites.torch;
      $('lampe').setAttribute('aria-pressed', 'false');
      this.bouton.disabled = false;
      this.dire('Vise une page');
      this.placer();
      this.lancerDetecteur(session);
      this.boucle = window.setInterval(() => this.regarder(), 200);
      try {
        const verrou = await navigator.wakeLock?.request('screen');
        if (session === this.session) this.veille = verrou;
        else void verrou?.release();
      } catch {
        /* L'écran pourra s'éteindre. */
      }
    } catch (erreur) {
      if (session !== this.session) return;
      const nom = erreur instanceof DOMException ? erreur.name : '';
      this.echouer(
        nom === 'NotAllowedError'
          ? 'L’accès à la caméra est refusé. Autorise-la dans les réglages du site, à gauche de l’adresse.'
          : nom === 'NotFoundError'
            ? 'Aucune caméra trouvée.'
            : nom === 'NotReadableError'
              ? 'Une autre application utilise la caméra. Ferme-la et réessaie.'
              : erreur instanceof Error && !nom
                ? erreur.message
                : 'La caméra ne s’ouvre pas. Réessaie.',
      );
    }
  }

  private echouer(message: string) {
    this.arreter();
    $<HTMLElement>('camera-erreur').hidden = false;
    $('camera-erreur-texte').textContent = message;
    this.dire('');
  }

  private async allumer(oui: boolean) {
    try {
      await this.flux?.getVideoTracks()[0]?.applyConstraints({
        advanced: [{ torch: oui } as MediaTrackConstraintSet],
      });
      this.lampe = oui;
      $('lampe').setAttribute('aria-pressed', String(oui));
    } catch {
      this.dire('La lampe ne répond pas');
    }
  }

  // ---- Contour en direct et déclenchement automatique

  private lancerDetecteur(session: number) {
    const abandonner = () => {
      if (session !== this.session) return;
      this.detecteur?.terminate();
      this.detecteur = undefined;
      this.effacer();
    };
    try {
      const d = (this.detecteur = new Worker(new URL('./moteur/camera.worker.ts', import.meta.url), {
        type: 'module',
      }));
      this.occupe = true; // Libre quand le modèle est prêt.
      d.onerror = abandonner;
      d.onmessage = ({ data }: MessageEvent<CameraReply>) => {
        if (session !== this.session) return;
        if (data.type === 'ready') this.occupe = false;
        else if (data.type === 'outline') {
          this.occupe = false;
          if (!this.enPrise && data.width === this.video.videoWidth) this.dessiner(data.outline);
        } else if (data.type === 'error') abandonner();
      };
      d.postMessage({
        type: 'load',
        base: new URL('.', document.baseURI).href,
      } satisfies CameraRequest);
    } catch {
      abandonner();
    }
  }

  private regarder() {
    if (this.enPrise || this.video.readyState < 2 || !this.video.videoWidth) return;
    const w = this.video.videoWidth,
      h = this.video.videoHeight;
    if (this.contour && performance.now() - this.contourLe > 1500) this.effacer();
    if (this.options.auto && !this.options.unique) {
      const avance = this.declencheur.voir(enGris(this.video, w, h, 64).data, performance.now());
      $<HTMLElement>('decompte').style.setProperty('--avance', String(avance));
      if (avance >= 1) {
        void this.prendre();
        return;
      }
    }
    if (!this.detecteur || this.occupe) return;
    const e = Math.min(1, 480 / Math.max(w, h));
    this.toile.width = Math.max(1, Math.round(w * e));
    this.toile.height = Math.max(1, Math.round(h * e));
    this.ctx.drawImage(this.video, 0, 0, this.toile.width, this.toile.height);
    const image = this.ctx.getImageData(0, 0, this.toile.width, this.toile.height);
    this.occupe = true;
    this.detecteur.postMessage(
      { type: 'frame', image, width: w, height: h } satisfies CameraRequest,
      [image.data.buffer],
    );
  }

  private effacer() {
    this.contour = null;
    this.trace.setAttribute('d', '');
    this.dialogue.classList.remove('trouvee');
  }

  private dessiner(contour: PageOutline | null) {
    if (this.options.double && !this.options.unique) {
      this.effacer();
      this.dire('Place la reliure sur le trait');
      return;
    }
    const conseil = guidance(contour, this.video.videoWidth / Math.max(1, this.video.videoHeight));
    if (!contour) this.effacer();
    else {
      this.contour = smoothOutline(this.contour, contour);
      this.contourLe = performance.now();
      this.trace.setAttribute(
        'd',
        this.contour.points.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ') + 'Z',
      );
      this.dialogue.classList.toggle('trouvee', conseil === 'ok');
    }
    this.dire(CONSEILS[conseil]);
  }

  private placer() {
    if (!this.video.videoWidth) return;
    const cadre = $<HTMLElement>('viseur'),
      b = containVideo(
        cadre.clientWidth,
        cadre.clientHeight,
        this.video.videoWidth,
        this.video.videoHeight,
      );
    $('calque-svg').setAttribute('viewBox', `0 0 ${this.video.videoWidth} ${this.video.videoHeight}`);
    Object.assign(this.calque.style, {
      width: `${b.width}px`,
      height: `${b.height}px`,
      left: `${b.left}px`,
      top: `${b.top}px`,
    });
  }

  // ---- Prise de vue

  private async photoEntiere(max: boolean) {
    const piste = this.flux?.getVideoTracks()[0];
    if (!piste || !ClasseAppareil) return null;
    try {
      const appareil = new ClasseAppareil(piste);
      let reglages = {};
      if (max) {
        const c = await avecDelai(appareil.getPhotoCapabilities(), 3000);
        if (c.imageWidth?.max && c.imageHeight?.max)
          reglages = { imageWidth: c.imageWidth.max, imageHeight: c.imageHeight.max };
      }
      return await ajuster(await avecDelai(appareil.takePhoto(reglages), 8000));
    } catch {
      return null;
    }
  }

  /** Certains téléphones prennent la photo avec un autre objectif que l'aperçu : on compare. */
  private async photoCommeApercu() {
    const apercu = enGris(this.video, this.video.videoWidth, this.video.videoHeight, 64);
    const id = this.flux?.getVideoTracks()[0]?.getSettings().deviceId ?? '';
    let mode = this.modePhoto.get(id) ?? 'max';
    while (mode !== 'non') {
      const p = await this.photoEntiere(mode === 'max');
      if (!p) return null;
      const r = previewInPhoto(apercu, p.gris);
      if (r.score < 0.5 || Math.abs(r.scale - 1) <= 0.1) return p.blob;
      mode = mode === 'max' ? 'defaut' : 'non';
      this.modePhoto.set(id, mode);
    }
    return null;
  }

  private async prendre() {
    if (!this.flux || this.enPrise || this.bouton.disabled) return;
    const prise = this.prendrePhoto();
    this.prise = prise;
    if ((await prise) && this.options.unique) await this.fermer();
  }

  private async prendrePhoto(): Promise<boolean> {
    const session = this.session,
      options = this.options;
    this.enPrise = true;
    this.bouton.disabled = true;
    this.dialogue.classList.add('prise');
    this.dire('Ne bouge pas…');
    try {
      let blob = await this.photoCommeApercu();
      if (session !== this.session) return false;
      if (!blob) {
        this.toile.width = this.video.videoWidth;
        this.toile.height = this.video.videoHeight;
        this.ctx.drawImage(this.video, 0, 0);
        blob = await enJpeg(this.toile, 0.95);
      }
      navigator.vibrate?.(40);
      this.declencheur.photoPrise();
      // La photo est écrite sur le téléphone avant que le bouton redevienne actif.
      this.compter(await options.photo(blob));
      if (options.unique) return true;
      const vue = $<HTMLImageElement>('derniere'),
        ancienne = vue.src;
      vue.src = URL.createObjectURL(blob);
      vue.hidden = false;
      if (ancienne.startsWith('blob:')) URL.revokeObjectURL(ancienne);
      this.dire(options.auto ? 'Photo prise. Tourne la page' : 'Photo prise');
      return true;
    } catch (erreur) {
      const plein = erreur instanceof DOMException && erreur.name === 'QuotaExceededError';
      this.dire(plein ? 'Stockage plein : photo non gardée' : 'Photo ratée. Réessaie');
      navigator.vibrate?.([80, 60, 80]);
      return false;
    } finally {
      this.dialogue.classList.remove('prise');
      if (session === this.session) {
        this.enPrise = false;
        this.bouton.disabled = false;
      }
    }
  }
}
