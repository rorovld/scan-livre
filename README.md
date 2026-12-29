# scan-livre

Photographie les pages d'un livre à la suite et récupère un seul PDF, dans l'ordre, avec du texte
cherchable. L'app est gratuite, marche hors connexion et n’envoie aucune photo sur Internet.

**Ouvrir l'app :** https://rorovld.github.io/scan-livre/ (Chrome sur Android)

## Utiliser

1. Appuie sur « Nouveau livre », puis « Scanner ».
2. Photographie les pages. « Auto » prend la photo tout seul quand la page est stable.
   « Double page » coupe la photo en deux : tiens le téléphone en largeur et place la reliure sur le
   trait.
3. Appuie sur « Terminé ». Touche une vignette pour la reprendre, la tourner, la recadrer, la déplacer
   ou insérer des pages après elle.
4. Appuie sur « PDF ».

Les photos sont écrites sur le téléphone avant tout calcul. Si l'app se ferme, le travail reprend à la
réouverture. Effacer les données du site dans Chrome supprime aussi les livres.

## Développer

```sh
npm ci
python3 outils/modeles_factices.py   # faux modèles, pour tester sans rien télécharger
npm run dev
npm test                             # logique, PDF, OCR
npm run build && npm run e2e         # parcours complets dans Chromium
```

Pour les vrais modèles, voir l'étape « Download models » de `.github/workflows/pages.yml`.

| Fichier | Rôle |
| --- | --- |
| `src/camera.ts`, `src/declencheur.ts` | Prise de vue à la chaîne, déclenchement automatique |
| `src/store.ts`, `src/ordre.ts` | Stockage (IndexedDB) et numéros des pages |
| `src/file.ts`, `src/traitement.worker.ts` | File de traitement, une page à la fois |
| `src/geometrie.ts` | Découpe de la double page, redressement par 4 coins |
| `src/ocr.ts`, `src/pdf.ts` | Texte reconnu, PDF avec couche de texte invisible |
| `src/moteur/` | Moteur de Flattener : détection, aplatissement, nettoyage |

## Licence

Apache-2.0. Le moteur vient de [Flattener](https://github.com/deveworld/flattener). Voir `NOTICE`.
