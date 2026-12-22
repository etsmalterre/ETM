// XImport — fixed-width accounting export (Sage "XImport.txt") for the day's
// definitive invoices. Ports the legacy WinDev FI_Facturation_ETM export.
// The same record carries the purchases: ximport-achats.ts.
//
// One invoice = one "mouvement" of exactly THREE lines, all sharing the same
// mouvement number, journal code (VT), écriture date and pièce number:
//   1. compte tiers    (client.compte, e.g. "411GANT")  — TTC, libellé = client name
//   2. compte de vente (code_comptable.numero, "707300") — HT,  libellé = code_comptable.libelle
//   3. compte de TVA   (tva.compte, "445717")            — TVA, libellé = tva.libelle_compte
//
// Sens (D/C): a facture debits the client and credits the sales + TVA accounts;
// an AVOIR reverses all three (verified against a legacy-generated file with a
// mixed facture/avoir day). An avoir also carries NO échéance date.
//
// A 0% (exonération) invoice still emits the third line: the TVA compte is
// empty, the amount is 0.00, the libellé is "Exoneration" — that's just what
// the tva row holds, so no special-casing is needed here.
//
// Every record is exactly 142 chars, CRLF-terminated (including the last line),
// pure ASCII — accents are stripped, since the legacy file is Latin-1 ASCII.

/** One invoice, already resolved to accounts / labels / rounded amounts. */
export interface XImportEntry {
  /** facture.numero — the "n° de pièce", repeated in three columns. */
  numero: number
  /** Écriture date, YYYYMMDD. */
  date: string
  /** Échéance date, YYYYMMDD. Empty string for an avoir (no échéance). */
  dateEcheance: string
  /** TYPE = 2 → reverses the D/C sens on all three lines. */
  isAvoir: boolean
  compteTiers: string
  libelleTiers: string
  compteVente: string
  libelleVente: string
  compteTva: string
  libelleTva: string
  /** Rounded to 2 decimals by the caller; ttc must equal ht + tva. */
  ht: number
  tva: number
  ttc: number
}

const RECORD_LEN = 142

// Column offsets (0-based), reverse-engineered byte-for-byte from a legacy
// XImport.txt. Every field is space-padded; unlisted columns stay blank.
const COL = {
  mouvement: 0,   // width 5, right-aligned
  journal: 5,     // width 2 — "VT" for the sales
  dateEcriture: 7,
  dateEcheance: 15,
  piece: 23,
  compte: 35,     // width 11, left-aligned
  piece2: 46,
  montantEnd: 83, // amount is "%10.2f", right-aligned, ending on this column
  sens: 84,
  piece3: 85,
  libelle: 103,   // width 34, left-aligned
  footer: 137,    // width 5 — constant "O2003"
} as const

const MONTANT_WIDTH = 10
const LIBELLE_WIDTH = 34
const LIBELLE_ECRITURE_WIDTH = 25
const PIECE3_WIDTH = 12
const COMPTE_WIDTH = 11
const FOOTER = 'O2003'

/** Latin-1 accents → ASCII, anything else non-printable → space. The legacy
 *  file writes "Tva collectee 20 %" and "Le slip Francais". */
export function stripAccents(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[ŒŒ]/g, 'OE')
    .replace(/œ/g, 'oe')
    .replace(/Æ/g, 'AE')
    .replace(/æ/g, 'ae')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
}

function place(buf: string[], at: number, value: string, width: number): void {
  const s = value.slice(0, width)
  for (let i = 0; i < s.length; i++) buf[at + i] = s[i]
}

function placeRight(buf: string[], endCol: number, value: string, width: number): void {
  const s = value.slice(-width).padStart(width, ' ')
  place(buf, endCol - width + 1, s, width)
}

/** One line of a mouvement. */
export interface MouvementLigne { compte: string; libelle: string; montant: number; sens: 'D' | 'C' }
/** Lines that balance, sharing their number, journal, date and pièce. */
export interface Mouvement {
  journal: string
  /** YYYYMMDD. */
  date: string
  /** YYYYMMDD or '', printed on the first line (the tiers) only. */
  dateEcheance: string
  piece: string
  /** The écriture's own label, 25 characters (the sales export repeats the pièce there). */
  libelle: string
  lignes: MouvementLigne[]
}

/** One 142-char accounting line. */
function record(mouvement: number, m: Mouvement, l: MouvementLigne, withEcheance: boolean): string {
  const buf = new Array<string>(RECORD_LEN).fill(' ')
  const piece = stripAccents(m.piece)

  placeRight(buf, COL.journal - 1, String(mouvement), 5)
  place(buf, COL.journal, m.journal, 2)
  place(buf, COL.dateEcriture, m.date, 8)
  if (withEcheance && m.dateEcheance) place(buf, COL.dateEcheance, m.dateEcheance, 8)
  place(buf, COL.piece, piece, COL.compte - COL.piece)
  place(buf, COL.compte, stripAccents(l.compte), COMPTE_WIDTH)
  place(buf, COL.piece2, stripAccents(m.libelle).trim(), LIBELLE_ECRITURE_WIDTH)
  placeRight(buf, COL.montantEnd, l.montant.toFixed(2), MONTANT_WIDTH)
  place(buf, COL.sens, l.sens, 1)
  place(buf, COL.piece3, piece, PIECE3_WIDTH)
  place(buf, COL.libelle, stripAccents(l.libelle).trim(), LIBELLE_WIDTH)
  place(buf, COL.footer, FOOTER, FOOTER.length)

  return buf.join('')
}

/** The file of any mouvements, numbered 1..N in the order given. */
export function buildMouvements(mouvements: readonly Mouvement[]): string {
  return mouvements.flatMap((m, i) => m.lignes.map((l, k) => `${record(i + 1, m, l, k === 0)}\r\n`)).join('')
}

/** Full XImport.txt body. Entries are emitted in the order given (the legacy
 *  export sorts by facture numero) and numbered 1..N. */
export function buildXImportFile(entries: XImportEntry[]): string {
  return buildMouvements(entries.map((entry) => {
    // Facture: debit the client, credit the sales + TVA accounts. Avoir: reverse.
    const tiersSens: 'D' | 'C' = entry.isAvoir ? 'C' : 'D'
    const contreSens: 'D' | 'C' = entry.isAvoir ? 'D' : 'C'
    const piece = String(entry.numero)
    return {
      journal: 'VT', date: entry.date, piece, libelle: piece,
      // The échéance date only ever appears on the tiers line, and never on an avoir.
      dateEcheance: entry.isAvoir ? '' : entry.dateEcheance,
      lignes: [
        { compte: entry.compteTiers, libelle: entry.libelleTiers, montant: entry.ttc, sens: tiersSens },
        { compte: entry.compteVente, libelle: entry.libelleVente, montant: entry.ht, sens: contreSens },
        { compte: entry.compteTva, libelle: entry.libelleTva, montant: entry.tva, sens: contreSens },
      ],
    }
  }))
}
