import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ecrirePdf, type PagePdf } from '../src/pdf';

// JPEG blanc de 8×8 px.
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/' +
    'wAALCAAIAAgBAREA/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/AL+AD//Z',
  'base64',
);
const PHRASE = 'Été à Noël, l’œuvre « ça » coûte 5 € — voilà… (Œ\\)';

// Boîtes proportionnées au nombre de lettres, comme sur une vraie image.
const enLigne = (mots: string[]) => {
  let x = 20;
  return mots.map((t) => {
    const x0 = x;
    x += t.length * 20 + 12;
    return { t, x0, y0: 60, x1: x - 12, y1: 100 };
  });
};

const page = (mots: string[], largeur = 1000): PagePdf => ({
  jpeg: new Blob([JPEG]),
  largeur,
  hauteur: 1500,
  texte: {
    lignes: [{ mots: enLigne(mots), base: 92, hauteur: 40 }],
    langues: ['fra'],
    confiance: 90,
  },
});

const octets = async (b: Blob) => Buffer.from(await b.arrayBuffer());

test('les positions de la table xref sont justes', async () => {
  const pdf = (await octets(ecrirePdf([page(['un']), page(['deux'])], 'Mon livre'))).toString('latin1');
  const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(pdf)![1]);
  assert.ok(pdf.startsWith('xref\n0 11\n', xref));
  const positions = [...pdf.slice(xref).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
  assert.equal(positions.length, 10);
  positions.forEach((p, i) => assert.ok(pdf.startsWith(`${i + 1} 0 obj\n`, p), `objet ${i + 1}`));
});

const python = (code: string, ...args: string[]) => execFileSync('python3', ['-I', '-c', code, ...args], { encoding: 'utf8' });
let avecPypdf = true;
try {
  python('import pypdf, pypdfium2');
} catch {
  avecPypdf = false;
}

test('lecture par pypdf et pdfium : pages, ordre, accents, titre', { skip: !avecPypdf }, async () => {
  const dossier = mkdtempSync(join(tmpdir(), 'pdf-'));
  try {
    const chemin = join(dossier, 'a.pdf');
    const pages = [page(PHRASE.split(' '), 1200), page(['deuxième', 'page']), page(['ﬁn', '中'])];
    writeFileSync(chemin, await octets(ecrirePdf(pages, 'Élève œuvre')));
    const lu = JSON.parse(
      python(
        `import sys,json,pypdf,pypdfium2 as p
r=pypdf.PdfReader(sys.argv[1],strict=True); d=p.PdfDocument(sys.argv[1])
print(json.dumps({"titre":r.metadata.title,"tailles":[list(map(float,x.mediabox[2:])) for x in r.pages],
"pypdf":[x.extract_text() for x in r.pages],"pdfium":[x.get_textpage().get_text_range() for x in d]}))`,
        chemin,
      ),
    );
    assert.equal(lu.titre, 'Élève œuvre');
    assert.deepEqual(lu.tailles[0], [673.51, 841.89]);
    for (const textes of [lu.pypdf, lu.pdfium]) {
      assert.deepEqual(textes.map((t: string) => t.trim()), [PHRASE, 'deuxième page', 'fin ?']);
    }
  } finally {
    rmSync(dossier, { recursive: true });
  }
});
