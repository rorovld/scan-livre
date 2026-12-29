/** Numéros d'ordre des pages : à la fin par défaut, ou juste après une page donnée. */

export type Rang = { id: string; ordre: number };
/** Où placer des pages : à la fin, au début, ou après la page de cet identifiant. */
export type Place = { fin: true } | { debut: true } | { apres: string };

/** Sous cet écart, la précision des nombres ne suffit plus : on renumérote. */
const ECART_MIN = 1e-7;
/** Les insertions avancent à petits pas, pour enchaîner beaucoup de photos au même endroit. */
const PAS = 1024;

export function trier<T extends Rang>(pages: T[]): T[] {
  return [...pages].sort((a, b) => a.ordre - b.ordre || (a.id < b.id ? -1 : 1));
}

/**
 * Les numéros de ``n`` nouvelles pages. ``renumerotees`` donne les nouveaux numéros des pages
 * existantes quand il n'y a plus de place entre deux voisines.
 */
export function numeroter(
  pages: Rang[],
  place: Place,
  n: number,
): { ordres: number[]; renumerotees?: Map<string, number> } {
  const suite = trier(pages);
  let i = suite.length; // position d'insertion
  if ('debut' in place) i = 0;
  else if ('apres' in place) {
    const trouve = suite.findIndex((p) => p.id === place.apres);
    if (trouve >= 0) i = trouve + 1;
  }
  if (i === suite.length) {
    const debut = suite.length ? Math.floor(suite[suite.length - 1].ordre) + 1 : 1;
    return { ordres: Array.from({ length: n }, (_, k) => debut + k) };
  }
  const avant = i ? suite[i - 1].ordre : suite[0].ordre - 1,
    pas = (suite[i].ordre - avant) / (n * PAS);
  if (pas > ECART_MIN)
    return { ordres: Array.from({ length: n }, (_, k) => avant + pas * (k + 1)) };
  return {
    ordres: Array.from({ length: n }, (_, k) => i + 1 + k),
    renumerotees: new Map(suite.map((p, k) => [p.id, k < i ? k + 1 : k + 1 + n])),
  };
}
