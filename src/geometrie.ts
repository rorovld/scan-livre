/** Découpe de la double page et redressement à partir de quatre coins. */
import type { Grid, Pixels } from './moteur/types';
import type { Coins } from './types';

const LARGEUR_ANALYSE = 400;

/**
 * Position de la reliure, de 0 à 1 de la largeur. Le trait affiché à l'écran la place au milieu ;
 * une bande sombre et étroite proche du milieu corrige ce repère. Sans bande nette : 0,5.
 */
export function trouverReliure(image: Pixels): number {
  const { width, height, data } = image,
    n = Math.min(LARGEUR_ANALYSE, width),
    colonnes = new Float64Array(n);
  const y0 = Math.floor(height * 0.2),
    y1 = Math.ceil(height * 0.8),
    pasY = Math.max(1, Math.floor((y1 - y0) / 200));
  for (let i = 0; i < n; i++) {
    const x = Math.min(width - 1, Math.floor(((i + 0.5) * width) / n));
    let somme = 0,
      lignes = 0;
    for (let y = y0; y < y1; y += pasY, lignes++) {
      const k = (y * width + x) * 4;
      somme += 0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2];
    }
    colonnes[i] = somme / lignes;
  }
  const lisse = colonnes.map(
    (_, i) => (colonnes[Math.max(0, i - 1)] + colonnes[i] + colonnes[Math.min(n - 1, i + 1)]) / 3,
  );
  const voisins = Math.max(3, Math.round(n * 0.05));
  let meilleur = 0.5,
    note = 0;
  for (let i = Math.ceil(n * 0.4); i <= Math.floor(n * 0.6); i++) {
    const gauche = Math.max(...lisse.subarray(Math.max(0, i - voisins), i)),
      droite = Math.max(...lisse.subarray(i + 1, i + 1 + voisins));
    // Sombre des deux côtés : le bord d'un bloc de texte n'est sombre que d'un côté.
    const creux = Math.min(gauche, droite) - lisse[i],
      ecart = Math.abs((i + 0.5) / n - 0.5);
    const valeur = creux - 100 * ecart;
    if (creux > 12 && valeur > note) {
      note = valeur;
      meilleur = (i + 0.5) / n;
    }
  }
  return meilleur;
}

/** La moitié gauche ou droite de ``image``, coupée à la reliure. */
export function moitie(image: Pixels, cote: 'gauche' | 'droite', reliure: number): Pixels {
  const coupe = Math.round(image.width * reliure),
    debut = cote === 'gauche' ? 0 : coupe,
    width = cote === 'gauche' ? coupe : image.width - coupe;
  const data = new Uint8ClampedArray(width * image.height * 4);
  for (let y = 0; y < image.height; y++) {
    const k = (y * image.width + debut) * 4;
    data.set(image.data.subarray(k, k + width * 4), y * width * 4);
  }
  return { width, height: image.height, data };
}

/** Coins utilisables : quadrilatère convexe, dans le bon sens et pas trop petit. */
export function coinsValides(coins: Coins): boolean {
  if (coins.length !== 4) return false;
  let aire = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = coins[i],
      [bx, by] = coins[(i + 1) % 4],
      [cx, cy] = coins[(i + 2) % 4];
    if ((bx - ax) * (cy - by) - (by - ay) * (cx - bx) <= 1e-5) return false;
    aire += ax * by - bx * ay;
  }
  return aire / 2 > 0.01;
}

/** Grille de rendu du moteur (coordonnées de -1 à 1) pour la perspective donnée par 4 coins. */
export function grilleDesCoins(coins: Coins, rows = 45, cols = 31): Grid {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = coins;
  // Homographie du carré unité vers le quadrilatère (Heckbert).
  const sx = x0 - x1 + x2 - x3,
    sy = y0 - y1 + y2 - y3,
    dx1 = x1 - x2,
    dx2 = x3 - x2,
    dy1 = y1 - y2,
    dy2 = y3 - y2,
    det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det,
    h = (dx1 * sy - sx * dy1) / det;
  const data = new Float64Array(rows * cols * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1),
        v = r / (rows - 1),
        w = g * u + h * v + 1;
      const x = ((x1 - x0 + g * x1) * u + (x3 - x0 + h * x3) * v + x0) / w,
        y = ((y1 - y0 + g * y1) * u + (y3 - y0 + h * y3) * v + y0) / w;
      data[(r * cols + c) * 2] = 2 * x - 1;
      data[(r * cols + c) * 2 + 1] = 2 * y - 1;
    }
  return { rows, cols, data };
}

/** Taille réduite de ``w`` × ``h`` pour ne pas dépasser ``pixels``. */
export function limiter(w: number, h: number, pixels: number): [number, number] {
  const e = Math.min(1, Math.sqrt(pixels / (w * h)));
  return [Math.max(1, Math.floor(w * e)), Math.max(1, Math.floor(h * e))];
}
