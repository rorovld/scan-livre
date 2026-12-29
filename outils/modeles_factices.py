#!/usr/bin/env python3
"""Écrit dans public/models/ un faux lot de modèles (tests uniquement). --force écrase un vrai lot."""
import json, sys
from pathlib import Path
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

DOSSIER = Path(__file__).resolve().parents[1] / 'public' / 'models'
VERSION = 'factice'
F = TensorProto.FLOAT
noeud = helper.make_node
const = lambda nom, v: numpy_helper.from_array(np.asarray(v, np.float32), nom)


def ecrire(nom, entrees, sorties, noeuds, constantes):
    graphe = helper.make_graph(
        noeuds, nom,
        [helper.make_tensor_value_info(n, F, f) for n, f in entrees.items()],
        [helper.make_tensor_value_info(n, F, f) for n, f in sorties.items()],
        constantes)
    modele = helper.make_model(graphe, opset_imports=[helper.make_opsetid('', 17)], ir_version=8)
    onnx.checker.check_model(modele)
    chemin = DOSSIER / f'{nom}.onnx'
    onnx.save(modele, chemin)
    return {'file': chemin.name, 'bytes': chemin.stat().st_size,
            'inputs': entrees, 'outputs': list(sorties)}


def gate():
    # Clair = papier. La fermeture (dilatation puis érosion) bouche les lignes de texte.
    pool = dict(kernel_shape=[5, 5], pads=[2, 2, 2, 2])
    return ecrire('gate', {'image': [1, 3, 192, 144]}, {'probability': [1, 1, 192, 144]}, [
        noeud('ReduceMean', ['image'], ['gris'], axes=[1], keepdims=1),
        noeud('MaxPool', ['gris'], ['dilate'], **pool),
        noeud('Neg', ['dilate'], ['n']),
        noeud('MaxPool', ['n'], ['m'], **pool),
        noeud('Neg', ['m'], ['ferme']),
        noeud('Sub', ['ferme', 'seuil'], ['d']),
        noeud('Mul', ['d', 'pente'], ['l']),
        noeud('Sigmoid', ['l'], ['probability']),
    ], [const('seuil', 0.55), const('pente', 30.0)])


def constante(entrees, sorties, valeurs):
    """Sorties constantes, rattachées aux entrées par un terme nul."""
    noeuds, constantes = [], [const('zero', 0.0)]
    for i, n in enumerate(entrees):
        noeuds.append(noeud('ReduceMean', [n], [f'm{i}'], keepdims=0))
    noeuds.append(noeud('Sum', [f'm{i}' for i in range(len(entrees))], ['s']))
    noeuds.append(noeud('Mul', ['s', 'zero'], ['z']))
    for n, v in valeurs.items():
        constantes.append(const(f'c_{n}', v))
        noeuds.append(noeud('Add', [f'c_{n}', 'z'], [n]))
    return noeuds, constantes


def main():
    DOSSIER.mkdir(parents=True, exist_ok=True)
    manifeste = DOSSIER / 'manifest.json'
    if (manifeste.exists() and '--force' not in sys.argv
            and json.loads(manifeste.read_text()).get('version') != VERSION):
        sys.exit('public/models contient un vrai lot de modèles ; --force pour l’écraser.')

    logits = np.array([[6.0, 0.0, 0.0, 0.0]], np.float32)
    proba = np.exp(logits) / np.exp(logits).sum()
    ent_o = {'global_view': [1, 1, 256, 256], 'patches': [1, 4, 1, 128, 128]}
    orient = ecrire('orient', ent_o, {'logits': [1, 4], 'probabilities': [1, 4]},
                    *constante(ent_o, None, {'logits': logits, 'probabilities': proba}))

    lignes, colonnes, marge = 45, 31, 0.97
    x, y = np.meshgrid(np.linspace(-marge, marge, colonnes), np.linspace(-marge, marge, lignes))
    ent_d = {'image': [1, 3, 712, 488]}
    dewarp = ecrire('dewarp', ent_d, {'grid': [1, 2, lignes, colonnes]},
                    *constante(ent_d, None, {'grid': np.stack([x, y])[None]}))

    manifeste.write_text(json.dumps({
        'schema': 'flattener-web-bundle-1', 'version': VERSION, 'precision': 'float32',
        'models': {
            'dewarp': {**dewarp, 'input_size': [712, 488], 'grid_size': [lignes, colonnes],
                       'grid_convention': 'flattener', 'tta': 'flip'},
            'gate': {**gate(), 'input_size': [192, 144]},
            'orient': {**orient, 'threshold': 0.9, 'config': {
                'global_size': 256, 'patch_size': 128, 'patches': 4,
                'page_long_side': 1024, 'energy_grid': 8, 'pad_value': 128}},
        }}, indent=2))
    print(f'Faux modèles écrits dans {DOSSIER}')


if __name__ == '__main__':
    main()
