// Samples sent to a prospect (Vincent 2026-12-10, migration 0118): the first
// « expéditions diverses » of Laetitia's paper table given a home in ETM.
//
// Until now ETM › Prospects › Demandes kept them in the free text of the
// request (« REF A ENVOYER : 040B, 128A… », then « Colissimo le 28/10 N° … »)
// and in one tracking field, overwritten by a second parcel. Now:
//
//   - a person (Laetitia, or Isa who has the prospect on the phone) makes an
//     « envoi d'échantillons » on the request: finished references picked in
//     the catalogue, each with a coloris and a free precision, and « À joindre
//     aussi » for what is no reference (cols, bande, fiche tarif);
//   - it is a document Expe carries (envoi_document 'echantillons'): it shows
//     in « À faire partir » › Expéditions with the avis, leaves from the
//     factory to the prospect's address, and becomes a transport like them;
//   - what the transport learns goes back on the prospect's request
//     (`reporterSurProspects`): carrier, tracking number, day it left. The
//     request keeps the last one; each sending keeps its own in Expe.
//
// An envoi d'échantillons is changed or removed in ETM only while no transport
// carries it (« Défaire » the transport in Expe gives it back).

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import { LIEU_USINE, type Destination } from './expe-departs.js'
import { normalizePays } from './pays.js'
import type { Auteur } from './expe-envoi.js'
import type { DocLu } from './expe-transport.js'

const txt = (v: unknown): string => (v == null ? '' : String(v).trim())
const num = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0 }

export interface LigneEchantillon {
  id: number
  idref_fini: number
  reference: string
  designation: string
  /** ref_fini_colori.idref_fini_colori, 0 = none asked. */
  idref_fini_colori: number
  coloris: string
  precision: string
}

export interface EnvoiEchantillons {
  id: number
  idprospect: number
  /** 'YYYY-MM-DD HH:MM:SS' (Europe/Paris). */
  cree_le: string
  cree_par: string
  a_joindre: string
  lignes: LigneEchantillon[]
  /** The transport carrying it, null while it waits in « À faire partir ». */
  idenvoi: number | null
  idtransporteur: number
  transporteur: string
  numero_suivi: string
  /** 'YYYY-MM-DD': the day its transport was declared gone. */
  parti_le: string | null
  livre_le: string | null
}

/** Who receives it, as the parcel is addressed: the company, else the person. */
export function destinataireProspect(p: { societe: string | null; prenom: string | null; nom: string | null }): string {
  const personne = [txt(p.prenom), txt(p.nom)].filter(Boolean).join(' ')
  return txt(p.societe) || personne || 'Prospect'
}

/** The prospect's address as a delivery address. Its street is one free text
 *  that may hold several lines. Null when there is nothing to send to. */
export function destinationProspect(p: {
  societe: string | null; prenom: string | null; nom: string | null
  adresse: string | null; code_postal: string | null; ville: string | null; pays: string | null
}): Destination | null {
  const lignes = txt(p.adresse).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lignes.length === 0 && !txt(p.code_postal) && !txt(p.ville)) return null
  const personne = [txt(p.prenom), txt(p.nom)].filter(Boolean).join(' ')
  // The person goes on the address under the company (« À l'attention de »).
  const nom = txt(p.societe) && personne ? `${txt(p.societe)} (${personne})` : destinataireProspect(p)
  return {
    nom,
    adresse1: lignes[0] ?? '', adresse2: lignes[1] ?? '', adresse3: lignes.slice(2).join(', '),
    cp: txt(p.code_postal), ville: txt(p.ville), pays: normalizePays(p.pays) || 'France',
    a_definir: false,
  }
}

/** Why it cannot leave yet, or null: the parcel needs a street, a postcode
 *  and a town. */
export function blocageProspect(d: Destination | null): string | null {
  if (!d || !d.adresse1 || !d.cp || !d.ville) return 'Adresse du prospect incomplète : complétez la demande dans ETM › Prospects.'
  return null
}

interface LigneBrute {
  id: number; idechantillons: number; idref_fini: number; reference: string | null; designation: string | null
  idref_fini_colori: number; coloris: string | null; precision: string
}

async function lignesDe(sql: Sql, ids: number[]): Promise<Map<number, LigneEchantillon[]>> {
  const out = new Map<number, LigneEchantillon[]>()
  if (ids.length === 0) return out
  const rows = await sql<LigneBrute[]>`
    SELECT l.id, l.idechantillons, l.idref_fini, rf.reference::text AS reference, rf.designation::text AS designation,
           l.idref_fini_colori, c.reference::text AS coloris, l.precision
      FROM prospect_echantillons_ligne l
      LEFT JOIN ref_fini rf ON rf.idref_fini = l.idref_fini
      LEFT JOIN ref_fini_colori c ON c.idref_fini_colori = l.idref_fini_colori AND l.idref_fini_colori > 0
     WHERE l.idechantillons IN ${sql(ids)}
     ORDER BY l.idechantillons, l.ordre, l.id`
  for (const r of rows) {
    const k = Number(r.idechantillons)
    const liste = out.get(k) ?? []
    liste.push({
      id: Number(r.id), idref_fini: Number(r.idref_fini), reference: txt(r.reference), designation: txt(r.designation),
      idref_fini_colori: num(r.idref_fini_colori), coloris: txt(r.coloris), precision: txt(r.precision),
    })
    out.set(k, liste)
  }
  return out
}

/** « 040B, 128A marine, 129A »: the references of a sending, as a list shows them. */
export function resumeLignes(lignes: readonly Pick<LigneEchantillon, 'reference' | 'coloris'>[]): string {
  return lignes.map((l) => [l.reference, l.coloris].filter(Boolean).join(' ')).join(', ')
}

interface EchantillonsBrut {
  id: number; idprospect: number; date: string; idtransporteur: number; transporteur: string | null; transporteur_mail: string | null
  idenvoi: number | null
  societe: string | null; prenom: string | null; nom: string | null
  adresse: string | null; code_postal: string | null; ville: string | null; pays: string | null
}

/** The sendings matching `filtre` (alias pe = prospect_echantillons, ed = its
 *  link to a transport) as documents Expe carries. They leave from the
 *  factory; a sending is one parcel. */
export async function lireEchantillonsDocs(sql: Sql, filtre: ReturnType<Sql>): Promise<DocLu[]> {
  const rows = await sql<EchantillonsBrut[]>`
    SELECT pe.id, pe.idprospect, (pe.cree_le AT TIME ZONE 'Europe/Paris')::date::text AS date,
           pe.idtransporteur, t.nom::text AS transporteur, t.mail::text AS transporteur_mail, ed.idenvoi,
           p.societe::text AS societe, p.prenom::text AS prenom, p.nom::text AS nom, p.adresse::text AS adresse,
           p.code_postal::text AS code_postal, p.ville::text AS ville, p.pays::text AS pays
      FROM prospect_echantillons pe
      LEFT JOIN prospect p ON p.idprospect = pe.idprospect
      LEFT JOIN envoi_document ed ON ed.type_doc = 'echantillons' AND ed.iddocument = pe.id
      LEFT JOIN transporteur t ON t.idtransporteur = pe.idtransporteur AND pe.idtransporteur > 0
     WHERE ${filtre}
     ORDER BY pe.id`
  const lignes = await lignesDe(sql, rows.map((r) => Number(r.id)))
  return rows.map((r) => {
    const sesLignes = lignes.get(Number(r.id)) ?? []
    return {
      type: 'echantillons' as const,
      id: Number(r.id), date: r.date, client: destinataireProspect(r), commande_numero: null,
      reference: resumeLignes(sesLignes), coloris: '', nature: null,
      nb_rouleaux: 0, nb_cartons: 0, poids: 0, metrage: 0, envoye_le: null,
      lieu: LIEU_USINE,
      destinataire: destinataireProspect(r),
      iddestinataire_sst: 0,
      destination: destinationProspect(r),
      idadresse: 0,
      idprospect: Number(r.idprospect),
      idtransporteur: num(r.idtransporteur), transporteur: txt(r.transporteur), transporteur_mail: txt(r.transporteur_mail),
      idenvoi: r.idenvoi != null ? Number(r.idenvoi) : null,
    }
  })
}

// ── ETM › Prospects › Demandes ───────────────────────────

/** The sendings of one prospect, newest first, with what their transport did. */
export async function listerEchantillons(idprospect: number, sql: Sql = mpsPg()): Promise<EnvoiEchantillons[]> {
  const rows = await sql<{
    id: number; idprospect: number; cree_le: string; cree_par: string | null; a_joindre: string
    idtransporteur: number; transporteur: string | null; idenvoi: number | null; numero_suivi: string | null
    parti_le: string | null; livre_le: string | null
  }[]>`
    SELECT pe.id, pe.idprospect, to_char(pe.cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS cree_le,
           pe.cree_par, pe.a_joindre, pe.idtransporteur, t.nom::text AS transporteur, ed.idenvoi, e.numero_suivi,
           (SELECT max(v.date_fait)::text FROM envoi_evenement v WHERE v.idenvoi = ed.idenvoi AND v.type = 'parti' AND v.annule_le IS NULL) AS parti_le,
           (SELECT max(v.date_fait)::text FROM envoi_evenement v WHERE v.idenvoi = ed.idenvoi AND v.type = 'livre' AND v.annule_le IS NULL) AS livre_le
      FROM prospect_echantillons pe
      LEFT JOIN envoi_document ed ON ed.type_doc = 'echantillons' AND ed.iddocument = pe.id
      LEFT JOIN envoi e ON e.id = ed.idenvoi
      LEFT JOIN transporteur t ON t.idtransporteur = pe.idtransporteur AND pe.idtransporteur > 0
     WHERE pe.idprospect = ${idprospect}
     ORDER BY pe.id DESC`
  const lignes = await lignesDe(sql, rows.map((r) => Number(r.id)))
  return rows.map((r) => ({
    id: Number(r.id), idprospect: Number(r.idprospect), cree_le: r.cree_le, cree_par: txt(r.cree_par), a_joindre: r.a_joindre,
    lignes: lignes.get(Number(r.id)) ?? [],
    idenvoi: r.idenvoi != null ? Number(r.idenvoi) : null,
    idtransporteur: num(r.idtransporteur), transporteur: txt(r.transporteur), numero_suivi: txt(r.numero_suivi),
    parti_le: r.parti_le, livre_le: r.livre_le,
  }))
}

const corpsEchantillons = z.object({
  lignes: z.array(z.object({
    idref_fini: z.number().int().positive(),
    idref_fini_colori: z.number().int().nonnegative().optional(),
    precision: z.string().max(500).optional(),
  })).max(100),
  a_joindre: z.string().max(4000).optional(),
})

export interface SaisieEchantillons {
  lignes: { idref_fini: number; idref_fini_colori: number; precision: string }[]
  a_joindre: string
}

/** The body of POST / PUT, or null. A sending holds at least one reference or
 *  something to join. */
export function lireSaisieEchantillons(body: unknown): SaisieEchantillons | null {
  const p = corpsEchantillons.safeParse(body)
  if (!p.success) return null
  const lignes = p.data.lignes.map((l) => ({
    idref_fini: l.idref_fini, idref_fini_colori: l.idref_fini_colori ?? 0, precision: (l.precision ?? '').replace(/\s+/g, ' ').trim(),
  }))
  const a_joindre = (p.data.a_joindre ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim()
  if (lignes.length === 0 && !a_joindre) return null
  return { lignes, a_joindre }
}

export class RefusEchantillons extends Error {
  constructor(public statut: number, message: string) { super(message) }
}

async function ecrireLignes(tx: Sql, id: number, s: SaisieEchantillons): Promise<void> {
  await tx`DELETE FROM prospect_echantillons_ligne WHERE idechantillons = ${id}`
  for (const [i, l] of s.lignes.entries()) {
    await tx`INSERT INTO prospect_echantillons_ligne (idechantillons, ordre, idref_fini, idref_fini_colori, precision)
             VALUES (${id}, ${i}, ${l.idref_fini}, ${l.idref_fini_colori}, ${l.precision})`
  }
}

export async function creerEchantillons(idprospect: number, s: SaisieEchantillons, par: Auteur, sql: Sql = mpsPg()): Promise<{ id: number }> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const [p] = await tx`SELECT 1 FROM prospect WHERE idprospect = ${idprospect}`
    if (!p) throw new RefusEchantillons(404, 'Cette demande n’existe plus.')
    const [cree] = await tx<{ id: number }[]>`
      INSERT INTO prospect_echantillons (idprospect, a_joindre, cree_par_id, cree_par, modifie_par_id, modifie_par)
      VALUES (${idprospect}, ${s.a_joindre}, ${par.id}, ${par.nom}, ${par.id}, ${par.nom})
      RETURNING id`
    await ecrireLignes(tx, Number(cree.id), s)
    return { id: Number(cree.id) }
  }) as Promise<{ id: number }>
}

/** A sending a transport carries is Expe's: it is no longer changed here. */
async function libreOuRefus(tx: Sql, id: number): Promise<void> {
  const [pe] = await tx<{ idenvoi: number | null }[]>`
    SELECT ed.idenvoi FROM prospect_echantillons pe
      LEFT JOIN envoi_document ed ON ed.type_doc = 'echantillons' AND ed.iddocument = pe.id
     WHERE pe.id = ${id}`
  if (!pe) throw new RefusEchantillons(404, 'Cet envoi d’échantillons n’existe plus.')
  if (pe.idenvoi != null) {
    throw new RefusEchantillons(409, `Ces échantillons sont dans le transport N° ${pe.idenvoi} : défaites-le dans Expe pour les modifier.`)
  }
}

export async function modifierEchantillons(id: number, s: SaisieEchantillons, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await libreOuRefus(tx, id)
    await tx`UPDATE prospect_echantillons SET a_joindre = ${s.a_joindre}, modifie_le = now(), modifie_par_id = ${par.id}, modifie_par = ${par.nom}
              WHERE id = ${id}`
    await ecrireLignes(tx, id, s)
  })
}

export async function supprimerEchantillons(id: number, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await libreOuRefus(tx, id)
    await tx`DELETE FROM prospect_echantillons WHERE id = ${id}`
  })
}

/** The prospect a sending belongs to (the route checks it matches). */
export async function prospectDe(id: number, sql: Sql = mpsPg()): Promise<number | null> {
  const [r] = await sql<{ idprospect: number }[]>`SELECT idprospect FROM prospect_echantillons WHERE id = ${id}`
  return r ? Number(r.idprospect) : null
}

/** Expe › the eye on a sending: its lines and who receives it. */
export interface DetailEchantillons {
  id: number
  cree_le: string
  cree_par: string
  a_joindre: string
  lignes: LigneEchantillon[]
  prospect: { id: number; destinataire: string; email: string; telephone: string }
}

export async function detailEchantillons(id: number, sql: Sql = mpsPg()): Promise<DetailEchantillons | null> {
  const [r] = await sql<{
    id: number; idprospect: number; cree_le: string; cree_par: string | null; a_joindre: string
    societe: string | null; prenom: string | null; nom: string | null; email: string | null; telephone: string | null
  }[]>`
    SELECT pe.id, pe.idprospect, to_char(pe.cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI:SS') AS cree_le, pe.cree_par, pe.a_joindre,
           p.societe::text AS societe, p.prenom::text AS prenom, p.nom::text AS nom, p.email::text AS email, p.telephone::text AS telephone
      FROM prospect_echantillons pe LEFT JOIN prospect p ON p.idprospect = pe.idprospect
     WHERE pe.id = ${id}`
  if (!r) return null
  const lignes = (await lignesDe(sql, [id])).get(id) ?? []
  return {
    id, cree_le: r.cree_le, cree_par: txt(r.cree_par), a_joindre: r.a_joindre, lignes,
    prospect: { id: Number(r.idprospect), destinataire: destinataireProspect(r), email: txt(r.email), telephone: txt(r.telephone) },
  }
}

// ── What the transport tells the prospect's request ──────

/** Write on each prospect whose samples this transport carries what ETM's
 *  request shows of the shipment: the carrier, the tracking number and the
 *  day it left (prospect.idtransporteur / tracking_number / expe_catalogue).
 *  Only what is known is written: an empty field never erases what a person
 *  typed there before Expe. Called after every write of a transport. */
export async function reporterSurProspects(tx: Sql, idenvoi: number): Promise<void> {
  const rows = await tx<{ idprospect: number; idtransporteur: number; numero_suivi: string | null; parti_le: string | null }[]>`
    SELECT pe.idprospect, pe.idtransporteur, e.numero_suivi,
           (SELECT max(v.date_fait)::text FROM envoi_evenement v WHERE v.idenvoi = e.id AND v.type = 'parti' AND v.annule_le IS NULL) AS parti_le
      FROM envoi_document ed
      JOIN prospect_echantillons pe ON pe.id = ed.iddocument
      JOIN envoi e ON e.id = ed.idenvoi
     WHERE ed.idenvoi = ${idenvoi} AND ed.type_doc = 'echantillons'`
  for (const r of rows) {
    const suivi = txt(r.numero_suivi)
    if (num(r.idtransporteur) > 0) await tx`UPDATE prospect SET idtransporteur = ${num(r.idtransporteur)} WHERE idprospect = ${r.idprospect}`
    if (suivi) await tx`UPDATE prospect SET tracking_number = ${suivi} WHERE idprospect = ${r.idprospect}`
    if (r.parti_le) await tx`UPDATE prospect SET expe_catalogue = ${r.parti_le}::date WHERE idprospect = ${r.idprospect}`
  }
}
