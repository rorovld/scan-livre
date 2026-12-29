"""Dessine un livre ouvert : deux pages courbées près de la reliure, sur une table sombre.

Écrit tests/sortie/double.jpg. Les lignes se rapprochent du centre près de la reliure, où la page
s'éloigne de l'appareil, et une ombre suit la reliure.
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

SORTIE = Path(__file__).resolve().parent.parent / "tests" / "sortie"
L, H, MARGE = 1500, 2100, 200
PHRASES = [
    "Le facteur traverse le village avant le lever du soleil.",
    "Une lampe brille encore dans la maison du meunier.",
    "Les enfants comptent les barques au bord de la rivière.",
    "Personne ne sait pourquoi la cloche sonne deux fois.",
]


def page(numero: int) -> np.ndarray:
    image = Image.new("RGB", (L, H), (244, 240, 230))
    dessin = ImageDraw.Draw(image)
    dessin.text((L / 2, 170), f"PAGE {numero}", font=ImageFont.load_default(90), fill=(25, 25, 25), anchor="mm")
    for i in range(30):
        dessin.text((130, 330 + i * 55), PHRASES[(i + numero) % 4], font=ImageFont.load_default(44), fill=(35, 35, 35))
    return np.asarray(image, dtype=np.float32)


def courber(source: np.ndarray, reliure_a_droite: bool) -> np.ndarray:
    """Chaque colonne se rapproche du centre, et se resserre, près de la reliure."""
    if not reliure_a_droite:
        return courber(source[:, ::-1], True)[:, ::-1]
    distance = np.arange(L)[::-1].astype(np.float32)
    creux = np.exp(-distance / 260)
    largeur = 1 / (1 + 0.7 * creux)  # une colonne vue de biais couvre plus de papier
    papier = np.cumsum(1 / largeur)
    colonnes = np.clip(papier / papier[-1] * (L - 1), 0, L - 1).astype(int)
    sortie = np.zeros_like(source)
    y = np.arange(H, dtype=np.float32)
    for x in range(L):
        ys = (y - H / 2) / (1 - 0.07 * creux[x]) + H / 2
        dedans = (ys >= 0) & (ys <= H - 1)
        y0 = np.clip(np.floor(ys).astype(int), 0, H - 2)
        f = np.clip(ys - y0, 0, 1)[:, None]
        colonne = source[:, colonnes[x]]
        ombre = 1 - 0.55 * np.exp(-distance[x] / 70)
        sortie[:, x] = np.where(dedans[:, None], (colonne[y0] * (1 - f) + colonne[y0 + 1] * f) * ombre, (52, 40, 32))
    return sortie


SORTIE.mkdir(parents=True, exist_ok=True)
table = np.empty((H + 2 * MARGE, 2 * L + 2 * MARGE, 3), dtype=np.float32)
table[:] = (52, 40, 32)
table[MARGE:-MARGE, MARGE : MARGE + L] = courber(page(1), True)
table[MARGE:-MARGE, MARGE + L : MARGE + 2 * L] = courber(page(2), False)
table += np.random.default_rng(1).normal(0, 3, table.shape)
Image.fromarray(np.clip(table, 0, 255).astype(np.uint8)).save(SORTIE / "double.jpg", quality=92)
