/**
 * Déclenchement automatique : l'app attend un grand mouvement (la page qu'on tourne), puis une
 * image stable, puis prend la photo. La première page n'a pas besoin de mouvement.
 */
export const REGLES = {
  /** Écart moyen entre deux aperçus (0 à 255) : au-dessus, l'image bouge. */
  stable: 5,
  /** Écart d'une page qui tourne. Une petite secousse reste en dessous. */
  tourne: 14,
  /** Durée de stabilité avant la photo, en millisecondes. */
  duree: 1100,
};

export function ecart(a: Float32Array, b: Float32Array): number {
  let somme = 0;
  for (let i = 0; i < a.length; i++) somme += Math.abs(a[i] - b[i]);
  return somme / a.length;
}

export class Declencheur {
  private avant?: Float32Array;
  private derniere?: Float32Array;
  private stableDepuis = 0;
  private arme = true;

  /** Reçoit un aperçu en gris. Rend l'avancement de 0 à 1 ; à 1, il faut prendre la photo. */
  voir(vue: Float32Array, maintenant: number): number {
    const avant = this.avant;
    this.avant = vue;
    if (!avant || avant.length !== vue.length) {
      this.stableDepuis = maintenant;
      return 0;
    }
    const mouvement = ecart(vue, avant);
    if (mouvement >= REGLES.tourne) this.arme = true;
    // Une page tournée lentement change peu entre deux aperçus, mais beaucoup depuis la photo.
    if (this.derniere && ecart(vue, this.derniere) >= 2 * REGLES.tourne) this.arme = true;
    if (mouvement > REGLES.stable) this.stableDepuis = maintenant;
    if (!this.arme) return 0;
    return Math.min(1, (maintenant - this.stableDepuis) / REGLES.duree);
  }

  /** À appeler après chaque photo, automatique ou non. */
  photoPrise() {
    this.derniere = this.avant;
    this.avant = undefined;
    this.arme = false;
  }
}
