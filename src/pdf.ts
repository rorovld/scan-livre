// Écrivain PDF minimal, adapté de deveworld/flattener (web/src/pdf.ts, Apache-2.0).
import type { Texte } from './types';

export type PagePdf = { jpeg: Blob; largeur: number; hauteur: number; texte?: Texte };

const GRAND_COTE = 841.89;

// Chasses Helvetica (AFM), en millièmes : ASCII 32 à 126.
const ASCII = (
  '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 ' +
  '1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 ' +
  '333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'
).split(' ').map(Number);

// Codes WinAnsi 0x80 à 0x9F qui diffèrent d'Unicode (espace = code libre).
const HAUT = '€ ‚ƒ„…†‡ˆ‰Š‹Œ Ž  ‘’“”•–—˜™š›œ žŸ';

const AUTRES: Record<string, number> = {};
for (const [signes, chasse] of [
  ['‘’‚', 222], ['“”„‹›¨´¯¸ˆ˜²³¹¡', 333], ['«»–€†‡ƒ§µ¢£¤¥ßøðþ', 556], ['—…‰™ŒÆ', 1000], ['œ', 944], ['æ', 889],
  ['•', 350], ['°', 400], ['·\u00a0', 278], ['×÷±¬', 584], ['©®', 737], ['½¼¾', 834], ['¿', 611], ['ª', 370], ['º', 365],
  ['¶', 537], ['¦', 260], ['Ø', 778], ['Ð', 722], ['Þ', 667], ['ìíîï', 278],
] as const) for (const s of signes) AUTRES[s] = chasse;

function codeWinAnsi(c: string): number | undefined {
  const u = c.charCodeAt(0);
  if ((u >= 32 && u <= 126) || (u >= 160 && u <= 255)) return u;
  const i = HAUT.indexOf(c);
  return i >= 0 && c !== ' ' ? 128 + i : undefined;
}

function chasse(c: string): number {
  // Une lettre accentuée a la chasse de sa lettre de base (sauf les exceptions ci-dessus).
  return AUTRES[c] ?? ASCII[c.normalize('NFD').charCodeAt(0) - 32] ?? 556;
}

/** Chaîne PDF en ASCII pur et sa largeur en millièmes. */
function encoder(mot: string): { chaine: string; large: number } {
  let chaine = '';
  let large = 0;
  for (const signe of mot.normalize('NFC')) {
    // Les ligatures (ﬁ, ﬂ) et autres formes de compatibilité sont décomposées.
    const formes = codeWinAnsi(signe) === undefined ? signe.normalize('NFKC') : signe;
    for (let c of formes) {
      let code = codeWinAnsi(c);
      if (code === undefined) [c, code] = ['?', 63];
      large += chasse(c);
      if (code > 126) chaine += `\\${code.toString(8).padStart(3, '0')}`;
      else chaine += c === '(' || c === ')' || c === '\\' ? `\\${c}` : c;
    }
  }
  return { chaine, large };
}

const n = (v: number) => v.toFixed(2);

/** Texte invisible, placé sur les mots de l'image. */
function coucheTexte(texte: Texte, echelle: number, hauteurPage: number): string {
  let sortie = '';
  for (const ligne of texte.lignes) {
    const corps = Math.max(1, ligne.hauteur * echelle);
    const y = n(hauteurPage - ligne.base * echelle);
    const etirer = (large: number, points: number) => n(Math.max(1, (100000 * points) / (large * corps)));
    sortie += `\nBT 3 Tr /F1 ${n(corps)} Tf`;
    ligne.mots.forEach((mot, i) => {
      const { chaine, large } = encoder(mot.t);
      if (!large) return;
      sortie += ` 1 0 0 1 ${n(mot.x0 * echelle)} ${y} Tm ${etirer(large, (mot.x1 - mot.x0) * echelle)} Tz (${chaine}) Tj`;
      const suivant = ligne.mots[i + 1];
      // Une vraie espace, étirée sur l'intervalle jusqu'au mot suivant.
      if (suivant) sortie += ` ${etirer(278, (suivant.x0 - mot.x1) * echelle)} Tz ( ) Tj`;
    });
    sortie += ' ET';
  }
  return sortie;
}

function utf16Hex(s: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0');
  return `<${hex.toUpperCase()}>`;
}

/** Les JPEG restent des Blob : ils ne sont jamais lus en mémoire. */
export function ecrirePdf(pages: PagePdf[], titre: string): Blob {
  const morceaux: BlobPart[] = [];
  const positions: number[] = [];
  let longueur = 0;
  // Toutes les chaînes sont en ASCII : leur longueur est leur nombre d'octets.
  const ecrire = (m: string | Blob | Uint8Array<ArrayBuffer>) => {
    morceaux.push(m);
    longueur += typeof m === 'string' || m instanceof Uint8Array ? m.length : m.size;
  };
  const objet = (id: number, ...corps: (string | Blob)[]) => {
    positions[id] = longueur;
    ecrire(`${id} 0 obj\n`);
    corps.forEach(ecrire);
    ecrire('\nendobj\n');
  };

  // 1 catalogue, 2 arbre des pages, 3 police, 4 infos, puis 3 objets par page.
  const idPage = (i: number) => 5 + 3 * i;
  ecrire('%PDF-1.4\n');
  ecrire(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  objet(1, '<< /Type /Catalog /Pages 2 0 R >>');
  objet(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${idPage(i)} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  objet(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objet(4, `<< /Title ${utf16Hex(titre)} >>`);
  pages.forEach((page, i) => {
    const id = idPage(i);
    const echelle = GRAND_COTE / Math.max(page.largeur, page.hauteur);
    const l = n(page.largeur * echelle);
    const h = n(page.hauteur * echelle);
    const contenu =
      `q ${l} 0 0 ${h} 0 0 cm /Im0 Do Q` +
      (page.texte ? coucheTexte(page.texte, echelle, page.hauteur * echelle) : '');
    objet(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${l} ${h}] ` +
        `/Resources << /Font << /F1 3 0 R >> /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`,
    );
    objet(id + 1, `<< /Length ${contenu.length} >>\nstream\n${contenu}\nendstream`);
    objet(
      id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${page.largeur} /Height ${page.hauteur} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.size} >>\nstream\n`,
      page.jpeg,
      '\nendstream',
    );
  });
  const total = 4 + 3 * pages.length;
  const xref = longueur;
  ecrire(`xref\n0 ${total + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= total; id++) ecrire(`${String(positions[id]).padStart(10, '0')} 00000 n \n`);
  ecrire(`trailer\n<< /Size ${total + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(morceaux, { type: 'application/pdf' });
}
