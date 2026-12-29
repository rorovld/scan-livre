import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Declencheur, REGLES } from '../src/declencheur';
import { coinsValides, grilleDesCoins, moitie, trouverReliure } from '../src/geometrie';
import { checkGrid, render } from '../src/moteur/geometry';
import { numeroter, trier, type Rang } from '../src/ordre';
import type { Coins } from '../src/types';

const ids = (p: Rang[]) => trier(p).map((q) => q.id).join('');

test('les photos à la suite gardent leur ordre', () => {
  const p: Rang[] = [];
  for (const id of 'abcde') p.push({ id, ordre: numeroter(p, { fin: true }, 1).ordres[0] });
  assert.equal(ids([...p].reverse()), 'abcde');
});

test('1000 insertions enchaînées au même endroit restent dans l’ordre', () => {
  let p: Rang[] = [
    { id: 'A', ordre: 1 },
    { id: 'Z', ordre: 2 },
  ];
  let apres = 'A';
  const attendu = ['A'];
  for (let i = 0; i < 1000; i++) {
    const r = numeroter(p, { apres }, 2);
    if (r.renumerotees) p = p.map((q) => ({ ...q, ordre: r.renumerotees!.get(q.id)! }));
    r.ordres.forEach((ordre, k) => {
      p.push({ id: `n${i}-${k}`, ordre });
      attendu.push(`n${i}-${k}`);
    });
    apres = `n${i}-1`;
  }
  assert.deepEqual(trier(p).map((q) => q.id), [...attendu, 'Z']);
  assert.equal(new Set(p.map((q) => q.ordre)).size, p.length);
});

test('déplacer au début, au milieu et à la fin', () => {
  const p = [..."abcd"].map((id, i) => ({ id, ordre: i + 1 }));
  const placer = (place: Parameters<typeof numeroter>[1]) =>
    ids([...p, { id: 'X', ordre: numeroter(p, place, 1).ordres[0] }]);
  assert.equal(placer({ debut: true }), 'Xabcd');
  assert.equal(placer({ apres: 'b' }), 'abXcd');
  assert.equal(placer({ apres: 'd' }), 'abcdX');
});

/** Double page : fond blanc, lignes de texte, ombre de reliure en ``x``. */
function doublePage(x: number) {
  const width = 1000,
    height = 600,
    data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const texte = j % 20 < 9 && ((i > 60 && i < x - 60) || (i > x + 60 && i < 940));
      const ombre = Math.max(0, 1 - Math.abs(i - x) / 15) * 110;
      data.fill(texte ? 60 : 245 - ombre, (j * width + i) * 4, (j * width + i) * 4 + 3);
    }
  return { width, height, data };
}

test('la reliure est trouvée près du milieu, sinon on coupe au milieu', () => {
  for (const x of [440, 500, 555]) {
    const r = trouverReliure(doublePage(x));
    assert.ok(Math.abs(r - x / 1000) < 0.01, `${x} : ${r}`);
  }
  const blanche = { width: 400, height: 300, data: new Uint8ClampedArray(400 * 300 * 4).fill(240) };
  assert.equal(trouverReliure(blanche), 0.5);
});

test('les deux moitiés recouvrent toute la photo, gauche puis droite', () => {
  const image = doublePage(500);
  const g = moitie(image, 'gauche', 0.44),
    d = moitie(image, 'droite', 0.44);
  assert.equal(g.width + d.width, image.width);
  assert.deepEqual([...d.data.subarray(0, 4)], [...image.data.subarray(440 * 4, 440 * 4 + 4)]);
});

test('4 coins : la perspective retombe sur les coins et le rendu est droit', () => {
  const coins: Coins = [
    [0.2, 0.1],
    [0.85, 0.2],
    [0.9, 0.9],
    [0.1, 0.8],
  ];
  assert.ok(coinsValides(coins));
  const g = grilleDesCoins(coins);
  assert.equal(checkGrid(g), null);
  const noeud = (r: number, c: number) => [0, 1].map((k) => (g.data[(r * g.cols + c) * 2 + k] + 1) / 2);
  [noeud(0, 0), noeud(0, 30), noeud(44, 30), noeud(44, 0)].forEach((p, i) => {
    assert.ok(Math.hypot(p[0] - coins[i][0], p[1] - coins[i][1]) < 1e-9);
  });
  assert.equal(render(doublePage(500), g, 40, 30).data.length, 4800);
  assert.ok(!coinsValides([coins[1], coins[0], coins[2], coins[3]]), 'coins croisés');
});

test('déclenchement automatique : une photo par page tournée', () => {
  const d = new Declencheur(),
    vue = (v: number) => new Float32Array(100).fill(v);
  let t = 0,
    photos = 0;
  const jouer = (valeurs: number[]) => {
    for (const v of valeurs) {
      t += 200;
      if (d.voir(vue(v), t) >= 1) {
        photos++;
        d.photoPrise();
      }
    }
  };
  const calme = (v: number) => Array.from({ length: 12 }, (_, i) => v + (i % 2)); // tremblement léger
  jouer(calme(100));
  assert.equal(photos, 1, 'première page');
  jouer(calme(100));
  jouer(calme(107)); // petite secousse
  assert.equal(photos, 1, 'pas de doublon sans page tournée');
  jouer([150, 60, 170, 90]);
  assert.equal(photos, 1, 'rien pendant le mouvement');
  jouer(calme(102));
  assert.equal(photos, 2, 'deuxième page');
  assert.ok(REGLES.duree >= 1000);
});
