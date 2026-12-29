#!/usr/bin/env python3
"""Dessine 6 pages de livre : tests/sortie/page-N.jpg et tests/sortie/camera.mjpeg (3 s par page)."""
import io
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

SORTIE = Path(__file__).resolve().parents[1] / 'tests' / 'sortie'
IPS = 30  # cadence à laquelle Chromium lit un MJPEG
PHRASES = [
    'Le chat dort sur la chaise du jardin.',
    'La pluie tombe doucement sur la ville.',
    'Nous partirons demain matin de bonne heure.',
    'Elle ouvre le livre et commence à lire.',
    'Le boulanger prépare son pain chaque nuit.',
    'Les enfants jouent près de la grande fontaine.',
    'Un vieux bateau attend dans le port.',
    'La montagne est couverte de neige blanche.',
]


def police(taille):
    for nom in ('DejaVuSerif.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf',
                '/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf'):
        try:
            return ImageFont.truetype(nom, taille)
        except OSError:
            pass
    return ImageFont.load_default(taille)


def page(numero):
    image = Image.new('RGB', (1280, 960), (38, 30, 26))
    d = ImageDraw.Draw(image)
    d.rectangle((315, 45, 965, 915), fill=(246, 244, 238))
    d.text((640, 150), f'PAGE {numero}', font=police(96), fill=(15, 15, 15), anchor='mm')
    for i in range(14):
        d.text((365, 270 + 44 * i), PHRASES[(numero + i) % len(PHRASES)],
               font=police(24), fill=(25, 25, 25))
    return image


def main():
    SORTIE.mkdir(parents=True, exist_ok=True)
    with open(SORTIE / 'camera.mjpeg', 'wb') as video:
        for n in range(1, 7):
            image = page(n)
            image.save(SORTIE / f'page-{n}.jpg', quality=92)
            trame = io.BytesIO()
            image.save(trame, 'JPEG', quality=85)
            video.write(trame.getvalue() * (3 * IPS))
    print(f'6 pages et camera.mjpeg écrits dans {SORTIE}')


if __name__ == '__main__':
    main()
