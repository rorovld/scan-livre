import assert from 'node:assert/strict';
import { test } from 'node:test';
import { texteBrut } from '../src/ocr';
import type { Ligne } from '../src/types';

const ligne = (s: string, fin?: boolean): Ligne => ({
  mots: s.split(' ').map((t) => ({ t, x0: 0, y0: 0, x1: 1, y1: 1 })),
  base: 1,
  hauteur: 1,
  fin,
});
const brut = (...lignes: Ligne[]) => texteBrut({ lignes, langues: ['fra'], confiance: 90 });

test('les lignes forment des paragraphes', () => {
  assert.equal(brut(ligne('Il était'), ligne('une fois.', true), ligne('Fin.', true)), 'Il était une fois.\n\nFin.');
});

test('un mot coupé est recollé seulement devant une minuscule', () => {
  assert.equal(brut(ligne('une biblio-'), ligne('thèque', true)), 'une bibliothèque');
  assert.equal(brut(ligne('Jean-'), ligne('Pierre', true)), 'Jean- Pierre');
  assert.equal(brut(ligne('oui -'), ligne('non', true)), 'oui - non');
});
