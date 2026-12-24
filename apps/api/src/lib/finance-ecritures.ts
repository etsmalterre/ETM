// The accounting entries of one compte, for Rapports › Finance (2026-12-24).
//
// READ-ONLY. The entries are read from Sage 50 by apps/sage-lecteur and written
// by routes/sage.ts into `sage_dossier` / `sage_ecriture` (migration
// 0138_sage_ecritures). This file never writes there.
//
// ⚠️ A reading REPLACES every entry of its dossier: `num_unic` is no lasting
// reference. Nothing here hands it to the browser as an id to come back with:
// an entry is found again by its compte and its year, never by a number.
//
// The link with the balance: `sage_dossier.societe` (1 ETM, 2 TRM, NULL = a
// folder that belongs to neither app) and `sage_ecriture.compte` =
// `compte_compta.numero` written as text. A dossier without a société is never
// shown by either app.

import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'

/** Where the entries on screen come from: the Sage folder and its last reading. */
export interface SourceSage {
  dossier: string
  /** ISO timestamp of the last reading of the folder. */
  lu_le: string
}

/** One other line of the mouvement an entry belongs to. */
export interface LigneMouvement {
  compte: string
  /** What kind of account it is (« Fournisseurs », « TVA déductible »…), '' when unknown. */
  nature: string
  libelle: string
  debit: number
  credit: number
  /** On a supplier or client line: when it falls due, and its lettrage once settled. */
  echeance: string | null
  lettrage: string
}

/** A document of Sage, named by its hash: its row changes at every fetch. */
export interface DocumentSage {
  empreinte: string
  nom: string
}

export interface EcritureCompte {
  /** Stable only inside one answer (a React key): rebuilt at every reading. */
  cle: string
  /** YYYY-MM-DD. */
  date: string
  journal: string
  piece: string
  libelle: string
  debit: number
  credit: number
  echeance: string | null
  lettrage: string
  date_lettrage: string | null
  analytique: string
  /** « Brouillard », « Validée »… as Sage names it. */
  statut: string
  /** The other lines of the same mouvement (supplier, TVA, bank…), in Sage's order. */
  contreparties: LigneMouvement[]
  /** The documents attached to the mouvement in Sage Business Docs. */
  documents: DocumentSage[]
}

export interface EcrituresCompte {
  /** null: no Sage folder was read for this société (or the tables are not there yet) — nothing to show, and no reason to say « aucune écriture ». */
  source: SourceSage | null
  annee: number
  ecritures: EcritureCompte[]
  totaux: { debit: number; credit: number; solde: number }
}

// ── Pure helpers ──────────────────────────────────────────────────────────

/** Plan comptable général, read by prefix: enough to tell a supplier line from
 *  a TVA line in a mouvement. The longest prefix wins. */
const NATURES: readonly [string, string][] = [
  ['4456', 'TVA déductible'],
  ['4457', 'TVA collectée'],
  ['401', 'Fournisseurs'],
  ['404', 'Fournisseurs d’immobilisations'],
  ['408', 'Factures non parvenues'],
  ['411', 'Clients'],
  ['421', 'Rémunérations dues'],
  ['431', 'Sécurité sociale'],
  ['437', 'Organismes sociaux'],
  ['512', 'Banque'],
  ['40', 'Fournisseurs'],
  ['41', 'Clients'],
  ['42', 'Personnel'],
  ['43', 'Organismes sociaux'],
  ['44', 'État'],
  ['45', 'Associés'],
  ['46', 'Débiteurs et créditeurs divers'],
  ['47', 'Comptes d’attente'],
  ['48', 'Régularisation'],
  ['51', 'Banque'],
  ['53', 'Caisse'],
  ['58', 'Virements internes'],
  ['1', 'Capitaux'],
  ['2', 'Immobilisations'],
  ['3', 'Stocks'],
  ['4', 'Tiers'],
  ['5', 'Financier'],
  ['6', 'Charges'],
  ['7', 'Produits'],
]

/** « Fournisseurs » for 401000 and for the auxiliary 40AMAZO alike. */
export function natureCompte(compte: string): string {
  const c = compte.trim()
  let best = ''
  let label = ''
  for (const [prefix, nom] of NATURES) {
    if (c.startsWith(prefix) && prefix.length > best.length) {
      best = prefix
      label = nom
    }
  }
  return label
}

/** The year asked, or the current one. Never a year Sage cannot hold. */
export function anneeDemandee(raw: unknown, maintenant: Date = new Date()): number {
  const y = Number.parseInt(String(raw ?? ''), 10)
  const courante = maintenant.getFullYear()
  if (!Number.isInteger(y) || y < 1990 || y > courante + 1) return courante
  return y
}

export interface LigneLue {
  num_mouvement: number
  num_ligne: number
  date: string
  journal: string
  compte: string
  libelle: string
  piece: string
  debit: number
  credit: number
  echeance: string | null
  lettrage: string
  date_lettrage: string | null
  analytique: string
  statut: string
}

const cents = (v: number) => Math.round(v * 100)

/** Builds the answer from the lines of the compte and every line of their
 *  mouvements. `autres` may hold the compte's own lines: they are left out of
 *  the contreparties, so a mouvement with two lines on the compte shows each
 *  one once, as an entry.
 *
 *  A mouvement is recognised by its number AND its date: nothing says Sage
 *  never gives a number again in another exercice. */
export function assemblerEcritures(
  compte: string,
  lignes: readonly LigneLue[],
  autres: readonly LigneLue[],
  libelles: ReadonlyMap<string, string> = new Map(),
  documents: ReadonlyMap<number, DocumentSage[]> = new Map(),
): Pick<EcrituresCompte, 'ecritures' | 'totaux'> {
  const cleMouvement = (l: LigneLue) => `${l.num_mouvement}|${l.date}`
  const parMouvement = new Map<string, LigneLue[]>()
  for (const l of autres) {
    if (l.compte === compte) continue
    const k = cleMouvement(l)
    const liste = parMouvement.get(k)
    if (liste) liste.push(l)
    else parMouvement.set(k, [l])
  }
  for (const liste of parMouvement.values()) liste.sort((a, b) => a.num_ligne - b.num_ligne)

  let debit = 0
  let credit = 0
  const ecritures = lignes.map((l): EcritureCompte => {
    debit += cents(l.debit)
    credit += cents(l.credit)
    return {
      cle: `${l.num_mouvement}-${l.num_ligne}-${l.date}`,
      date: l.date,
      journal: l.journal.trim(),
      piece: l.piece.trim(),
      libelle: l.libelle.trim(),
      debit: l.debit,
      credit: l.credit,
      echeance: l.echeance,
      lettrage: l.lettrage.trim(),
      date_lettrage: l.date_lettrage,
      analytique: l.analytique.trim(),
      statut: l.statut.trim(),
      contreparties: (parMouvement.get(cleMouvement(l)) ?? []).map((c) => ({
        compte: c.compte.trim(),
        nature: libelles.get(c.compte.trim()) || natureCompte(c.compte),
        libelle: c.libelle.trim(),
        debit: c.debit,
        credit: c.credit,
        echeance: c.echeance,
        lettrage: c.lettrage.trim(),
      })),
      documents: documents.get(Number(l.num_mouvement)) ?? [],
    }
  })
  return { ecritures, totaux: { debit: debit / 100, credit: credit / 100, solde: (debit - credit) / 100 } }
}

// ── Reads ─────────────────────────────────────────────────────────────────

let tablesVues = false

/** The tables arrive with migration 0138. Until it has run the screen simply
 *  has no entries: a missing table is « not read yet », never an error. Once seen,
 *  never asked again (a table does not go away). */
async function tablesPresentes(): Promise<boolean> {
  if (tablesVues) return true
  const [row] = await mpsPg()<{ ok: boolean }[]>`
    SELECT to_regclass('sage_dossier') IS NOT NULL AND to_regclass('sage_ecriture') IS NOT NULL AS ok`
  tablesVues = !!row?.ok
  return tablesVues
}

interface Dossier extends SourceSage {
  id: number
}

/** The Sage folder of a société, once it has been read at least once. */
async function dossierDeSociete(societe: number): Promise<Dossier | null> {
  if (!(await tablesPresentes())) return null
  const [d] = await mpsPg()<{ id: number; nom: string; lu_le: Date | null }[]>`
    SELECT id, nom, lu_le FROM sage_dossier WHERE societe = ${societe}`
  if (!d || !d.lu_le) return null
  return { id: Number(d.id), dossier: d.nom, lu_le: d.lu_le.toISOString() }
}

/** The columns of a line, as a fragment: dates as text, amounts as numbers. */
const colonnes = (sql: Sql) => sql`
  num_mouvement, num_ligne, to_char(date_ecriture, 'YYYY-MM-DD') AS date, journal, compte,
  libelle, piece, debit::float8 AS debit, credit::float8 AS credit,
  to_char(echeance, 'YYYY-MM-DD') AS echeance, lettrage,
  to_char(date_lettrage, 'YYYY-MM-DD') AS date_lettrage, analytique, statut`

/** Every entry of one compte of a société over a calendar year, oldest first,
 *  each with the other lines of its mouvement. `numero` is the compte as the
 *  balance knows it (`compte_compta.numero`). */
export async function ecrituresDuCompte(societe: number, numero: number, annee: number): Promise<EcrituresCompte> {
  const vide = { annee, ecritures: [], totaux: { debit: 0, credit: 0, solde: 0 } }
  const d = await dossierDeSociete(societe)
  if (!d) return { source: null, ...vide }

  const sql = mpsPg()
  const compte = String(numero)
  const du = `${annee}-01-01`
  const au = `${annee + 1}-01-01`
  const [lignes, autres, comptes] = await Promise.all([
    sql<LigneLue[]>`
      SELECT ${colonnes(sql)} FROM sage_ecriture
      WHERE iddossier = ${d.id} AND compte = ${compte} AND date_ecriture >= ${du} AND date_ecriture < ${au}
      ORDER BY date_ecriture, num_mouvement, num_ligne`,
    sql<LigneLue[]>`
      SELECT ${colonnes(sql)} FROM sage_ecriture
      WHERE iddossier = ${d.id} AND date_ecriture >= ${du} AND date_ecriture < ${au}
        AND num_mouvement IN (
          SELECT num_mouvement FROM sage_ecriture
          WHERE iddossier = ${d.id} AND compte = ${compte} AND date_ecriture >= ${du} AND date_ecriture < ${au})`,
    // The société's own class 6 and 7 accounts carry a real name: better than
    // « Charges » on the line of a mouvement spread over several of them.
    sql<{ numero: number; libelle: string | null }[]>`
      SELECT numero, libelle::text AS libelle FROM compte_compta WHERE id_societe = ${societe}`,
  ])
  const libelles = new Map<string, string>()
  for (const c of comptes) {
    const nom = (c.libelle ?? '').trim()
    if (nom) libelles.set(String(c.numero), nom)
  }
  const parMouvement = new Map<number, DocumentSage[]>()
  const mouvements = [...new Set(lignes.map((l) => Number(l.num_mouvement)))]
  if (mouvements.length) {
    const docs = await sql<{ num_mouvement: number; empreinte: string; nom: string }[]>`
      SELECT num_mouvement, empreinte, nom FROM sage_document
      WHERE iddossier = ${d.id} AND num_mouvement IN ${sql(mouvements)} ORDER BY id`
    for (const x of docs) {
      const m = Number(x.num_mouvement)
      parMouvement.set(m, [...(parMouvement.get(m) ?? []), { empreinte: x.empreinte, nom: x.nom }])
    }
  }
  return { source: { dossier: d.dossier, lu_le: d.lu_le }, annee, ...assemblerEcritures(compte, lignes, autres, libelles, parMouvement) }
}

/** What a browser may show in place; anything else is downloaded. Pure. */
export function typeDocument(b: Buffer): string | null {
  if (b.subarray(0, 1024).includes('%PDF')) return 'application/pdf'
  if (b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png'
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg'
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif'
  return null
}

/** One document of a société's Sage folder, or null: the other société's is not served. */
export async function documentSage(societe: number, empreinte: string): Promise<{ nom: string; contenu: Buffer } | null> {
  const [f] = await mpsPg()<{ nom: string; contenu: Buffer }[]>`
    SELECT x.nom, f.contenu FROM sage_document x
    JOIN sage_dossier d ON d.id = x.iddossier JOIN sage_fichier f ON f.empreinte = x.empreinte
    WHERE d.societe = ${societe} AND x.empreinte = ${empreinte} AND x.num_mouvement IS NOT NULL LIMIT 1`
  return f ?? null
}
