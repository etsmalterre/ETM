// Comptabilité › Factures reçues › XImport (Vincent 2026-12-22): « générer le
// fichier, puis on demande de confirmer qu'il a tout bien importé dans Sage, et
// toutes les factures qui étaient à traiter deviennent terminées ».
//
// One file at a time per company. Its invoices are frozen from the moment it is
// made (what Sage gets is what is here) until it is confirmed (« Terminées ») or
// cancelled (to do again). The entry itself: ximport-achats.ts.

import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'
import { INTROUVABLE, RefusFactureRecue, libellesSage, nombre, statutLecture, type Auteur, type LectureStatut, type SocieteFacture } from './factures-recues.js'
import { manque } from './factures-recues-regles.js'
import { ecritureAchat, fichierAchats, type FactureAExporter } from './ximport-achats.js'
import type { Mouvement } from './ximport.js'

export interface LigneApercu { id: number; type: FactureAExporter['type']; fournisseur_nom: string; numero: string; total_ttc: number | null }
export interface ApercuExport {
  /** The file made and not confirmed yet. */
  en_attente: { id: number; cree_le: string; cree_par_nom: string; nombre: number; total: number } | null
  pretes: LigneApercu[]
  /** Left out of the next file, and what to do for each. */
  bloquees: (LigneApercu & { motif: string })[]
}

type Candidate = FactureAExporter & { lecture_statut: LectureStatut; doublon: boolean }

/** The invoices still to do, oldest first. `verrou`: held until the end of the transaction. */
async function aTraiter(sql: Sql, societe: SocieteFacture, verrou = false): Promise<Candidate[]> {
  const rows = await sql<Record<string, unknown>[]>`
    SELECT f.id, f.type, f.numero, to_char(f.date_facture, 'YYYY-MM-DD') AS date_facture, to_char(f.date_echeance, 'YYYY-MM-DD') AS date_echeance,
           f.devise, f.fournisseur_nom, f.compte_fournisseur, f.lignes, f.total_ht, f.total_tva, f.total_ttc, ${statutLecture(sql)} AS lecture_statut,
           EXISTS (SELECT 1 FROM facture_recue a WHERE a.societe = f.societe AND a.id <> f.id AND a.supprime_le IS NULL AND f.numero <> ''
             AND lower(a.numero) = lower(f.numero) AND ((f.fournisseur_nom <> '' AND lower(a.fournisseur_nom) = lower(f.fournisseur_nom))
               OR (f.compte_fournisseur <> '' AND a.compte_fournisseur = f.compte_fournisseur))) AS doublon
    FROM facture_recue f
    WHERE f.societe = ${societe} AND f.supprime_le IS NULL AND f.idexport IS NULL
    ORDER BY f.date_facture, f.id ${verrou ? sql`FOR UPDATE OF f` : sql``}`
  return rows.map((r) => ({ ...r, total_ht: nombre(r.total_ht), total_tva: nombre(r.total_tva), total_ttc: nombre(r.total_ttc) }) as unknown as Candidate)
}

function juger(f: Candidate, societe: SocieteFacture, libelle: (c: string) => string): { mouvement: Mouvement } | { motif: string } {
  if (f.lecture_statut === 'en_cours') return { motif: 'Tricobot la lit' }
  const m = manque(f)
  if (m.length) return { motif: `à saisir : ${m.join(', ')}` }
  if (f.lecture_statut === 'a_verifier') return { motif: 'à vérifier et valider' }
  if (f.doublon) return { motif: 'même numéro deux fois pour ce fournisseur' }
  return ecritureAchat(f, societe, libelle)
}

async function libelles(societe: SocieteFacture): Promise<(c: string) => string> {
  const noms = new Map([...(await libellesSage(societe)).paires].map((p) => p.split('\t') as [string, string]))
  return (c) => noms.get(c) ?? ''
}

const somme = (l: { type: string; total_ttc: number | null }[]) =>
  l.reduce((s, f) => s + (f.type === 'avoir' ? -1 : 1) * Math.round((f.total_ttc ?? 0) * 100), 0) / 100

export async function apercuExport(societe: SocieteFacture): Promise<ApercuExport> {
  const sql = mpsPg()
  const [[x], factures, libelle] = await Promise.all([
    sql<{ id: number; cree_le: string; cree_par_nom: string; nombre: number; total: string }[]>`
      SELECT id, cree_le, cree_par_nom, nombre, total FROM facture_recue_export
      WHERE societe = ${societe} AND confirme_le IS NULL AND annule_le IS NULL`,
    aTraiter(sql, societe), libelles(societe),
  ])
  const out: ApercuExport = { en_attente: x ? { ...x, total: Number(x.total) } : null, pretes: [], bloquees: [] }
  for (const f of factures) {
    const l = { id: f.id, type: f.type, fournisseur_nom: f.fournisseur_nom, numero: f.numero, total_ttc: f.total_ttc }
    const j = juger(f, societe, libelle)
    if ('motif' in j) out.bloquees.push({ ...l, motif: j.motif })
    else out.pretes.push(l)
  }
  return out
}

/** `ids`: the invoices the person was shown. One that changed since is a refusal, never a different file. */
export async function genererExport(societe: SocieteFacture, ids: readonly number[], par: Auteur): Promise<void> {
  const libelle = await libelles(societe)
  await mpsPg().begin(async (t) => {
    const sql = t as unknown as Sql
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`facture_recue_export:${societe}`}))`
    const [deja] = await sql`SELECT 1 FROM facture_recue_export WHERE societe = ${societe} AND confirme_le IS NULL AND annule_le IS NULL`
    if (deja) throw new RefusFactureRecue(409, 'Un fichier XImport attend déjà : le confirmer ou l’annuler d’abord.')
    const voulus = new Set(ids)
    const factures = (await aTraiter(sql, societe, true)).filter((f) => voulus.has(f.id))
    const mouvements = factures.flatMap((f) => { const j = juger(f, societe, libelle); return 'motif' in j ? [] : [j.mouvement] })
    if (mouvements.length !== voulus.size) throw new RefusFactureRecue(409, 'Une facture a changé entre-temps : vérifier la liste et recommencer.')
    const [x] = await sql<{ id: number }[]>`
      INSERT INTO facture_recue_export (societe, contenu, nombre, total, cree_par, cree_par_nom)
      VALUES (${societe}, ${fichierAchats(mouvements)}, ${factures.length}, ${somme(factures)}, ${par.id}, ${par.nom}) RETURNING id`
    await sql`UPDATE facture_recue SET idexport = ${x.id} WHERE id IN ${sql(factures.map((f) => f.id))}`
  })
}

export async function fichierExport(societe: SocieteFacture, id: number): Promise<string> {
  const [x] = await mpsPg()<{ contenu: string }[]>`SELECT contenu FROM facture_recue_export WHERE id = ${id} AND societe = ${societe} AND annule_le IS NULL`
  if (!x) throw new RefusFactureRecue(404, 'Ce fichier n’existe plus.')
  return x.contenu
}

const PLUS_EN_ATTENTE = () => new RefusFactureRecue(409, 'Ce fichier n’attend plus de confirmation.')

export async function confirmerExport(societe: SocieteFacture, id: number, par: Auteur): Promise<void> {
  const r = await mpsPg()`
    UPDATE facture_recue_export SET confirme_le = now(), confirme_par = ${par.id}, confirme_par_nom = ${par.nom}
    WHERE id = ${id} AND societe = ${societe} AND confirme_le IS NULL AND annule_le IS NULL`
  if (r.count === 0) throw PLUS_EN_ATTENTE()
}

export async function annulerExport(societe: SocieteFacture, id: number, par: Auteur): Promise<void> {
  await mpsPg().begin(async (t) => {
    const sql = t as unknown as Sql
    const r = await sql`
      UPDATE facture_recue_export SET annule_le = now(), annule_par = ${par.id}
      WHERE id = ${id} AND societe = ${societe} AND confirme_le IS NULL AND annule_le IS NULL`
    if (r.count === 0) throw PLUS_EN_ATTENTE()
    await sql`UPDATE facture_recue SET idexport = NULL WHERE idexport = ${id}`
  })
}

/** A « Terminée » put back to do: it was refused by Sage, or confirmed by mistake. */
export async function rouvrir(societe: SocieteFacture, id: number): Promise<void> {
  const r = await mpsPg()`
    UPDATE facture_recue f SET idexport = NULL FROM facture_recue_export x
    WHERE f.id = ${id} AND f.societe = ${societe} AND f.supprime_le IS NULL AND x.id = f.idexport AND x.confirme_le IS NOT NULL`
  if (r.count === 0) throw INTROUVABLE()
}
