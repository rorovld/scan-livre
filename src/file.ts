/** File de traitement : une photo à la fois, puis l'OCR quand il n'y a plus de photo en attente. */
import { reconnaitre } from './ocr';
import * as store from './store';
import type { Page, Texte } from './types';
import type { Demande, Reponse } from './traitement.worker';

type PageFinie = Extract<Reponse, { type: 'page' }>;
class ErreurMoteur extends Error {}

const DELAI_PAGE = 180_000;
const ESSAIS_MAX = 2;

export class FileTraitement {
  /** Le livre affiché passe en premier. */
  livreCourant = '';
  /** L'OCR de fond attend : caméra ouverte ou export en cours. */
  pauseOcr = false;
  /** Durée de la dernière page, en secondes. */
  secondes = 0;
  private worker?: Worker;
  private numero = 0;
  private enMarche = false;
  private relancer = false;
  private reprise = 0;

  constructor(
    private pageChangee: (page: Page) => void,
    private etatMoteur: (texte: string, erreur: boolean) => void,
  ) {
    window.addEventListener('online', () => this.reveiller());
  }

  reveiller() {
    this.relancer = true;
    if (this.enMarche) return;
    this.enMarche = true;
    window.clearTimeout(this.reprise);
    // Un seul onglet traite les pages.
    void navigator.locks
      .request('scan-livre-file', () => this.boucle())
      .catch((erreur) => {
        console.warn('File arrêtée', erreur);
        this.etatMoteur('Traitement interrompu. Nouvel essai dans 15 s.', true);
        this.reprise = window.setTimeout(() => this.reveiller(), 15_000);
      })
      .finally(() => {
        this.enMarche = false;
        if (this.relancer && !this.reprise) this.reveiller();
      });
  }

  private async boucle() {
    this.reprise = 0;
    do {
      this.relancer = false;
      let page: Page | undefined;
      while ((page = await this.suivante())) {
        try {
          await this.traiter(page);
        } catch (erreur) {
          if (!(erreur instanceof ErreurMoteur)) throw erreur;
          this.arreterWorker();
          this.etatMoteur(
            navigator.onLine
              ? 'Le moteur ne se charge pas. Tes photos sont gardées, nouvel essai dans 15 s.'
              : 'Hors connexion : le moteur se chargera au retour du réseau. Tes photos sont gardées.',
            true,
          );
          this.relancer = false;
          this.reprise = window.setTimeout(() => this.reveiller(), 15_000);
          return;
        }
      }
      await this.ocr();
    } while (this.relancer);
  }

  private async suivante(): Promise<Page | undefined> {
    const attente = await store.pagesEnAttente();
    return attente.find((p) => p.livreId === this.livreCourant) ?? attente[0];
  }

  private async traiter(page: Page) {
    const livre = await store.livre(page.livreId),
      photo = page.photoId ? await store.photo(page.photoId) : undefined;
    if (!livre || !photo) {
      await this.echec(page, 'La photo d’origine n’existe plus.');
      return;
    }
    let essai: Page | undefined = page;
    if (page.essais >= ESSAIS_MAX) {
      await this.echec(page, 'Le calcul a échoué deux fois. La photo d’origine ira dans le PDF.');
      return;
    }
    // Compté avant le calcul : si la page fait planter l'app, elle ne bloque pas la file.
    essai = await store.modifierPage(page.id, (p) =>
      p.version === page.version ? { ...p, essais: p.essais + 1 } : undefined,
    );
    if (!essai) return;
    let finie: PageFinie;
    try {
      finie = await this.demander({
        id: ++this.numero,
        base: new URL('.', document.baseURI).href,
        photo,
        cote: page.cote,
        coins: page.coins,
        tour: page.tour,
        couleur: livre.reglages.couleur,
        retirerDoigts: livre.reglages.retirerDoigts,
      });
    } catch (erreur) {
      if (erreur instanceof ErreurMoteur) {
        await store.modifierPage(page.id, (p) => ({ ...p, essais: Math.max(0, p.essais - 1) }));
        throw erreur;
      }
      console.warn('Page non traitée', erreur);
      this.arreterWorker();
      return; // La boucle reprend cette page, jusqu'à ESSAIS_MAX.
    }
    this.secondes = finie.secondes;
    const enregistree = await store.enregistrerImage(
      page.id,
      page.version,
      finie.image,
      finie.vignette,
      {
        etat: finie.message ? 'a_verifier' : 'prete',
        message: finie.message,
        largeur: finie.largeur,
        hauteur: finie.hauteur,
      },
    );
    if (enregistree) this.pageChangee(enregistree);
  }

  private async echec(page: Page, message: string) {
    const p = await store.modifierPage(page.id, (q) => ({ ...q, etat: 'echec', message }));
    if (p) this.pageChangee(p);
  }

  private demander(demande: Demande): Promise<PageFinie> {
    this.worker ??= new Worker(new URL('./traitement.worker.ts', import.meta.url), {
      type: 'module',
    });
    const worker = this.worker;
    return new Promise((oui, non) => {
      let delai = 0;
      const armer = () => {
        window.clearTimeout(delai);
        delai = window.setTimeout(() => finir(() => non(new Error('Délai dépassé'))), DELAI_PAGE);
      };
      const finir = (suite: () => void) => {
        window.clearTimeout(delai);
        worker.onmessage = worker.onerror = null;
        suite();
      };
      armer();
      worker.onerror = (e) => finir(() => non(new Error(e.message || 'Le calcul s’est arrêté')));
      worker.onmessage = ({ data }: MessageEvent<Reponse>) => {
        if (data.type === 'moteur') {
          armer();
          this.etatMoteur(data.texte, false);
        } else if (data.id !== demande.id) return;
        else if (data.type === 'page') finir(() => oui(data));
        else
          finir(() => non(data.moteur ? new ErreurMoteur(data.message) : new Error(data.message)));
      };
      worker.postMessage(demande);
    });
  }

  private arreterWorker() {
    this.worker?.terminate();
    this.worker = undefined;
  }

  // ---- OCR

  private async ocr() {
    if (!this.livreCourant) return;
    const livre = await store.livre(this.livreCourant);
    if (!livre?.reglages.ocr) return;
    for (const p of await store.pagesDe(livre.id)) {
      if (this.pauseOcr || this.relancer || this.livreCourant !== livre.id) return;
      if (p.texte || p.ocrEchec || p.etat === 'attente' || p.etat === 'echec') continue;
      await this.lire(p, livre.reglages.langues);
    }
  }

  /** Reconnaît le texte d'une page et l'enregistre. Rend la page à jour. */
  async lire(page: Page, langues: string[], progres?: (f: number) => void): Promise<Page> {
    const image = await store.image(page.id);
    if (!image) return page;
    let texte: Texte | undefined;
    try {
      texte = await reconnaitre(image, langues, progres);
    } catch (erreur) {
      console.warn('OCR impossible', erreur);
    }
    const p = await store.enregistrerTexte(page.id, page.version, texte);
    if (p) this.pageChangee(p);
    return p ?? page;
  }
}
