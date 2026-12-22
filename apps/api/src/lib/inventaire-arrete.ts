// The arrêtés of the yearly inventory: reads and writes (native PostgreSQL,
// migration 0103_inventaire). Pure rules in lib/inventaire.ts, the valuation
// in lib/valorisation-stock.ts, routes in routes/inventaire.ts.
//
// AN ARRÊTÉ IS ALL OR NOTHING. `arreter()` values the stock, renders the
// three documents from the lines it is about to freeze, then writes in ONE
// transaction: the header, the four états, the lines, the 4 rows of
// `inventaire_compta` (what variation-stock.ts takes as the base of the next
// year, in kg, `unite = 1`, like the 31/12/2025 row) and the three PDFs in
// `ged`. So an arrêté always has its documents, and a document always says
// what its arrêté froze.
//
// FIGURES BY FOUR, DOCUMENTS BY THREE (lib/inventaire.ts): the two tombé de
// métier états keep their own figures, lines and compta rows, and print as
// ONE document. A WinDev closing has two tombé de métier PDFs in its archive:
// `documentInventaire()` serves them as one, disponible first.
//
// ONE PER YEAR, LOCKED WHEN ITS YEAR IS OVER (Vincent, 2026-12-05). Until
// then the year's inventory lists its PROBLEMS (read on its frozen lines);
// each is corrected in the ERP (MFProd for the escrime) and the inventory REGENERATED (`regenerer()`:
// same date, same id, everything replaced in one transaction), or marked
// « vérifié ». A verification belongs to the stock item, not to the
// inventory: nothing here deletes one but `deverifier()`.

import type { Sql } from 'postgres'
import { PDFDocument } from 'pdf-lib'
import { mpsPg } from './mps-pg.js'
import { ecrireFichier } from './fichier-binaire.js'
import { aujourdhuiParis } from './rh-depart.js'
import {
  valoriserStockDetail, libelleTranche,
} from './valorisation-stock.js'
import { lignesEscrime } from './inventaire-escrime.js'
import {
  DOCS_INVENTAIRE, DOCUMENTS, TYPES_INVENTAIRE, TYPE_STOCK, anneeDe, estVerrouille, etatDepuisLignes,
  jjmmaaaa, lignesDuDocument, lireCleProbleme, nomDocument, ordreImpression, problemesDesLignes, resteAVerifier,
  totalDesEtats, versLigneInventaire,
  type ControleInventaire, type DocInventaire, type EtatInventaire, type Inventaire, type LigneControlee,
  type LigneInventaire, type LigneStock, type Montants, type ProblemeInventaire, type TypeInventaire,
  type UniteEscrime, type Verification,
} from './inventaire.js'
import { rendreInventairePdf } from './inventaire-pdf.js'

/** ETS Malterre. TRM's inventory is not built (2026-12-05): the tables carry
 *  `idsociete` so it can come without a migration of the existing rows. */
const SOCIETE = 1

// ── Verifications ────────────────────────────────────────────────────────

/** Every « vérifié », by `cleProbleme`. A small table: one row per problem a
 *  person looked at and found right as it is. */
async function verifications(db: Sql): Promise<Map<string, Verification>> {
  const rows = await db<{ objet: string; idobjet: number; nature: string; le: Date; par_id: number; par: string }[]>`
    SELECT objet, idobjet::float8 AS idobjet, nature, verifie_le AS le, verifie_par_id::float8 AS par_id,
           verifie_par AS par
    FROM inventaire_verification WHERE idsociete = ${SOCIETE}`
  return new Map(rows.map((r) => [
    `${r.objet}-${r.idobjet}-${r.nature}`,
    { par: { id: r.par_id, nom: r.par }, le: r.le.toISOString() },
  ]))
}

// ── The stock as it is now ───────────────────────────────────────────────

export interface Valorisation {
  inventaire: Inventaire
  /** Per état, in print order. */
  lignes: Record<TypeInventaire, LigneStock[]>
}

/** The états of the stock as it is now, ages counted from `date`
 *  ('YYYY-MM-DD'). Reads only. ⚠️ Fails when MFProd does not answer: an
 *  inventory without its escrime would look complete and be wrong. */
export async function valoriser(date: string): Promise<Valorisation> {
  const [{ lignes: erp }, escrime, verifs] = await Promise.all([
    valoriserStockDetail(date.replace(/-/g, '')),
    lignesEscrime(date),
    verifications(mpsPg()),
  ])
  const toutes: LigneStock[] = [...erp, ...escrime]
  const lignes = {} as Record<TypeInventaire, LigneStock[]>
  for (const type of TYPES_INVENTAIRE) lignes[type] = ordreImpression(toutes.filter((l) => l.type === type))
  const etats = TYPES_INVENTAIRE.map((type) => etatDepuisLignes(type, lignes[type].map(versLigneInventaire)))
  return {
    inventaire: {
      id: null, date, source: 'apercu', arreteLe: null, arretePar: null, aDesLignes: true,
      etats, total: totalDesEtats(etats), documents: { fil: false, tm: false, fini: false, escrime: false },
      verrouille: false, aVerifier: resteAVerifier(problemesDesLignes(toutes, verifs)),
    },
    lignes,
  }
}

// The aperçu and its four line lists are five requests of one screen: one
// valuation serves them. Short on purpose: an inventory is looked at while the
// stock is being corrected, and `arreter()` never reads this memo.
const MEMO_MS = 30_000
let memo: { date: string; at: number; data: Promise<Valorisation> } | null = null

export function apercu(date: string): Promise<Valorisation> {
  if (memo && memo.date === date && Date.now() - memo.at < MEMO_MS) return memo.data
  const data = valoriser(date)
  memo = { date, at: Date.now(), data }
  data.catch(() => { if (memo?.data === data) memo = null })
  return data
}

// ── Reading the arrêtés ──────────────────────────────────────────────────

interface ArreteRow {
  id: number
  date: string
  source: 'windev' | 'console'
  cree_le: Date | null
  cree_par_id: number | null
  cree_par: string | null
}
interface EtatRow extends Montants {
  idarrete: number
  type: TypeInventaire
  incompletes: number
}
interface DocRow {
  idarrete: number
  doc: DocInventaire
}
interface MagasinRow extends Montants {
  idarrete: number
  type: TypeInventaire
  magasin: string
}

function assembler(
  a: ArreteRow, etatsRows: EtatRow[], magasinsRows: MagasinRow[], docs: DocRow[], aujourdhui: string,
  aVerifier: number,
): Inventaire {
  const etats = TYPES_INVENTAIRE.map((type): EtatInventaire => {
    const e = etatsRows.find((x) => x.idarrete === a.id && x.type === type)
    return {
      type,
      lignes: e?.lignes ?? 0,
      poids: e?.poids ?? 0,
      brut: e?.brut ?? 0,
      net: e?.net ?? 0,
      incompletes: e?.incompletes ?? 0,
      magasins: magasinsRows
        .filter((m) => m.idarrete === a.id && m.type === type)
        .map((m) => ({ magasin: m.magasin, lignes: m.lignes, poids: m.poids, brut: m.brut, net: m.net })),
    }
  })
  const archive = (doc: DocInventaire) => docs.some((d) => d.idarrete === a.id && d.doc === doc)
  const verrouille = estVerrouille(a.date, a.source, aujourdhui)
  return {
    id: a.id,
    date: a.date,
    source: a.source,
    arreteLe: a.cree_le ? a.cree_le.toISOString() : null,
    arretePar: a.cree_par_id != null ? { id: a.cree_par_id, nom: a.cree_par ?? `Utilisateur #${a.cree_par_id}` } : null,
    aDesLignes: a.source === 'console',
    etats,
    total: totalDesEtats(etats),
    documents: { fil: archive('fil'), tm: archive('tm'), fini: archive('fini'), escrime: archive('escrime') },
    verrouille,
    aVerifier: verrouille ? 0 : aVerifier,
  }
}

async function lire(db: Sql, id: number | null): Promise<Inventaire[]> {
  const arretes = await db<ArreteRow[]>`
    SELECT id, to_char(date_arrete, 'YYYY-MM-DD') AS date, source, cree_le, cree_par_id, cree_par
    FROM inventaire_arrete
    WHERE idsociete = ${SOCIETE} ${id === null ? db`` : db`AND id = ${id}`}
    ORDER BY date_arrete DESC`
  if (arretes.length === 0) return []
  const ids = arretes.map((a) => a.id)
  const aujourdhui = aujourdhuiParis()
  // One per year: at most one inventory is still open, the current year's.
  const ouverts = arretes.filter((a) => !estVerrouille(a.date, a.source, aujourdhui))
  const [etats, docs, magasins, verifs, ...aControler] = await Promise.all([
    db<EtatRow[]>`
      SELECT e.idarrete, e.type, e.lignes, e.incompletes, e.poids, e.brut, e.net
      FROM inventaire_arrete_etat e WHERE e.idarrete IN ${db(ids)}`,
    // Archived = at least one of its PDFs is really in the GED.
    db<DocRow[]>`
      SELECT DISTINCT d.idarrete, d.doc
      FROM inventaire_arrete_document d
      JOIN ged g ON g.idged = d.idged AND g.fichier IS NOT NULL
      WHERE d.idarrete IN ${db(ids)}`,
    // Print order = `ordre`: a magasin comes where its first line does.
    db<MagasinRow[]>`
      SELECT idarrete, type, magasin, count(*)::int AS lignes,
             sum(poids)::float8 AS poids, sum(brut)::float8 AS brut, sum(net)::float8 AS net
      FROM inventaire_arrete_ligne WHERE idarrete IN ${db(ids)}
      GROUP BY idarrete, type, magasin ORDER BY idarrete, type, min(ordre)`,
    ouverts.length > 0 ? verifications(db) : new Map<string, Verification>(),
    ...ouverts.map((a) => lignesControlees(db, a.id)),
  ])
  const reste = new Map(ouverts.map((a, i) => [a.id, resteAVerifier(problemesDesLignes(aControler[i], verifs))]))
  return arretes.map((a) => assembler(a, etats, magasins, docs, aujourdhui, reste.get(a.id) ?? 0))
}

/** Every arrêté, newest first. */
export function listerInventaires(): Promise<Inventaire[]> {
  return lire(mpsPg(), null)
}

export async function lireInventaire(id: number): Promise<Inventaire | null> {
  return (await lire(mpsPg(), id))[0] ?? null
}

/** The frozen lines of an état, in print order; null when the arrêté does not
 *  exist ([] for a WinDev one: its lines were never stored). */
export async function lignesInventaire(id: number, type: TypeInventaire): Promise<LigneInventaire[] | null> {
  const db = mpsPg()
  const [arrete] = await db`SELECT 1 FROM inventaire_arrete WHERE id = ${id} AND idsociete = ${SOCIETE}`
  if (!arrete) return null
  return (await lignesGelees(db, id, [type])).map(versLigne)
}

interface LigneGelee {
  type: TypeInventaire; id: number
  magasin: string; reference: string; numero: string; fournisseur: string | null; date: string | null
  poids: number; unite: UniteEscrime | null; prix_kg: number; brut: number; tranche: string; taux: number; net: number; incomplete: boolean
  controle: ControleInventaire
}

const versLigne = (r: LigneGelee): LigneInventaire => ({
  magasin: r.magasin,
  reference: r.reference,
  numero: r.numero,
  fournisseur: r.fournisseur,
  date: r.date,
  poids: r.poids,
  unite: r.unite,
  prixKg: r.prix_kg,
  brut: r.brut,
  taux: r.taux,
  net: r.net,
  incomplete: r.incomplete,
  tranche: libelleTranche(r.type, r.tranche),
})

/** The frozen lines of `types`, each état in its print order. */
function lignesGelees(db: Sql, id: number, types: readonly TypeInventaire[]): Promise<LigneGelee[]> {
  return db<LigneGelee[]>`
    SELECT type, idobjet::float8 AS id, magasin, reference, numero, fournisseur,
           to_char(date_entree, 'YYYY-MM-DD') AS date, poids, unite, prix_kg, brut, tranche, taux, net, incomplete,
           controle
    FROM inventaire_arrete_ligne
    WHERE idarrete = ${id} AND type IN ${db([...types])}
    ORDER BY type, ordre`
}

/** What the checks read of the arrêté's frozen lines. */
async function lignesControlees(db: Sql, id: number): Promise<LigneControlee[]> {
  return (await lignesGelees(db, id, TYPES_INVENTAIRE)).map((r) => ({
    type: r.type, id: r.id, magasin: r.magasin, reference: r.reference, numero: r.numero, date: r.date,
    poids: r.poids, unite: r.unite, prixKg: r.prix_kg, brut: r.brut, tranche: r.tranche, taux: r.taux, incomplete: r.incomplete,
    controle: r.controle ?? {},
  }))
}

/** The frozen lines a DOCUMENT of the arrêté prints, in its print order (the
 *  tombé de métier document: both états, sorted together); null when the
 *  arrêté does not exist, [] for a WinDev one. */
export async function lignesDuDocumentGelees(id: number, doc: DocInventaire): Promise<LigneInventaire[] | null> {
  const db = mpsPg()
  const [arrete] = await db`SELECT 1 FROM inventaire_arrete WHERE id = ${id} AND idsociete = ${SOCIETE}`
  if (!arrete) return null
  return lignesDuDocument(doc, await lignesGelees(db, id, DOCUMENTS[doc].types)).map(versLigne)
}

const estPdf = (b: Buffer) => b.subarray(0, 4).toString('latin1') === '%PDF'

/** Several PDFs as one, in the order given. */
async function boutABout(pdfs: readonly Buffer[]): Promise<Buffer> {
  const out = await PDFDocument.create()
  for (const pdf of pdfs) {
    const src = await PDFDocument.load(pdf)
    for (const page of await out.copyPages(src, src.getPageIndices())) out.addPage(page)
  }
  return Buffer.from(await out.save())
}

/** A document of an arrêté as ONE PDF, or null when nothing is archived.
 *  A console arrêté has one PDF per document. A WinDev closing has two for
 *  the tombé de métier: they are served one after the other (disponible, then
 *  en ennoblissement); when only one of the two exists, that one. Never
 *  anything that is not a PDF (magic bytes). */
export async function documentInventaire(
  id: number, doc: DocInventaire,
): Promise<{ nom: string; fichier: Buffer } | null> {
  const db = mpsPg()
  const rows = await db<{ date: string; fichier: Buffer | null }[]>`
    SELECT to_char(a.date_arrete, 'YYYY-MM-DD') AS date, g.fichier
    FROM inventaire_arrete a
    JOIN inventaire_arrete_document d ON d.idarrete = a.id AND d.doc = ${doc}
    JOIN ged g ON g.idged = d.idged
    WHERE a.id = ${id} AND a.idsociete = ${SOCIETE}
    ORDER BY d.ordre`
  const pdfs = rows.flatMap((r) => (r.fichier ? [Buffer.from(r.fichier)] : [])).filter(estPdf)
  if (pdfs.length === 0) return null
  return {
    nom: nomDocument(doc, rows[0].date),
    fichier: pdfs.length === 1 ? pdfs[0] : await boutABout(pdfs),
  }
}

// ── Arrêter, régénérer, supprimer ────────────────────────────────────────

/** The year already has an inventory (or the date has figures in
 *  `inventaire_compta`). */
export class ArreteExistant extends Error {
  constructor(message: string) { super(message) }
}

/** What a write was refused for (the route gives each its sentence). */
export type Refus = 'introuvable' | 'windev' | 'verrouille'

const existePour = (date: string) => `Un inventaire existe déjà pour ${anneeDe(date)}.`

async function refusSiExiste(db: Sql, date: string): Promise<void> {
  // One inventory per year, every source counted.
  const [arrete] = await db`
    SELECT 1 FROM inventaire_arrete
    WHERE idsociete = ${SOCIETE} AND EXTRACT(YEAR FROM date_arrete) = ${anneeDe(date)}`
  if (arrete) throw new ArreteExistant(existePour(date))
  // `inventaire_compta` has no company and no link to an arrêté: its date is
  // its key. Figures already there (a monthly arrêté of WinDev's) would be
  // doubled by ours, and variation-stock.ts sums a date's rows.
  const [compta] = await db`SELECT 1 FROM inventaire_compta WHERE date = ${date}`
  if (compta) throw new ArreteExistant('Des chiffres d’inventaire existent déjà à cette date dans la comptabilité de stock.')
}

/** Let the requests that queued behind a render through: @react-pdf is
 *  synchronous CPU work (about 3 s for 1 500 lines). */
const souffler = () => new Promise<void>((resolve) => setImmediate(resolve))

const LOT_LIGNES = 1000

interface Preparation {
  valorisation: Valorisation
  documents: Record<DocInventaire, Buffer>
}

/** Values the stock as it is at the moment of the call (ages from `date`) and
 *  renders its documents. Writes nothing. */
async function preparer(date: string): Promise<Preparation> {
  const valorisation = await valoriser(date)
  const toutes = TYPES_INVENTAIRE.flatMap((type) => valorisation.lignes[type])
  const documents = {} as Record<DocInventaire, Buffer>
  for (const doc of DOCS_INVENTAIRE) {
    await souffler()
    documents[doc] = await rendreInventairePdf({
      doc, date, lignes: lignesDuDocument(doc, toutes).map(versLigneInventaire),
    })
  }
  return { valorisation, documents }
}

/** Everything an arrêté holds besides its header: documents, états, compta
 *  rows, lines. Inside the caller's transaction. */
async function ecrireContenu(tx: Sql, id: number, date: string, { valorisation, documents }: Preparation): Promise<void> {
  for (const doc of DOCS_INVENTAIRE) {
    const [{ idged }] = await tx<{ idged: number }[]>`
      INSERT INTO ged (nom, commentaire, idtype_doc)
      VALUES (${nomDocument(doc, date)}, ${jjmmaaaa(date)}, ${DOCUMENTS[doc].typeDoc})
      RETURNING idged`
    await ecrireFichier('ged', idged, documents[doc], tx)
    await tx`INSERT INTO inventaire_arrete_document (idarrete, doc, ordre, idged) VALUES (${id}, ${doc}, 0, ${idged})`
  }

  // The figures: états, compta rows (the four of the ERP), lines.
  for (const etat of valorisation.inventaire.etats) {
    await tx`
      INSERT INTO inventaire_arrete_etat (idarrete, type, lignes, incompletes, poids, brut, net)
      VALUES (${id}, ${etat.type}, ${etat.lignes}, ${etat.incompletes}, ${etat.poids}, ${etat.brut}, ${etat.net})`
    if (etat.type !== 'escrime') {
      await tx`
        INSERT INTO inventaire_compta (idtype_stock, date, prix_achat, valeur_deprecie, quantite, unite)
        VALUES (${TYPE_STOCK[etat.type]}, ${date}, ${etat.brut}, ${etat.net}, ${etat.poids}, 1)`
    }

    const rows = valorisation.lignes[etat.type].map((l, ordre) => ({
      idarrete: id,
      type: l.type,
      ordre,
      idobjet: l.id,
      idmagasin: l.idmagasin,
      magasin: l.magasin,
      reference: l.reference,
      numero: l.numero,
      fournisseur: l.fournisseur,
      date_entree: l.date,
      poids: l.poids,
      unite: l.unite ?? null,
      prix_kg: l.prixKg,
      brut: l.brut,
      tranche: l.tranche,
      taux: l.taux,
      net: l.net,
      incomplete: l.incomplete,
      controle: tx.json(l.controle as never),
    }))
    for (let i = 0; i < rows.length; i += LOT_LIGNES) {
      await tx`INSERT INTO inventaire_arrete_ligne ${tx(rows.slice(i, i + LOT_LIGNES))}`
    }
  }
}

/** Removes what `ecrireContenu()` wrote for the arrêté, header left in place. */
async function supprimerContenu(tx: Sql, id: number, date: string): Promise<void> {
  const docs = await tx<{ idged: number }[]>`
    SELECT idged FROM inventaire_arrete_document WHERE idarrete = ${id}`
  // Only documents of the types an arrêté files under: never another row of
  // the GED, whatever an `idged` came to hold.
  const typesDoc = DOCS_INVENTAIRE.map((doc) => DOCUMENTS[doc].typeDoc)
  if (docs.length > 0) {
    await tx`DELETE FROM ged WHERE idged IN ${tx(docs.map((d) => d.idged))} AND idtype_doc IN ${tx(typesDoc)}`
  }
  // A console arrêté is refused on a date that already had figures, so the
  // rows at its date are its own.
  await tx`DELETE FROM inventaire_compta WHERE date = ${date}`
  await tx`DELETE FROM inventaire_arrete_document WHERE idarrete = ${id}`
  await tx`DELETE FROM inventaire_arrete_ligne WHERE idarrete = ${id}`
  await tx`DELETE FROM inventaire_arrete_etat WHERE idarrete = ${id}`
}

/** The header of a console arrêté that can still change, locked for the
 *  transaction; or why it cannot. */
async function ouvrir(tx: Sql, id: number): Promise<{ date: string } | Refus> {
  const [a] = await tx<{ source: 'windev' | 'console'; date: string }[]>`
    SELECT source, to_char(date_arrete, 'YYYY-MM-DD') AS date
    FROM inventaire_arrete WHERE id = ${id} AND idsociete = ${SOCIETE} FOR UPDATE`
  if (!a) return 'introuvable'
  if (a.source !== 'console') return 'windev'
  if (estVerrouille(a.date, a.source, aujourdhuiParis())) return 'verrouille'
  return { date: a.date }
}

async function relire(id: number): Promise<Inventaire> {
  memo = null
  const arrete = await lireInventaire(id)
  if (!arrete) throw new Error(`inventaire: arrêté ${id} introuvable après son écriture`)
  return arrete
}

/** Arrête the inventory at `date` ('YYYY-MM-DD', already checked by
 *  `refusDateArrete`): the stock as it is at the moment of the call, ages
 *  counted from `date`. Throws `ArreteExistant` when its year has one. */
export async function arreter(date: string, par: { id: number; nom: string }): Promise<Inventaire> {
  const db = mpsPg()
  await refusSiExiste(db, date)
  const preparation = await preparer(date)

  const id = await db.begin(async (t) => {
    const tx = t as unknown as Sql // postgres.js typing: TransactionSql loses its call signatures
    // The unique index (company, year) settles two clicks at once: the second
    // one fails here and writes nothing.
    await refusSiExiste(tx, date)
    const [{ id }] = await tx<{ id: number }[]>`
      INSERT INTO inventaire_arrete (idsociete, date_arrete, source, cree_le, cree_par_id, cree_par)
      VALUES (${SOCIETE}, ${date}, 'console', now(), ${par.id}, ${par.nom})
      RETURNING id`
    await ecrireContenu(tx, id, date, preparation)
    return id
  })
  return relire(id)
}

/** Replaces an open console inventory by a fresh one at the SAME date: the
 *  stock as it is now, its documents, its compta rows. One transaction, all
 *  or nothing; the id is kept, « arrêté par » becomes who regenerated. The
 *  verifications are not touched: they belong to the stock items. */
export async function regenerer(id: number, par: { id: number; nom: string }): Promise<Inventaire | Refus> {
  const db = mpsPg()
  // Checked before the render (7 s of work for a refusal otherwise), and
  // again under the row lock.
  const avant = await db.begin((t) => ouvrir(t as unknown as Sql, id))
  if (typeof avant === 'string') return avant
  const preparation = await preparer(avant.date)

  const issue = await db.begin(async (t): Promise<Refus | 'ok'> => {
    const tx = t as unknown as Sql
    const a = await ouvrir(tx, id)
    if (typeof a === 'string') return a
    await supprimerContenu(tx, id, a.date)
    await tx`
      UPDATE inventaire_arrete SET cree_le = now(), cree_par_id = ${par.id}, cree_par = ${par.nom}
      WHERE id = ${id}`
    await ecrireContenu(tx, id, a.date, preparation)
    return 'ok'
  })
  return issue === 'ok' ? relire(id) : issue
}

/** Deletes an open console inventory and everything `arreter()` wrote with
 *  it: its lines and états, its three documents in the GED, the rows of
 *  `inventaire_compta` at its date. A WinDev closing is the archive, a locked
 *  one is closed: neither is ours to delete. */
export async function supprimerInventaire(id: number): Promise<'ok' | Refus> {
  const issue = await mpsPg().begin(async (t): Promise<'ok' | Refus> => {
    const tx = t as unknown as Sql
    const a = await ouvrir(tx, id)
    if (typeof a === 'string') return a
    await supprimerContenu(tx, id, a.date)
    await tx`DELETE FROM inventaire_arrete WHERE id = ${id}`
    return 'ok'
  })
  memo = null
  return issue
}

// ── Problems and « vérifié » ─────────────────────────────────────────────

/** The problems of an inventory, read on its frozen lines; null when it does
 *  not exist, [] when it is locked (WinDev's included: nothing to treat). */
export async function problemesInventaire(id: number): Promise<ProblemeInventaire[] | null> {
  const db = mpsPg()
  const [a] = await db<{ source: 'windev' | 'console'; date: string }[]>`
    SELECT source, to_char(date_arrete, 'YYYY-MM-DD') AS date
    FROM inventaire_arrete WHERE id = ${id} AND idsociete = ${SOCIETE}`
  if (!a) return null
  if (estVerrouille(a.date, a.source, aujourdhuiParis())) return []
  const [lignes, verifs] = await Promise.all([lignesControlees(db, id), verifications(db)])
  return problemesDesLignes(lignes, verifs)
}

/** Marks a problem of an OPEN inventory « vérifié » (`par` given) or takes the
 *  mark back (`par` null). The first verifier is kept: marking twice changes
 *  nothing. 'inconnu' = the key is not a problem of this inventory. */
export async function marquerVerifie(
  id: number, cle: string, par: { id: number; nom: string } | null,
): Promise<ProblemeInventaire | Refus | 'inconnu'> {
  const quoi = lireCleProbleme(cle)
  const issue = await mpsPg().begin(async (t): Promise<'ok' | Refus | 'inconnu'> => {
    const tx = t as unknown as Sql
    const a = await ouvrir(tx, id)
    if (typeof a === 'string') return a
    if (!quoi) return 'inconnu'
    // The problem must be one of THIS inventory's lines: a verification is
    // never written for an item the inventory does not list under that nature.
    const lignes = await lignesControlees(tx, id)
    const existe = problemesDesLignes(lignes, new Map()).some((p) => p.cle === cle)
    if (!existe) return 'inconnu'
    if (par) {
      await tx`
        INSERT INTO inventaire_verification (idsociete, objet, idobjet, nature, verifie_par_id, verifie_par)
        VALUES (${SOCIETE}, ${quoi.objet}, ${quoi.id}, ${quoi.nature}, ${par.id}, ${par.nom})
        ON CONFLICT DO NOTHING`
    } else {
      await tx`
        DELETE FROM inventaire_verification
        WHERE idsociete = ${SOCIETE} AND objet = ${quoi.objet} AND idobjet = ${quoi.id} AND nature = ${quoi.nature}`
    }
    return 'ok'
  })
  if (issue !== 'ok') return issue
  memo = null
  const probleme = (await problemesInventaire(id))?.find((p) => p.cle === cle)
  if (!probleme) throw new Error(`inventaire: problème ${cle} introuvable après son écriture`)
  return probleme
}
