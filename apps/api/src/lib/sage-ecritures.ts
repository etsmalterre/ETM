// The accounting entries read from Sage 50 by the Windows program
// `apps/sage-lecteur`: checked here, then stored in sage_dossier / sage_ecriture.
//
// ⚠️ DOSSIERS is the list of Sage folders we accept, spelled as Sage spells them.
// Vincent, 2026-12-24: ETS Malterre and TRM only; LIVA Holding is a separate
// subject, for later. The program has its own list of the folders it reads.

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'

/** Sage folder name → our company. */
export const DOSSIERS: Record<string, 1 | 2> = { 'Ets Malterre': 1, 'Tricotage Malterre': 2 }

export class RefusSage extends Error {
  constructor(public statut: number, message: string) { super(message) }
}

const texte = z.string().nullish().transform((v) => (v ?? '').trim())
/** Sage writes an empty date as 1899-12-30. */
const jour = z.string().nullish().transform((v) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) && v >= '1901' ? v.slice(0, 10) : null))
const montant = z.number().finite().nullish().transform((v) => Math.round((v ?? 0) * 100) / 100)

/** Sage's own field names (kCtaFidLic…), as the program reads them. */
const ligneSchema = z.object({
  NumUnic: z.number().int(), NumMvt: z.number().int(), NumLic: z.number().int(),
  DtEc: jour, CdeJrn: texte, CdeCpt: texte, LibLic: texte, NumPic: texte,
  MtDeb: montant, MtCred: montant, DtEch: jour, CdeLet: texte, DtLet: jour, CdeAna: texte, Status: texte,
})

export const lectureSchema = z.object({
  dossier: z.string(),
  /** What Sage says the table holds: a reading cut short is refused. */
  attendu: z.number().int().nonnegative(),
  lignes: z.array(ligneSchema).max(200_000),
  /** SHA-256 the program computed on what it read, given back by « inchange ». */
  empreinte: z.string().regex(/^[0-9a-f]{64}$/).optional(),
})
export type Lecture = z.infer<typeof lectureSchema>

/** Why this reading cannot be stored, or null. Pure. */
export function refusLecture(l: Lecture): { statut: number; message: string } | null {
  if (!Object.hasOwn(DOSSIERS, l.dossier)) return { statut: 403, message: `Le dossier « ${l.dossier} » n’est pas autorisé.` }
  if (l.lignes.length !== l.attendu) return { statut: 422, message: `Lecture incomplète : ${l.lignes.length} lignes sur ${l.attendu}.` }
  if (new Set(l.lignes.map((x) => x.NumUnic)).size !== l.lignes.length) return { statut: 422, message: 'Une ligne est présente deux fois.' }
  if (l.lignes.some((x) => !x.DtEc || !x.CdeCpt)) return { statut: 422, message: 'Une ligne n’a pas de date ou pas de compte.' }
  const ecart = l.lignes.reduce((s, x) => s + Math.round(x.MtDeb * 100) - Math.round(x.MtCred * 100), 0)
  if (ecart !== 0) return { statut: 422, message: `Débit et crédit diffèrent de ${(ecart / 100).toFixed(2)} €.` }
  return null
}

/** Replaces the folder's entries, whole or not at all. */
export async function enregistrerLecture(l: Lecture): Promise<{ lignes: number }> {
  const refus = refusLecture(l)
  if (refus) throw new RefusSage(refus.statut, refus.message)
  await mpsPg().begin(async (tx) => {
    const t = tx as unknown as Sql // postgres.js typing: TransactionSql loses its call signatures
    const [d] = await t<{ id: number }[]>`
      INSERT INTO sage_dossier (nom, societe) VALUES (${l.dossier}, ${DOSSIERS[l.dossier]})
      ON CONFLICT (nom) DO UPDATE SET societe = EXCLUDED.societe RETURNING id`
    if (!l.lignes.length) {
      const [{ nb }] = await t<{ nb: number }[]>`SELECT count(*)::int AS nb FROM sage_ecriture WHERE iddossier = ${d.id}`
      if (nb > 0) throw new RefusSage(409, 'Sage ne rend aucune écriture alors que nous en avons : rien n’est effacé.')
    }
    await t`DELETE FROM sage_ecriture WHERE iddossier = ${d.id}`
    for (let i = 0; i < l.lignes.length; i += 1000) {
      const rows = l.lignes.slice(i, i + 1000).map((x) => ({
        iddossier: d.id, num_unic: x.NumUnic, num_mouvement: x.NumMvt, num_ligne: x.NumLic, date_ecriture: x.DtEc,
        journal: x.CdeJrn, compte: x.CdeCpt, libelle: x.LibLic, piece: x.NumPic, debit: x.MtDeb, credit: x.MtCred,
        echeance: x.DtEch, lettrage: x.CdeLet, date_lettrage: x.DtLet, analytique: x.CdeAna, statut: x.Status,
      }))
      await t`INSERT INTO sage_ecriture ${t(rows)}`
    }
    await t`UPDATE sage_dossier SET lu_le = now(), empreinte = ${l.empreinte ?? null} WHERE id = ${d.id}`
  })
  return { lignes: l.lignes.length }
}

export const inchangeSchema = z.object({ dossier: z.string(), attendu: z.number().int().nonnegative(), empreinte: z.string().regex(/^[0-9a-f]{64}$/) })

/** « Nothing moved in Sage since what I sent you »: only the reading time moves.
 *  The program sends everything again when this answers 409. */
export async function confirmerLecture(l: z.infer<typeof inchangeSchema>): Promise<void> {
  const [d] = await mpsPg()`UPDATE sage_dossier SET lu_le = now() WHERE nom = ${l.dossier} AND empreinte = ${l.empreinte}
    AND (SELECT count(*) FROM sage_ecriture WHERE iddossier = sage_dossier.id) = ${l.attendu} RETURNING id`
  if (!d) throw new RefusSage(409, 'Nous n’avons pas cette lecture : tout renvoyer.')
}
