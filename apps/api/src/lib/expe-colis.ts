// A free parcel (Vincent 2026-12-10, migration 0118): a transport that carries
// no ETM document, for what Laetitia's paper table held besides the avis and
// the samples: a study's types to the dyer until studies are structured, an
// errand (« envoie ça à ma cousine »).
//
// It is an `envoi` like any transport (same steps, carrier, tracking, comment,
// files, journal), with one row `envoi_colis` holding what documents give
// elsewhere: where it leaves from (0 = the factory, else a sous-traitant, as
// a document's place), who receives it, the address, what it holds, the
// carrier. It is made in Expe › Transports › « Nouveau colis » and is born
// « Sans rack », so « Prêt à partir »: a parcel is packed when it is made.

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import { lieuDe, type Destination, type LieuDepart } from './expe-departs.js'
import { normalizePays } from './pays.js'
import type { Auteur } from './expe-envoi.js'

const txt = (v: unknown): string => (v == null ? '' : String(v).trim())
const num = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0 }

/** What a free parcel holds instead of documents. */
export interface Colis {
  lieu: LieuDepart
  destinataire: string
  destination: Destination
  contenu: string
  idtransporteur: number
  transporteur: string
  transporteur_mail: string
}

export interface ColisBrut {
  idenvoi: number
  idlieu: number
  lieu_nom: string | null
  destinataire: string
  adresse1: string
  adresse2: string
  cp: string
  ville: string
  pays: string
  contenu: string
  idtransporteur: number
  transporteur: string | null
  transporteur_mail: string | null
}

export function colisDe(c: ColisBrut): Colis {
  return {
    lieu: lieuDe(num(c.idlieu), c.lieu_nom),
    destinataire: txt(c.destinataire),
    destination: {
      nom: txt(c.destinataire), adresse1: txt(c.adresse1), adresse2: txt(c.adresse2), adresse3: '',
      cp: txt(c.cp), ville: txt(c.ville), pays: normalizePays(c.pays) || 'France', a_definir: false,
    },
    contenu: txt(c.contenu),
    idtransporteur: num(c.idtransporteur), transporteur: txt(c.transporteur), transporteur_mail: txt(c.transporteur_mail),
  }
}

/** The free parcels among these envois, by envoi. */
export async function lireColis(sql: Sql, ids: readonly number[]): Promise<Map<number, ColisBrut>> {
  if (ids.length === 0) return new Map()
  const rows = await sql<ColisBrut[]>`
    SELECT c.idenvoi, c.idlieu, s.nom::text AS lieu_nom, c.destinataire, c.adresse1, c.adresse2, c.cp, c.ville, c.pays, c.contenu,
           c.idtransporteur, t.nom::text AS transporteur, t.mail::text AS transporteur_mail
      FROM envoi_colis c
      LEFT JOIN sous_traitant s ON s.idsous_traitant = c.idlieu AND c.idlieu > 0
      LEFT JOIN transporteur t ON t.idtransporteur = c.idtransporteur AND c.idtransporteur > 0
     WHERE c.idenvoi IN ${sql([...ids])}`
  return new Map(rows.map((r) => [Number(r.idenvoi), r]))
}

const corpsColis = z.object({
  idlieu: z.number().int().nonnegative(),
  destinataire: z.string().max(200),
  adresse1: z.string().max(200).optional(),
  adresse2: z.string().max(200).optional(),
  cp: z.string().max(20).optional(),
  ville: z.string().max(100).optional(),
  pays: z.string().max(60).optional(),
  contenu: z.string().max(1000).optional(),
})

export interface SaisieColis {
  idlieu: number
  destinataire: string
  adresse1: string
  adresse2: string
  cp: string
  ville: string
  pays: string
  contenu: string
}

const ligne = (v: string | undefined) => (v ?? '').replace(/\s+/g, ' ').trim()

/** The body of POST /api/expe/colis and PUT /api/expe/colis/:id, or null. A
 *  parcel names who receives it and where: a street, a postcode, a town. */
export function lireSaisieColis(body: unknown): SaisieColis | null {
  const p = corpsColis.safeParse(body)
  if (!p.success) return null
  const s: SaisieColis = {
    idlieu: p.data.idlieu,
    destinataire: ligne(p.data.destinataire),
    adresse1: ligne(p.data.adresse1), adresse2: ligne(p.data.adresse2),
    cp: ligne(p.data.cp), ville: ligne(p.data.ville), pays: ligne(p.data.pays) || 'France',
    contenu: (p.data.contenu ?? '').replace(/\r\n?/g, '\n').trim(),
  }
  if (!s.destinataire || !s.adresse1 || !s.cp || !s.ville) return null
  return s
}

/** What the journal names when a parcel's own fields change. */
export function changementsColis(avant: SaisieColis & { lieu: string }, apres: SaisieColis & { lieu: string }): { champ: string; avant: string; apres: string }[] {
  const adresse = (s: SaisieColis) => [s.adresse1, s.adresse2, `${s.cp} ${s.ville}`.trim(), s.pays === 'France' ? '' : s.pays].filter(Boolean).join(', ')
  const champs: [string, (s: SaisieColis & { lieu: string }) => string][] = [
    ['Départ de', (s) => s.lieu],
    ['Destinataire', (s) => s.destinataire],
    ['Adresse', adresse],
    ['Contenu', (s) => s.contenu.replace(/\s*\n\s*/g, ' / ')],
  ]
  return champs.map(([champ, lire]) => ({ champ, avant: lire(avant), apres: lire(apres) })).filter((c) => c.avant !== c.apres)
}

/** The name of a place a parcel leaves from (« Usine », a sous-traitant), or
 *  null when the sous-traitant does not exist. */
export async function nomLieu(sql: Sql, idlieu: number): Promise<string | null> {
  if (idlieu === 0) return 'Usine'
  const [s] = await sql<{ nom: string | null }[]>`SELECT nom::text AS nom FROM sous_traitant WHERE idsous_traitant = ${idlieu}`
  return s ? lieuDe(idlieu, s.nom).nom : null
}

/** Make a free parcel: an envoi « Sans rack » (packed when it is made) and its
 *  row. The carrier and the tracking go through the writer of a transport. */
export async function creerColis(s: SaisieColis, par: Auteur, sql: Sql = mpsPg()): Promise<{ idenvoi: number } | null> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql
    if ((await nomLieu(tx, s.idlieu)) === null) return null
    const [cree] = await tx<{ id: number }[]>`
      INSERT INTO envoi (nb_racks, cree_par_id, cree_par, modifie_par_id, modifie_par)
      VALUES (0, ${par.id}, ${par.nom}, ${par.id}, ${par.nom})
      RETURNING id`
    const idenvoi = Number(cree.id)
    await tx`INSERT INTO envoi_colis (idenvoi, idlieu, destinataire, adresse1, adresse2, cp, ville, pays, contenu)
             VALUES (${idenvoi}, ${s.idlieu}, ${s.destinataire}, ${s.adresse1}, ${s.adresse2}, ${s.cp}, ${s.ville}, ${s.pays}, ${s.contenu})`
    return { idenvoi }
  }) as Promise<{ idenvoi: number } | null>
}

/** Rewrite a parcel's own fields; returns what changed, for the journal, or
 *  null when it is no parcel. */
export async function modifierColis(tx: Sql, idenvoi: number, s: SaisieColis): Promise<{ champ: string; avant: string; apres: string }[] | null> {
  const [c] = await tx<(SaisieColis & { idlieu: number })[]>`
    SELECT idlieu, destinataire, adresse1, adresse2, cp, ville, pays, contenu FROM envoi_colis WHERE idenvoi = ${idenvoi}`
  if (!c) return null
  const lieuAvant = (await nomLieu(tx, Number(c.idlieu))) ?? ''
  const lieuApres = await nomLieu(tx, s.idlieu)
  if (lieuApres === null) return null
  await tx`UPDATE envoi_colis SET idlieu = ${s.idlieu}, destinataire = ${s.destinataire}, adresse1 = ${s.adresse1}, adresse2 = ${s.adresse2},
                  cp = ${s.cp}, ville = ${s.ville}, pays = ${s.pays}, contenu = ${s.contenu}
            WHERE idenvoi = ${idenvoi}`
  return changementsColis({ ...c, idlieu: Number(c.idlieu), lieu: lieuAvant }, { ...s, lieu: lieuApres })
}
