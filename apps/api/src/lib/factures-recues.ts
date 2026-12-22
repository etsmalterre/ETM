// Comptabilité › Factures reçues (Vincent 2026-12-22): storage. Rules:
// factures-recues-regles.ts; tables: mps-schema 0133. The company comes from
// the router's mount (1 ETM, 2 TRM), and every read or write checks it.

import { createHash } from 'node:crypto'
import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'
import { decodeBalance, parseBalanceSage } from './import-sage.js'
import { agentEnService, commenterValidation, lireFacture, noterValidation } from './agents/lecture-factures/agent.js'
import { compteDe, type Lue } from './agents/lecture-factures/lecture.js'
import { nouvelIdRun } from './agents/store.js'
import { comptesDeBalance, manque, typeDocument, type Compte, type Ligne, type Saisie } from './factures-recues-regles.js'

export type SocieteFacture = 1 | 2
export interface Auteur { id: number; nom: string }

/** A refusal with its French sentence, shown as is. */
export class RefusFactureRecue extends Error {
  constructor(public status: number, message: string) { super(message) }
}
export const INTROUVABLE = () => new RefusFactureRecue(404, 'Cette facture n’existe plus.')

export const nombre = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))

export interface DocumentRecu { id: number; nom: string; type: string; taille: number }
export interface FactureLigneListe {
  id: number; type: Saisie['type']; numero: string; fournisseur_nom: string
  date_facture: string | null; date_echeance: string | null; total_ttc: number | null; devise: string
  /** Name of its first document: what tells an invoice not typed yet. */
  document: string | null
  manque: string[]
  lecture_statut: LectureStatut
  export: EtatExport
}
/** Where the invoice stands with Sage: '' = to do, « fichier » = in a file waiting to be
 *  confirmed, « terminee » = loaded. Only the first can be changed. */
export type EtatExport = '' | 'fichier' | 'terminee'
/** Where Tricobot's reading stands. '' = not read (typed by hand). */
export type LectureStatut = '' | 'en_cours' | 'echec' | 'a_verifier' | 'validee'
export interface EtatLecture {
  /** The agent's run (console › Agents IA › Lecture facture). */
  run?: string
  /** Why it could not be read. */
  motif?: string
  remarques?: string[]
  /** What he read: the screen tells what is changed as it is typed. */
  lue?: Lue
  /** What the person changed, once validated. */
  corrections?: string[]
  commentaire?: string
  valide_par?: string
  valide_le?: string
}

export interface FactureDetail extends Saisie {
  lecture_statut: LectureStatut
  lecture: EtatLecture
  id: number
  export: EtatExport
  /** When it was loaded into Sage, and who said so. */
  exporte: { le: string; par: string } | null
  documents: DocumentRecu[]
  manque: string[]
  /** Another invoice of this supplier with the same number. */
  doublon: { id: number; date_facture: string | null } | null
  cree_le: string; cree_par_nom: string; modifie_le: string | null; modifie_par_nom: string | null
}

/** A reading the API lost (restarted meanwhile) stops being « en cours ». */
const PERDUE = "lecture_statut = 'en_cours' AND lecture_le < now() - interval '5 minutes'"
const ETAT_EXPORT = "CASE WHEN f.idexport IS NULL THEN '' WHEN x.confirme_le IS NULL THEN 'fichier' ELSE 'terminee' END"
export const statutLecture = (sql: Sql) => sql.unsafe(`CASE WHEN ${PERDUE} THEN 'echec' ELSE lecture_statut END`)

export async function lister(societe: SocieteFacture): Promise<FactureLigneListe[]> {
  const rows = await mpsPg()<Record<string, unknown>[]>`
    SELECT f.id, f.type, f.numero, f.fournisseur_nom, to_char(f.date_facture, 'YYYY-MM-DD') AS date_facture,
           to_char(f.date_echeance, 'YYYY-MM-DD') AS date_echeance, f.total_ht, f.total_tva, f.total_ttc, f.devise,
           f.compte_fournisseur, f.lignes, ${mpsPg().unsafe(ETAT_EXPORT)} AS export,
           ${statutLecture(mpsPg())} AS lecture_statut,
           (SELECT d.nom FROM facture_recue_document d WHERE d.idfacture = f.id AND d.supprime_le IS NULL ORDER BY d.id LIMIT 1) AS document
    FROM facture_recue f LEFT JOIN facture_recue_export x ON x.id = f.idexport
    WHERE f.societe = ${societe} AND f.supprime_le IS NULL
    ORDER BY COALESCE(f.date_facture, f.cree_le::date) DESC, f.id DESC
    LIMIT 2000`
  return rows.map((r) => {
    const f = { ...r, total_ht: nombre(r.total_ht), total_tva: nombre(r.total_tva), total_ttc: nombre(r.total_ttc) } as unknown as
      Pick<Saisie, 'type' | 'numero' | 'date_facture' | 'date_echeance' | 'fournisseur_nom' | 'compte_fournisseur' | 'lignes' | 'total_ht' | 'total_tva' | 'total_ttc' | 'devise'> & { id: number; document: string | null; lecture_statut: LectureStatut; export: EtatExport }
    return {
      id: f.id, type: f.type, numero: f.numero, fournisseur_nom: f.fournisseur_nom, date_facture: f.date_facture,
      date_echeance: f.date_echeance, total_ttc: f.total_ttc, devise: f.devise, document: f.document, manque: manque(f), lecture_statut: f.lecture_statut, export: f.export,
    }
  })
}

export async function lire(societe: SocieteFacture, id: number): Promise<FactureDetail> {
  const sql = mpsPg()
  const [r] = await sql<Record<string, unknown>[]>`
    SELECT f.id, type, numero, to_char(date_facture, 'YYYY-MM-DD') AS date_facture, to_char(date_echeance, 'YYYY-MM-DD') AS date_echeance,
           to_char(date_livraison, 'YYYY-MM-DD') AS date_livraison, numero_commande, nature, devise, fournisseur_nom, fournisseur_adresse,
           fournisseur_siren, fournisseur_tva, compte_fournisseur, lignes, total_ht, total_tva, total_ttc, deja_paye, mode_paiement,
           conditions_paiement, iban, tva_debits, notes, f.cree_le, f.cree_par_nom, modifie_le, modifie_par_nom,
           ${sql.unsafe(ETAT_EXPORT)} AS export, x.confirme_le AS exporte_le, x.confirme_par_nom AS exporte_par,
           ${statutLecture(sql)} AS lecture_statut, lecture
    FROM facture_recue f LEFT JOIN facture_recue_export x ON x.id = f.idexport
    WHERE f.id = ${id} AND f.societe = ${societe} AND supprime_le IS NULL`
  if (!r) throw INTROUVABLE()
  const { exporte_le, exporte_par, ...champs } = r
  const f = {
    ...champs, exporte: exporte_le ? { le: exporte_le, par: exporte_par ?? '' } : null, total_ht: nombre(r.total_ht), total_tva: nombre(r.total_tva), total_ttc: nombre(r.total_ttc), deja_paye: nombre(r.deja_paye),
  } as unknown as Omit<FactureDetail, 'documents' | 'manque' | 'doublon'>
  const documents = await sql<DocumentRecu[]>`
    SELECT id, nom, type, taille FROM facture_recue_document WHERE idfacture = ${id} AND supprime_le IS NULL ORDER BY id`
  const [doublon] = f.numero && (f.fournisseur_nom || f.compte_fournisseur)
    ? await sql<{ id: number; date_facture: string | null }[]>`
        SELECT id, to_char(date_facture, 'YYYY-MM-DD') AS date_facture FROM facture_recue
        WHERE societe = ${societe} AND id <> ${id} AND supprime_le IS NULL AND lower(numero) = lower(${f.numero})
          AND ((fournisseur_nom <> '' AND lower(fournisseur_nom) = lower(${f.fournisseur_nom}))
            OR (compte_fournisseur <> '' AND compte_fournisseur = ${f.compte_fournisseur}))
        ORDER BY id LIMIT 1`
    : []
  return { ...f, documents: [...documents], manque: manque(f), doublon: doublon ?? null }
}

export interface Fichier { nom: string; contenu: Buffer }

/** One document stored on an invoice. The same file twice in a company is
 *  refused, naming the invoice that has it. */
async function rangerDocument(sql: Sql, societe: SocieteFacture, idfacture: number, f: Fichier, par: Auteur): Promise<number> {
  const type = typeDocument(f.contenu)
  if (!type) throw new RefusFactureRecue(400, `« ${f.nom} » n’est ni un PDF ni une photo (JPEG, PNG, WebP).`)
  const sha256 = createHash('sha256').update(f.contenu).digest('hex')
  // Two drops of the same file at the same instant: one after the other.
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`facture_recue:${societe}:${sha256}`}))`
  const [deja] = await sql<{ fournisseur_nom: string; numero: string }[]>`
    SELECT f.fournisseur_nom, f.numero FROM facture_recue_document d JOIN facture_recue f ON f.id = d.idfacture
    WHERE d.sha256 = ${sha256} AND d.supprime_le IS NULL AND f.supprime_le IS NULL AND f.societe = ${societe} LIMIT 1`
  if (deja) {
    const qui = [deja.fournisseur_nom, deja.numero && `n° ${deja.numero}`].filter(Boolean).join(' ')
    throw new RefusFactureRecue(409, `« ${f.nom} » est déjà là${qui ? ` : facture ${qui}` : ', sur une facture à compléter'}.`)
  }
  const [d] = await sql<{ id: number }[]>`
    INSERT INTO facture_recue_document (idfacture, nom, type, taille, sha256, fichier, cree_par)
    VALUES (${idfacture}, ${f.nom.slice(0, 255)}, ${type}, ${f.contenu.length}, ${sha256}, ${f.contenu}, ${par.id}) RETURNING id`
  return d.id
}

/** A new invoice, empty, with its document when there is one. */
export async function creer(societe: SocieteFacture, fichier: Fichier | null, par: Auteur): Promise<number> {
  return mpsPg().begin(async (t) => {
    const sql = t as unknown as Sql
    const [f] = await sql<{ id: number }[]>`
      INSERT INTO facture_recue (societe, cree_par, cree_par_nom) VALUES (${societe}, ${par.id}, ${par.nom}) RETURNING id`
    if (fichier) await rangerDocument(sql, societe, f.id, fichier, par)
    return f.id
  }) as Promise<number>
}

export async function modifier(societe: SocieteFacture, id: number, s: Saisie, par: Auteur): Promise<void> {
  const sql = mpsPg()
  await refuserPendantLecture(societe, id)
  await refuserExportee(societe, id)
  const { lignes, ...champs } = s
  const r = await sql`
    UPDATE facture_recue SET ${sql(champs)}, lignes = ${sql.json(lignes as unknown as Parameters<Sql['json']>[0])},
      modifie_le = now(), modifie_par = ${par.id}, modifie_par_nom = ${par.nom},
      lecture_statut = ${statutLecture(sql)}
    WHERE id = ${id} AND societe = ${societe} AND supprime_le IS NULL AND idexport IS NULL`
  if (r.count === 0) throw INTROUVABLE()
}

/** What Sage has, or what the waiting file holds, no longer changes here. */
async function refuserExportee(societe: SocieteFacture, id: number): Promise<void> {
  const [f] = await mpsPg()<{ fini: boolean }[]>`
    SELECT x.confirme_le IS NOT NULL AS fini FROM facture_recue f JOIN facture_recue_export x ON x.id = f.idexport
    WHERE f.id = ${id} AND f.societe = ${societe}`
  if (f) {
    throw new RefusFactureRecue(409, f.fini
      ? 'Cette facture est déjà dans Sage : la remettre à traiter pour la changer.'
      : 'Cette facture est dans le fichier XImport en attente : le confirmer ou l’annuler d’abord.')
  }
}

export async function supprimer(societe: SocieteFacture, id: number, par: Auteur): Promise<void> {
  await refuserExportee(societe, id)
  const r = await mpsPg()`
    UPDATE facture_recue SET supprime_le = now(), supprime_par = ${par.id} WHERE id = ${id} AND societe = ${societe} AND supprime_le IS NULL AND idexport IS NULL`
  if (r.count === 0) throw INTROUVABLE()
}

export async function ajouterDocument(societe: SocieteFacture, id: number, fichier: Fichier, par: Auteur): Promise<number> {
  await refuserExportee(societe, id)
  return mpsPg().begin(async (t) => {
    const sql = t as unknown as Sql
    const [f] = await sql`SELECT 1 FROM facture_recue WHERE id = ${id} AND societe = ${societe} AND supprime_le IS NULL FOR UPDATE`
    if (!f) throw INTROUVABLE()
    return rangerDocument(sql, societe, id, fichier, par)
  }) as Promise<number>
}

export async function retirerDocument(societe: SocieteFacture, id: number, iddocument: number, par: Auteur): Promise<void> {
  await refuserExportee(societe, id)
  const r = await mpsPg()`
    UPDATE facture_recue_document d SET supprime_le = now(), supprime_par = ${par.id} FROM facture_recue f
    WHERE d.id = ${iddocument} AND d.idfacture = ${id} AND d.supprime_le IS NULL AND f.id = d.idfacture AND f.societe = ${societe} AND f.supprime_le IS NULL`
  if (r.count === 0) throw new RefusFactureRecue(404, 'Ce document n’existe plus.')
}

export async function lireDocument(societe: SocieteFacture, id: number, iddocument: number): Promise<{ nom: string; type: string; fichier: Buffer }> {
  const [d] = await mpsPg()<{ nom: string; type: string; fichier: Buffer }[]>`
    SELECT d.nom, d.type, d.fichier FROM facture_recue_document d JOIN facture_recue f ON f.id = d.idfacture
    WHERE d.id = ${iddocument} AND d.idfacture = ${id} AND d.supprime_le IS NULL AND f.societe = ${societe} AND f.supprime_le IS NULL`
  if (!d) throw new RefusFactureRecue(404, 'Ce document n’existe plus.')
  return d
}

/** What the last invoice of a supplier account said of the supplier: typed once. */
export interface Connu {
  compte: string; nom: string; adresse: string; siren: string; tva: string; iban: string; mode_paiement: string
  /** The charge account of its first line. */
  charge: string
}

/** The accounts of the company's latest balance: number to name. */
export async function libellesSage(societe: SocieteFacture): Promise<{ paires: Set<string>; le: string | null }> {
  const [b] = await mpsPg()<{ fichier: Buffer; le: string }[]>`
    SELECT fichier, date::text AS le FROM upload_compta
    WHERE id_societe = ${societe} AND octet_length(fichier) > 0 ORDER BY date DESC, idupload_compta DESC LIMIT 1`
  return b ? { paires: parseBalanceSage(decodeBalance(b.fichier)).empreinte, le: b.le.slice(0, 10) } : { paires: new Set(), le: null }
}

/** The company's Sage accounts, read in its latest balance (Outils › import
 *  Sage), and the suppliers already invoiced here. */
export async function comptes(societe: SocieteFacture): Promise<{ fournisseurs: Compte[]; charges: Compte[]; connus: Connu[]; balance_le: string | null }> {
  const sql = mpsPg()
  const b = await libellesSage(societe)
  const listes = comptesDeBalance(b.paires)
  const connus = await sql<(Omit<Connu, 'charge'> & { lignes: Ligne[] })[]>`
    SELECT DISTINCT ON (compte_fournisseur) compte_fournisseur AS compte, fournisseur_nom AS nom, fournisseur_adresse AS adresse,
           fournisseur_siren AS siren, fournisseur_tva AS tva, iban, mode_paiement, lignes
    FROM facture_recue WHERE societe = ${societe} AND supprime_le IS NULL AND compte_fournisseur <> ''
    ORDER BY compte_fournisseur, COALESCE(modifie_le, cree_le) DESC`
  return {
    ...listes,
    connus: connus.map(({ lignes, ...c }) => ({ ...c, charge: lignes.find((l) => l.compte)?.compte ?? '' })),
    balance_le: b.le,
  }
}

// ── Read by Tricobot ─────────────────────────────────────

const EN_LECTURE = () => new RefusFactureRecue(409, 'Tricobot lit cette facture : attendez un instant.')

/** What he reads would replace what is being saved: one at a time. */
async function refuserPendantLecture(societe: SocieteFacture, id: number): Promise<void> {
  const sql = mpsPg()
  const [f] = await sql<{ s: LectureStatut }[]>`
    SELECT ${statutLecture(sql)} AS s FROM facture_recue WHERE id = ${id} AND societe = ${societe} AND supprime_le IS NULL`
  if (!f) throw INTROUVABLE()
  if (f.s === 'en_cours') throw EN_LECTURE()
}

// Ten files dropped at once: three read at a time (Mistral refuses bursts).
let libres = 3
const file: (() => void)[] = []
async function aSonTour<T>(f: () => Promise<T>): Promise<T> {
  if (libres > 0) libres--
  else await new Promise<void>((ok) => file.push(ok))
  try { return await f() } finally { const suivant = file.shift(); if (suivant) suivant(); else libres++ }
}

/** Start the reading and return at once: the screen follows `lecture_statut`.
 *  False when the agent is stopped. What it reads replaces the form, accounts
 *  and notes aside; a validated invoice is never read again. */
export async function lancerLecture(societe: SocieteFacture, id: number, par: Auteur): Promise<boolean> {
  if (!(await agentEnService())) return false
  await refuserExportee(societe, id)
  const sql = mpsPg()
  const documents = await sql<{ nom: string; contenu: Buffer }[]>`
    SELECT nom, fichier AS contenu FROM facture_recue_document WHERE idfacture = ${id} AND supprime_le IS NULL ORDER BY id LIMIT 10`
  if (documents.length === 0) throw new RefusFactureRecue(400, 'Ajoutez d’abord un document à lire.')
  const run = nouvelIdRun()
  const r = await sql`
    UPDATE facture_recue SET lecture_statut = 'en_cours', lecture_le = now(), lecture = ${sql.json({ run })}
    WHERE id = ${id} AND societe = ${societe} AND supprime_le IS NULL AND idexport IS NULL AND ${statutLecture(sql)} NOT IN ('en_cours', 'validee')`
  if (r.count === 0) {
    await refuserPendantLecture(societe, id)
    throw new RefusFactureRecue(409, 'Cette facture est déjà validée.')
  }
  void aSonTour(() => executerLecture(societe, id, run, [...documents], par)).catch(async (err) => {
    console.error('[factures-recues] reading', id, err)
    await echouer(id, run).catch(() => { /* lost: « échec » after 5 min */ })
  })
  return true
}

/** The reading this row waits for, and no other. */
const attendue = (sql: Sql, id: number, run: string) => sql`id = ${id} AND lecture_statut = 'en_cours' AND lecture->>'run' = ${run}`

async function echouer(id: number, run: string): Promise<void> {
  const sql = mpsPg()
  await sql`UPDATE facture_recue SET lecture_statut = 'echec', lecture = ${sql.json({ run, motif: 'Tricobot n’a pas pu lire ce document.' })}
    WHERE ${attendue(sql, id, run)}`
}

async function executerLecture(societe: SocieteFacture, id: number, run: string, documents: Fichier[], par: Auteur): Promise<void> {
  const sql = mpsPg()
  // Its turn may have been waited for: the five minutes start now.
  const debut = await sql`UPDATE facture_recue SET lecture_le = now() WHERE ${attendue(sql, id, run)} AND supprime_le IS NULL`
  if (debut.count === 0) return
  const { facture } = await lireFacture({ id: run, documents, societe, idfacture: id, par, source: 'manuel' })
  if (!facture) return echouer(id, run)
  const { lignes, ...champs } = facture.lue
  // An account not found is left to a person; a failed lookup never loses the reading.
  const c = await comptes(societe).catch(() => null)
  const trouve = c ? compteDe(facture.lue, c.connus, c.fournisseurs) : null
  const lignesComptes = lignes.map((l) => ({ ...l, compte: trouve?.charge ?? '' }))
  await sql`
    UPDATE facture_recue SET ${sql(champs)}, lignes = ${sql.json(lignesComptes as unknown as Parameters<Sql['json']>[0])},
      compte_fournisseur = ${trouve?.compte ?? sql`compte_fournisseur`},
      lecture_statut = 'a_verifier', lecture = ${sql.json({ run, remarques: facture.remarques, lue: facture.lue } as unknown as Parameters<Sql['json']>[0])}
    WHERE ${attendue(sql, id, run)}`
}

/** « Valider » an invoice he read: what the person changed goes back to the
 *  agent as his score, and stays on the invoice. `commentaire`: why he was
 *  wrong. `repris`: the fields the supplier's account filled. */
export async function valider(societe: SocieteFacture, id: number, par: Auteur, commentaire: string, repris: string[]): Promise<void> {
  const f = await lire(societe, id)
  if (f.lecture_statut !== 'a_verifier') throw new RefusFactureRecue(409, 'Cette facture n’attend pas de validation.')
  const sql = mpsPg()
  // The row first: two « Valider » at once score once.
  const r = await sql`
    UPDATE facture_recue SET lecture_statut = 'validee',
      lecture = lecture || ${sql.json({ valide_par: par.nom, valide_le: new Date().toISOString() })}
    WHERE id = ${id} AND societe = ${societe} AND supprime_le IS NULL AND lecture_statut = 'a_verifier'`
  if (r.count === 0) throw new RefusFactureRecue(409, 'Cette facture n’attend pas de validation.')
  const pourquoi = commentaire || (f.lecture.commentaire ?? '')
  const corrections = f.lecture.run ? await noterValidation(f.lecture.run, f, par, pourquoi, repris) : null
  if (corrections) {
    await sql`UPDATE facture_recue SET lecture = lecture || ${sql.json({ corrections, commentaire: corrections.length ? pourquoi : '' })} WHERE id = ${id}`
  }
}

/** The person's why: kept with an invoice saved before it is validated, added
 *  to the agent's retour on a validated one (« Former Tricobot »). */
export async function commenter(societe: SocieteFacture, id: number, commentaire: string): Promise<void> {
  const f = await lire(societe, id)
  const possible = f.lecture_statut === 'a_verifier'
    || (f.lecture_statut === 'validee' && !!f.lecture.run && (await commenterValidation(f.lecture.run, commentaire)))
  if (!possible) {
    throw new RefusFactureRecue(409, 'Le retour se donne sur une facture que Tricobot a lue.')
  }
  const sql = mpsPg()
  await sql`UPDATE facture_recue SET lecture = lecture || ${sql.json({ commentaire })} WHERE id = ${id} AND societe = ${societe}`
}
