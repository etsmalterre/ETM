// RH › Entretiens: storage of the interview campaigns (rules in
// rh-entretiens.ts, tables in rh-store.ts migration 8). On the RH database,
// through rh-store's own connection.
//
// Every writer starts by locking the campaign's row: a text can then never
// change between the moment it is read to be sealed in the Suivi and the
// moment the part is marked signed.

import type { Sql } from 'postgres'
import { createHash } from 'node:crypto'
import { conn, scellerEvenement, type SocieteRh } from './rh-store.js'
import { estArchive } from './rh-depart.js'
import {
  annexesFigees,
  evenementDeRemplacement,
  evenementsDEntretien,
  nettoyerPoints,
  participantSigne,
  refusAnnexe,
  refusPoints,
  statutPartie,
  texteSigne,
  titreEvenement,
  type PartieEntretien,
  type PointEntretien,
  type RefusEntretien,
  type StatutPartie,
  type TypeEntretien,
} from './rh-entretiens.js'

/** A write refused by a rule; the route turns the code into its answer. */
export class EntretienRefuse extends Error {
  constructor(public readonly code: RefusEntretien) { super(`rh: entretien ${code}`) }
}

export interface ChampsEntretien {
  titre: string
  type: TypeEntretien
  periode: string
}

export interface EntretienResume extends ChampsEntretien {
  id: number
  societe: SocieteRh
  /** ISO timestamp */
  creeLe: string
  participants: number
  /** Participants with nothing left to sign (rh-entretiens.ts `participantSigne`). */
  signes: number
}

/** The signed scan of a part: an attachment of a Suivi event of the employee. */
export interface SignaturePartie {
  idevenement: number
  /** YYYY-MM-DD, the day of the interview. */
  dateEntretien: string
  /** The scan, served by the Suivi's own route; null if the event has no attachment. */
  piece: { id: number; nom: string; typeMime: string } | null
}

export interface PartieParticipant {
  statut: StatutPartie
  signature: SignaturePartie | null
}

/** A file joined to a part (rh-entretiens.ts « Annexes »). Never the bytes. */
export interface AnnexeEntretien {
  id: number
  libelle: string
  nomFichier: string
  typeMime: string
  taille: number
  sha256: string
  /** ISO timestamp */
  ajouteLe: string
  ajoutePar: string
}

export interface ParticipantEntretien {
  id: number
  idemploye: number
  prenom: string
  nom: string
  poste: string
  societe: SocieteRh
  /** The employee has left (rh-depart.ts), computed at read time. */
  archive: boolean
  /** The personal part. */
  points: PointEntretien[]
  /** The personal part's annexes, in print order. */
  annexes: AnnexeEntretien[]
  generale: PartieParticipant
  personnelle: PartieParticipant
}

/** One campaign as the employee's fiche shows it. */
export interface EntretienEmploye {
  identretien: number
  idparticipant: number
  societe: SocieteRh
  titre: string
  type: TypeEntretien
  periode: string
  creeLe: string
  generale: PartieParticipant
  personnelle: PartieParticipant
}

export interface EntretienDetail extends ChampsEntretien {
  id: number
  societe: SocieteRh
  creeLe: string
  /** The general part, the same for every participant. */
  points: PointEntretien[]
  /** The general part's annexes, in print order. */
  annexes: AnnexeEntretien[]
  /** A general part is signed: the general points and annexes are frozen. */
  generaleFigee: boolean
  /** A document is signed: title, type and period are frozen, no delete. */
  signe: boolean
  participants: ParticipantEntretien[]
}

interface EntretienRow {
  id: number
  societe: SocieteRh
  titre: string
  type: TypeEntretien
  periode: string
  cree_le: Date
}

// ── Reads ──────────────────────────────────────────────

/** The campaigns, newest first; of one company when given. */
export async function listerEntretiens(societe?: SocieteRh): Promise<EntretienResume[]> {
  const s = await conn()
  const rows = await s.unsafe<Array<EntretienRow & { nb_generaux: string }>>(
    `SELECT e.id, e.societe, e.titre, e.type, e.periode, e.cree_le,
       (SELECT count(*) FROM entretien_point p WHERE p.identretien = e.id AND p.idparticipant IS NULL) AS nb_generaux
     FROM entretien e ${societe ? 'WHERE e.societe = $1' : ''} ORDER BY e.cree_le DESC, e.id DESC`,
    societe ? [societe] : [],
  )
  if (rows.length === 0) return []
  const parts = await s<Array<{ identretien: number; general: number | null; personnel: number | null; nb_personnels: string }>>`
    SELECT pa.identretien, pa.idevenement_general AS general, pa.idevenement_personnel AS personnel,
      (SELECT count(*) FROM entretien_point p WHERE p.idparticipant = pa.id) AS nb_personnels
    FROM entretien_participant pa WHERE pa.identretien IN ${s(rows.map((r) => r.id))}`
  return rows.map((r) => {
    const siens = parts.filter((p) => p.identretien === r.id)
    return {
      id: r.id,
      societe: r.societe,
      titre: r.titre,
      type: r.type,
      periode: r.periode,
      creeLe: r.cree_le.toISOString(),
      participants: siens.length,
      signes: siens.filter((p) => participantSigne(
        statutPartie(Number(r.nb_generaux), p.general !== null),
        statutPartie(Number(p.nb_personnels), p.personnel !== null),
      )).length,
    }
  })
}

/** The Suivi events that hold signed scans, by event id: the day of the
 *  interview and the scan itself (the event's first attachment). */
async function lireSignatures(s: Sql, ids: Array<number | null>): Promise<Map<number, SignaturePartie>> {
  const signatures = new Map<number, SignaturePartie>()
  const idsEvenements = ids.filter((x): x is number => x !== null)
  if (idsEvenements.length === 0) return signatures
  const evts = await s<Array<{ id: number; date_evenement: string; idpiece: number | null; nom: string | null; type_mime: string | null }>>`
    SELECT ev.id, to_char(ev.date_evenement, 'YYYY-MM-DD') AS date_evenement, pj.id AS idpiece, pj.nom, pj.type_mime
    FROM evenement ev
    LEFT JOIN LATERAL (
      SELECT id, nom, type_mime FROM evenement_piece WHERE idevenement = ev.id ORDER BY ordre LIMIT 1
    ) pj ON true
    WHERE ev.id IN ${s(idsEvenements)}`
  for (const ev of evts) {
    signatures.set(ev.id, {
      idevenement: ev.id,
      dateEntretien: ev.date_evenement,
      piece: ev.idpiece !== null ? { id: ev.idpiece, nom: ev.nom ?? '', typeMime: ev.type_mime ?? '' } : null,
    })
  }
  return signatures
}

/** The ids of ONE employee's Suivi events that belong to signed interviews
 *  (`evenementsDEntretien`): what the Suivi reserves to the Entretiens tab, and
 *  the only attachments that tab may open. */
export async function idsEvenementsEntretien(idemploye: number): Promise<Set<number>> {
  const s = await conn()
  const parts = await s<Array<{ general: number | null; personnel: number | null }>>`
    SELECT idevenement_general AS general, idevenement_personnel AS personnel
    FROM entretien_participant WHERE idemploye = ${idemploye}`
  const pointes = parts.flatMap((p) => [p.general, p.personnel]).filter((x): x is number => x !== null)
  if (pointes.length === 0) return new Set()
  const evenements = await s<Array<{ id: number; rectifie: number | null }>>`
    SELECT id, rectifie FROM evenement WHERE idemploye = ${idemploye}`
  return evenementsDEntretien(evenements, pointes)
}

/** The campaigns ONE employee takes part in, newest first, with where their
 *  two parts stand: what the fiche shows, and where the signed paper is filed
 *  (RH › Employés, card « Entretiens »). Same statuses as `lireEntretien`. */
export async function listerEntretiensEmploye(idemploye: number): Promise<EntretienEmploye[]> {
  const s = await conn()
  const rows = await s<Array<EntretienRow & {
    idparticipant: number; general: number | null; personnel: number | null; nb_generaux: string; nb_personnels: string
  }>>`
    SELECT e.id, e.societe, e.titre, e.type, e.periode, e.cree_le,
      pa.id AS idparticipant, pa.idevenement_general AS general, pa.idevenement_personnel AS personnel,
      (SELECT count(*) FROM entretien_point p WHERE p.identretien = e.id AND p.idparticipant IS NULL) AS nb_generaux,
      (SELECT count(*) FROM entretien_point p WHERE p.idparticipant = pa.id) AS nb_personnels
    FROM entretien_participant pa JOIN entretien e ON e.id = pa.identretien
    WHERE pa.idemploye = ${idemploye} ORDER BY e.cree_le DESC, e.id DESC`
  const signatures = await lireSignatures(s, rows.flatMap((r) => [r.general, r.personnel]))
  const partie = (nb: string, idevenement: number | null): PartieParticipant => ({
    statut: statutPartie(Number(nb), idevenement !== null),
    signature: idevenement !== null ? (signatures.get(idevenement) ?? null) : null,
  })
  return rows.map((r) => ({
    identretien: r.id,
    idparticipant: r.idparticipant,
    societe: r.societe,
    titre: r.titre,
    type: r.type,
    periode: r.periode,
    creeLe: r.cree_le.toISOString(),
    generale: partie(r.nb_generaux, r.general),
    personnelle: partie(r.nb_personnels, r.personnel),
  }))
}

/** A campaign with its general part and its participants, each with their
 *  personal part and where both parts stand. `aujourdhui`: YYYY-MM-DD, Paris. */
/** The company of a campaign, or null when there is none (the RH lock). */
export async function societeEntretien(id: number): Promise<'etm' | 'trm' | null> {
  const s = await conn()
  const [r] = await s<{ societe: 'etm' | 'trm' }[]>`SELECT societe FROM entretien WHERE id = ${id}`
  return r?.societe ?? null
}

export async function lireEntretien(id: number, aujourdhui: string): Promise<EntretienDetail | null> {
  const s = await conn()
  const [e] = await s<EntretienRow[]>`SELECT id, societe, titre, type, periode, cree_le FROM entretien WHERE id = ${id}`
  if (!e) return null
  const points = await s<Array<{ idparticipant: number | null; titre: string; texte: string }>>`
    SELECT idparticipant, titre, texte FROM entretien_point WHERE identretien = ${id} ORDER BY ordre, id`
  const parts = await s<Array<{
    id: number; idemploye: number; prenom: string; nom: string; poste: string; societe: SocieteRh
    date_depart: string | null; general: number | null; personnel: number | null
  }>>`
    SELECT pa.id, pa.idemploye, em.prenom, em.nom, em.poste, em.societe,
      to_char(em.date_depart, 'YYYY-MM-DD') AS date_depart,
      pa.idevenement_general AS general, pa.idevenement_personnel AS personnel
    FROM entretien_participant pa JOIN employe em ON em.id = pa.idemploye
    WHERE pa.identretien = ${id} ORDER BY em.prenom, em.nom, pa.id`
  const signatures = await lireSignatures(s, parts.flatMap((p) => [p.general, p.personnel]))
  const annexes = await lireAnnexes(s, id)
  const generaux = points.filter((p) => p.idparticipant === null).map((p) => ({ titre: p.titre, texte: p.texte }))
  const partie = (nb: number, idevenement: number | null): PartieParticipant => ({
    statut: statutPartie(nb, idevenement !== null),
    signature: idevenement !== null ? (signatures.get(idevenement) ?? null) : null,
  })
  const participants = parts.map((p): ParticipantEntretien => {
    const siens = points.filter((x) => x.idparticipant === p.id).map((x) => ({ titre: x.titre, texte: x.texte }))
    return {
      id: p.id,
      idemploye: p.idemploye,
      prenom: p.prenom,
      nom: p.nom,
      poste: p.poste,
      societe: p.societe,
      archive: estArchive(p.date_depart, aujourdhui),
      points: siens,
      annexes: annexes.filter((a) => a.idparticipant === p.id).map(sansParticipant),
      generale: partie(generaux.length, p.general),
      personnelle: partie(siens.length, p.personnel),
    }
  })
  return {
    id: e.id,
    societe: e.societe,
    titre: e.titre,
    type: e.type,
    periode: e.periode,
    creeLe: e.cree_le.toISOString(),
    points: generaux,
    annexes: annexes.filter((a) => a.idparticipant === null).map(sansParticipant),
    generaleFigee: parts.some((p) => p.general !== null),
    signe: parts.some((p) => p.general !== null || p.personnel !== null),
    participants,
  }
}

interface AnnexeRow {
  id: number
  idparticipant: number | null
  libelle: string
  nom_fichier: string
  type_mime: string
  taille: number
  sha256: string
  ajoute_le: Date
  ajoute_par: string
}

const versAnnexe = (r: AnnexeRow): AnnexeEntretien & { idparticipant: number | null } => ({
  id: r.id,
  idparticipant: r.idparticipant,
  libelle: r.libelle,
  nomFichier: r.nom_fichier,
  typeMime: r.type_mime,
  taille: r.taille,
  sha256: r.sha256,
  ajouteLe: r.ajoute_le.toISOString(),
  ajoutePar: r.ajoute_par,
})

const sansParticipant = ({ idparticipant: _p, ...a }: AnnexeEntretien & { idparticipant: number | null }): AnnexeEntretien => a

/** Every annex of a campaign, in print order. Never the bytes. */
async function lireAnnexes(s: Sql, identretien: number): Promise<Array<AnnexeEntretien & { idparticipant: number | null }>> {
  const rows = await s<AnnexeRow[]>`
    SELECT id, idparticipant, libelle, nom_fichier, type_mime, taille, sha256, ajoute_le, ajoute_par
    FROM entretien_annexe WHERE identretien = ${identretien} ORDER BY ordre, id`
  return rows.map(versAnnexe)
}

/** One annex with its bytes, scoped to the campaign. */
export async function lireAnnexe(
  identretien: number,
  idannexe: number,
): Promise<{ nomFichier: string; typeMime: string; contenu: Buffer } | null> {
  const s = await conn()
  const [row] = await s<Array<{ nom_fichier: string; type_mime: string; contenu: Buffer }>>`
    SELECT nom_fichier, type_mime, contenu FROM entretien_annexe
    WHERE id = ${idannexe} AND identretien = ${identretien}`
  return row ? { nomFichier: row.nom_fichier, typeMime: row.type_mime, contenu: row.contenu } : null
}

/** The bytes of a campaign's annexes, by id: what the printed documents append. */
export async function contenusAnnexes(identretien: number): Promise<Map<number, { typeMime: string; contenu: Buffer }>> {
  const s = await conn()
  const rows = await s<Array<{ id: number; type_mime: string; contenu: Buffer }>>`
    SELECT id, type_mime, contenu FROM entretien_annexe WHERE identretien = ${identretien}`
  return new Map(rows.map((r) => [r.id, { typeMime: r.type_mime, contenu: r.contenu }]))
}

// ── Writes ─────────────────────────────────────────────

/** Lock the campaign's row for the transaction. Throws `introuvable`. */
async function verrouiller(tx: Sql, id: number): Promise<EntretienRow> {
  const [e] = await tx<EntretienRow[]>`
    SELECT id, societe, titre, type, periode, cree_le FROM entretien WHERE id = ${id} FOR UPDATE`
  if (!e) throw new EntretienRefuse('introuvable')
  return e
}

async function aUneSignature(tx: Sql, id: number): Promise<boolean> {
  const [row] = await tx<{ n: string }[]>`
    SELECT count(*) AS n FROM entretien_participant
    WHERE identretien = ${id} AND (idevenement_general IS NOT NULL OR idevenement_personnel IS NOT NULL)`
  return Number(row.n) > 0
}

async function insererPoints(tx: Sql, identretien: number, idparticipant: number | null, points: PointEntretien[]): Promise<void> {
  let ordre = 0
  for (const p of points) {
    await tx`
      INSERT INTO entretien_point (identretien, idparticipant, ordre, titre, texte)
      VALUES (${identretien}, ${idparticipant}, ${ordre++}, ${p.titre}, ${p.texte})`
  }
}

/** A new campaign: its participants are the company's employees who have not
 *  left on that day, its general part the points given (a duplicate's). */
export async function creerEntretien(
  societe: SocieteRh,
  c: ChampsEntretien,
  points: PointEntretien[],
  par: string,
  aujourdhui: string,
): Promise<number> {
  const propres = nettoyerPoints(points)
  const refus = refusPoints(propres)
  if (refus) throw new EntretienRefuse(refus)
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO entretien (societe, titre, type, periode, cree_par, modifie_par)
      VALUES (${societe}, ${c.titre}, ${c.type}, ${c.periode}, ${par}, ${par})
      RETURNING id`
    await tx`
      INSERT INTO entretien_participant (identretien, idemploye)
      SELECT ${row.id}, id FROM employe
      WHERE societe = ${societe} AND (date_depart IS NULL OR date_depart > ${aujourdhui}::date)`
    await insererPoints(tx, row.id, null, propres)
    return row.id
  }) as Promise<number>
}

/** Title, type and period: they print on every document, so they freeze with
 *  the first signature. */
export async function modifierEntretien(id: number, c: ChampsEntretien, par: string): Promise<void> {
  const s = await conn()
  await s.begin(async (t) => {
    const tx = t as unknown as Sql
    const avant = await verrouiller(tx, id)
    const change = avant.titre !== c.titre || avant.type !== c.type || avant.periode !== c.periode
    if (!change) return
    if (await aUneSignature(tx, id)) throw new EntretienRefuse('entretien_signe')
    await tx`
      UPDATE entretien SET titre = ${c.titre}, type = ${c.type}, periode = ${c.periode},
        modifie_le = now(), modifie_par = ${par}
      WHERE id = ${id}`
  })
}

/** Delete a campaign no document of which is signed. */
export async function supprimerEntretien(id: number): Promise<void> {
  const s = await conn()
  await s.begin(async (t) => {
    const tx = t as unknown as Sql
    await verrouiller(tx, id)
    if (await aUneSignature(tx, id)) throw new EntretienRefuse('entretien_signe')
    await tx`DELETE FROM entretien WHERE id = ${id}`
  })
}

/** Replace the points of a part: the general one (`idparticipant` null) or one
 *  participant's personal one. Refused once that part is signed. Returns how
 *  many points are stored. */
export async function ecrirePoints(
  identretien: number,
  idparticipant: number | null,
  points: PointEntretien[],
  par: string,
): Promise<number> {
  const propres = nettoyerPoints(points)
  const refus = refusPoints(propres)
  if (refus) throw new EntretienRefuse(refus)
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    await verrouiller(tx, identretien)
    if (idparticipant === null) {
      const [row] = await tx<{ n: string }[]>`
        SELECT count(*) AS n FROM entretien_participant
        WHERE identretien = ${identretien} AND idevenement_general IS NOT NULL`
      if (Number(row.n) > 0) throw new EntretienRefuse('partie_signee')
      await tx`DELETE FROM entretien_point WHERE identretien = ${identretien} AND idparticipant IS NULL`
    } else {
      const [pa] = await tx<{ personnel: number | null }[]>`
        SELECT idevenement_personnel AS personnel FROM entretien_participant
        WHERE id = ${idparticipant} AND identretien = ${identretien}`
      if (!pa) throw new EntretienRefuse('introuvable')
      if (pa.personnel !== null) throw new EntretienRefuse('partie_signee')
      await tx`DELETE FROM entretien_point WHERE identretien = ${identretien} AND idparticipant = ${idparticipant}`
    }
    await insererPoints(tx, identretien, idparticipant, propres)
    await tx`UPDATE entretien SET modifie_le = now(), modifie_par = ${par} WHERE id = ${identretien}`
    return propres.length
  }) as Promise<number>
}

/** Add an employee of the campaign's company to it. */
export async function ajouterParticipant(identretien: number, idemploye: number): Promise<number> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    const e = await verrouiller(tx, identretien)
    const [em] = await tx<{ societe: SocieteRh }[]>`SELECT societe FROM employe WHERE id = ${idemploye}`
    if (!em) throw new EntretienRefuse('introuvable')
    if (em.societe !== e.societe) throw new EntretienRefuse('autre_societe')
    const [deja] = await tx<{ id: number }[]>`
      SELECT id FROM entretien_participant WHERE identretien = ${identretien} AND idemploye = ${idemploye}`
    if (deja) throw new EntretienRefuse('deja_participant')
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO entretien_participant (identretien, idemploye) VALUES (${identretien}, ${idemploye}) RETURNING id`
    return row.id
  }) as Promise<number>
}

/** Remove a participant who has no signed document; the personal points go
 *  with the row. Returns the employee's id. */
export async function retirerParticipant(identretien: number, idparticipant: number): Promise<number> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    await verrouiller(tx, identretien)
    const [pa] = await tx<{ idemploye: number; general: number | null; personnel: number | null }[]>`
      SELECT idemploye, idevenement_general AS general, idevenement_personnel AS personnel
      FROM entretien_participant WHERE id = ${idparticipant} AND identretien = ${identretien}`
    if (!pa) throw new EntretienRefuse('introuvable')
    if (pa.general !== null || pa.personnel !== null) throw new EntretienRefuse('participant_signe')
    await tx`DELETE FROM entretien_participant WHERE id = ${idparticipant}`
    return pa.idemploye
  }) as Promise<number>
}

/** Is the part (`idparticipant` null = the general one) frozen? Under the
 *  campaign's lock. Throws `introuvable` for a participant of another campaign. */
async function partieFigee(tx: Sql, identretien: number, idparticipant: number | null): Promise<boolean> {
  if (idparticipant === null) {
    const [row] = await tx<{ n: string }[]>`
      SELECT count(*) AS n FROM entretien_participant
      WHERE identretien = ${identretien} AND idevenement_general IS NOT NULL`
    return annexesFigees({ personnelle: false, generaleSignee: Number(row.n) > 0, personnelleSignee: false })
  }
  const [pa] = await tx<{ personnel: number | null }[]>`
    SELECT idevenement_personnel AS personnel FROM entretien_participant
    WHERE id = ${idparticipant} AND identretien = ${identretien}`
  if (!pa) throw new EntretienRefuse('introuvable')
  return annexesFigees({ personnelle: true, generaleSignee: false, personnelleSignee: pa.personnel !== null })
}

/** The part an annex belongs to, under the campaign's lock; throws `introuvable`
 *  for an annex of another campaign, `partie_signee` once its part is frozen. */
async function annexeModifiable(tx: Sql, identretien: number, idannexe: number): Promise<{ idparticipant: number | null }> {
  const [a] = await tx<{ idparticipant: number | null }[]>`
    SELECT idparticipant FROM entretien_annexe WHERE id = ${idannexe} AND identretien = ${identretien}`
  if (!a) throw new EntretienRefuse('introuvable')
  if (await partieFigee(tx, identretien, a.idparticipant)) throw new EntretienRefuse('partie_signee')
  return a
}

/** Join a file to a part, last in its print order. The bytes were checked by
 *  the route (a PDF it can append, an image it can embed). */
export async function ajouterAnnexe(
  identretien: number,
  idparticipant: number | null,
  f: { libelle: string; nomFichier: string; typeMime: string; contenu: Buffer },
  par: string,
): Promise<AnnexeEntretien> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    await verrouiller(tx, identretien)
    const figee = await partieFigee(tx, identretien, idparticipant)
    const [{ n, ordre }] = await tx<{ n: string; ordre: number | null }[]>`
      SELECT count(*) AS n, max(ordre) AS ordre FROM entretien_annexe
      WHERE identretien = ${identretien} AND idparticipant IS NOT DISTINCT FROM ${idparticipant}::int`
    const refus = refusAnnexe({ figee, dejaLa: Number(n), typeMime: f.typeMime, taille: f.contenu.length })
    if (refus) throw new EntretienRefuse(refus)
    const sha = createHash('sha256').update(f.contenu).digest('hex')
    const [row] = await tx<AnnexeRow[]>`
      INSERT INTO entretien_annexe (identretien, idparticipant, ordre, libelle, nom_fichier, type_mime, taille, sha256, contenu, ajoute_par)
      VALUES (${identretien}, ${idparticipant}, ${(ordre ?? -1) + 1}, ${f.libelle}, ${f.nomFichier}, ${f.typeMime},
              ${f.contenu.length}, ${sha}, ${f.contenu}, ${par})
      RETURNING id, idparticipant, libelle, nom_fichier, type_mime, taille, sha256, ajoute_le, ajoute_par`
    await tx`UPDATE entretien SET modifie_le = now(), modifie_par = ${par} WHERE id = ${identretien}`
    return sansParticipant(versAnnexe(row))
  }) as Promise<AnnexeEntretien>
}

/** Rename an annex: its label prints in the part's list, so it freezes too. */
export async function renommerAnnexe(identretien: number, idannexe: number, libelle: string, par: string): Promise<void> {
  const s = await conn()
  await s.begin(async (t) => {
    const tx = t as unknown as Sql
    await verrouiller(tx, identretien)
    await annexeModifiable(tx, identretien, idannexe)
    await tx`UPDATE entretien_annexe SET libelle = ${libelle} WHERE id = ${idannexe}`
    await tx`UPDATE entretien SET modifie_le = now(), modifie_par = ${par} WHERE id = ${identretien}`
  })
}

/** Remove an annex from a part that is not signed. Returns its part. */
export async function supprimerAnnexe(identretien: number, idannexe: number, par: string): Promise<{ idparticipant: number | null }> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    await verrouiller(tx, identretien)
    const a = await annexeModifiable(tx, identretien, idannexe)
    await tx`DELETE FROM entretien_annexe WHERE id = ${idannexe}`
    await tx`UPDATE entretien SET modifie_le = now(), modifie_par = ${par} WHERE id = ${identretien}`
    return a
  }) as Promise<{ idparticipant: number | null }>
}

export interface ScanSigne {
  nom: string
  typeMime: string
  contenu: Buffer
}

/** File the signed scan of a part in the employee's Suivi and mark the part
 *  signed, in one transaction. A first scan is an « Entretien » event dated the
 *  day of the interview, whose content is the text of the points as printed; a
 *  later one (a wrong scan) is a rectificatif of the event the part pointed at,
 *  and the part then points at it. Never an edit of the Suivi. */
export async function signerPartie(
  identretien: number,
  idparticipant: number,
  partie: PartieEntretien,
  dateEntretien: string,
  scan: ScanSigne,
  par: string,
): Promise<{ idemploye: number; idevenement: number; hash: string; remplace: number | null }> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    const e = await verrouiller(tx, identretien)
    const [pa] = await tx<{ idemploye: number; general: number | null; personnel: number | null }[]>`
      SELECT idemploye, idevenement_general AS general, idevenement_personnel AS personnel
      FROM entretien_participant WHERE id = ${idparticipant} AND identretien = ${identretien}`
    if (!pa) throw new EntretienRefuse('introuvable')
    const points = partie === 'generale'
      ? await tx<PointEntretien[]>`
          SELECT titre, texte FROM entretien_point
          WHERE identretien = ${identretien} AND idparticipant IS NULL ORDER BY ordre, id`
      : await tx<PointEntretien[]>`
          SELECT titre, texte FROM entretien_point
          WHERE identretien = ${identretien} AND idparticipant = ${idparticipant} ORDER BY ordre, id`
    if (points.length === 0) throw new EntretienRefuse('partie_vide')
    // The annexes joined to the paper: sealed with the text by label, name and hash.
    const annexes = await tx<Array<{ libelle: string; nom_fichier: string; sha256: string }>>`
      SELECT libelle, nom_fichier, sha256 FROM entretien_annexe
      WHERE identretien = ${identretien}
        AND idparticipant IS NOT DISTINCT FROM ${partie === 'generale' ? null : idparticipant}::int
      ORDER BY ordre, id`
    const actuel = partie === 'generale' ? pa.general : pa.personnel
    const piece = [{ nom: scan.nom, typeMime: scan.typeMime, contenu: scan.contenu }]
    const scelle = actuel === null
      ? await scellerEvenement(tx, pa.idemploye, {
          dateEvenement: dateEntretien,
          type: 'entretien',
          titre: titreEvenement(e.titre, e.periode, partie),
          presents: '',
          contenu: texteSigne(
            points.map((p) => ({ titre: p.titre, texte: p.texte })),
            annexes.map((a) => ({ libelle: a.libelle, nomFichier: a.nom_fichier, sha256: a.sha256 })),
          ),
          rectifie: null,
        }, piece, par)
      : await scellerEvenement(tx, pa.idemploye, {
          dateEvenement: dateEntretien,
          type: 'rectificatif',
          ...evenementDeRemplacement(e.titre, e.periode, partie, actuel),
          presents: '',
          rectifie: actuel,
        }, piece, par)
    if (partie === 'generale') {
      await tx`UPDATE entretien_participant SET idevenement_general = ${scelle.id} WHERE id = ${idparticipant}`
    } else {
      await tx`UPDATE entretien_participant SET idevenement_personnel = ${scelle.id} WHERE id = ${idparticipant}`
    }
    return { idemploye: pa.idemploye, idevenement: scelle.id, hash: scelle.hash, remplace: actuel }
  }) as Promise<{ idemploye: number; idevenement: number; hash: string; remplace: number | null }>
}
