/** Types partagés par toute l'app. */

export type Cote = 'seule' | 'gauche' | 'droite';
export type Couleur = 'propre' | 'gris' | 'original';
export type EtatPage = 'attente' | 'prete' | 'a_verifier' | 'echec';

export type Reglages = {
  couleur: Couleur;
  double: boolean;
  auto: boolean;
  retirerDoigts: boolean;
  /** Reconnaître le texte en arrière-plan, après le traitement des images. */
  ocr: boolean;
  /** Codes Tesseract, par exemple ['fra'] ou ['fra', 'eng']. */
  langues: string[];
};

export type Livre = {
  id: string;
  titre: string;
  creeLe: number;
  modifieLe: number;
  reglages: Reglages;
};

/** Un mot reconnu. Coordonnées en pixels de l'image finale, origine en haut à gauche. */
export type Mot = { t: string; x0: number; y0: number; x1: number; y1: number };
/** ``base`` : ordonnée de la ligne de base. ``fin`` : dernière ligne d'un paragraphe. */
export type Ligne = { mots: Mot[]; base: number; hauteur: number; fin?: boolean };
export type Texte = { lignes: Ligne[]; langues: string[]; confiance: number };

/** Quatre coins, de 0 à 1 : haut gauche, haut droit, bas droit, bas gauche de la page. */
export type Coins = [number, number][];

export type Page = {
  id: string;
  livreId: string;
  /** Fixé au déclenchement. Une page insérée reçoit un nombre entre ses deux voisines. */
  ordre: number;
  photoId: string;
  cote: Cote;
  etat: EtatPage;
  message?: string;
  largeur?: number;
  hauteur?: number;
  /** Coins placés à la main sur la photo entière. Absents : détection automatique. */
  coins?: Coins;
  /** Quarts de tour ajoutés à la main, dans le sens horaire. */
  tour: number;
  /** Le texte reconnu est rangé à part : voir ``texte`` dans store.ts. */
  texte?: boolean;
  ocrEchec?: boolean;
  essais: number;
  /** Change à chaque nouvelle image finale. */
  version: number;
};
