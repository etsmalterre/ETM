// The Tricobot chatbot's kept conversations and what it remembers of a person
// (Vincent 2026-12-22: reopen a conversation and go on, « se rappeler de ce que
// l'utilisateur lui a déjà dit »).
//
// - Everything is the person's own: every query carries idutilisateur, and
//   nobody else reads it, an admin neither. « Voir comme » keeps nothing and
//   shows nothing (proprietaire()).
// - Kept: the text said, the drafts written, the NAME of the documents given.
//   Vincent decided the answers built from a mail or a document are kept here
//   too. ⚠️ Never a mail's own text, a document's content nor a recording.
// - One year after its last message a conversation is erased (purgerFils, in
//   the nightly part of « Charge opérationnelle »); the person erases one
//   whenever they want. A souvenir stays until the person, or Tricobot at their
//   word, erases it.

import type { Request } from 'express'
import type { Brouillon } from './brouillons.js'
import { mpsPg } from '../mps-pg.js'

export const CONSERVATION_JOURS = 365
export const SOUVENIRS_MAX = 40
export const SOUVENIR_LONGUEUR_MAX = 300
const FILS_MAX = 100
const TITRE_MAX = 80

export interface Fil { id: number; titre: string; modifieLe: string }
export interface MessageGarde { role: 'personne' | 'tricobot'; texte: string; documents: string[]; brouillons: Brouillon[] }
export interface Souvenir { id: number; texte: string; creeLe: string }

/** Whose history this request reads and writes; null = none (« Voir comme »). */
export function proprietaire(req: Pick<Request, 'userId' | 'session'>): number | null {
  if (req.userId === undefined) return null
  return (req.session?.idutilisateur ?? req.userId) === req.userId ? req.userId : null
}

/** Pure: a conversation is named after its first question. */
export function titreFil(question: string): string {
  const t = question.replace(/\s+/g, ' ').trim()
  if (t.length <= TITRE_MAX) return t
  const coupe = t.slice(0, TITRE_MAX)
  const mot = coupe.lastIndexOf(' ')
  return `${(mot > 40 ? coupe.slice(0, mot) : coupe).trimEnd()}…`
}

/** Pure: the text as a LIKE pattern, its own signs taken literally. */
export const motif = (q: string) => `%${q.trim().replace(/[\\%_]/g, '\\$&')}%`

/** Pure: the piece of a text around the first of the words found. */
export function extrait(texte: string, mots: readonly string[], largeur = 240): string {
  const bas = texte.toLowerCase()
  const places = mots.map((m) => bas.indexOf(m.toLowerCase())).filter((i) => i >= 0)
  const debut = Math.max(0, (places.length ? Math.min(...places) : 0) - 80)
  const bout = texte.slice(debut, debut + largeur).replace(/\s+/g, ' ').trim()
  return `${debut > 0 ? '…' : ''}${bout}${debut + largeur < texte.length ? '…' : ''}`
}

/** Still within its year (the purge runs once a night). */
const vivant = () => mpsPg()`f.modifie_le > now() - make_interval(days => ${CONSERVATION_JOURS})`

export async function listerFils(userId: number, q = ''): Promise<Fil[]> {
  const s = mpsPg()
  const m = motif(q)
  const rows = await s<{ id: number; titre: string; modifie_le: Date }[]>`
    SELECT f.id, f.titre, f.modifie_le FROM tricobot_fil f
    WHERE f.idutilisateur = ${userId} AND ${vivant()}
      ${q.trim() ? s`AND (f.titre ILIKE ${m} OR EXISTS (SELECT 1 FROM tricobot_fil_message x WHERE x.idfil = f.id AND x.texte ILIKE ${m}))` : s``}
    ORDER BY f.modifie_le DESC LIMIT ${FILS_MAX}`
  return rows.map((r) => ({ id: r.id, titre: r.titre, modifieLe: r.modifie_le.toISOString() }))
}

/** Null when it is not this person's (or gone). */
export async function lireFilGarde(userId: number, id: number): Promise<{ titre: string; messages: MessageGarde[] } | null> {
  const s = mpsPg()
  const [f] = await s<{ titre: string }[]>`SELECT f.titre FROM tricobot_fil f WHERE f.id = ${id} AND f.idutilisateur = ${userId} AND ${vivant()}`
  if (!f) return null
  const messages = await s<MessageGarde[]>`
    SELECT role, texte, documents, brouillons FROM tricobot_fil_message WHERE idfil = ${id} ORDER BY id`
  return { titre: f.titre, messages: messages.map((m) => ({ role: m.role, texte: m.texte, documents: m.documents, brouillons: m.brouillons })) }
}

export async function supprimerFil(userId: number, id: number): Promise<boolean> {
  return (await mpsPg()`DELETE FROM tricobot_fil WHERE id = ${id} AND idutilisateur = ${userId}`).count > 0
}

/** Adds a question and its answer; opens a conversation when `fil` is not one of this person's. Returns its id. */
export async function garderEchange(
  userId: number,
  fil: number | undefined,
  e: { question: string; documents: string[]; reponse: string; brouillons: Brouillon[] },
): Promise<number> {
  return (await mpsPg().begin(async (t) => {
    const tx = t as unknown as ReturnType<typeof mpsPg>
    const [ouvert] = fil
      ? await tx<{ id: number }[]>`UPDATE tricobot_fil SET modifie_le = now() WHERE id = ${fil} AND idutilisateur = ${userId} RETURNING id`
      : []
    const id = ouvert?.id ?? (await tx<{ id: number }[]>`
      INSERT INTO tricobot_fil (idutilisateur, titre) VALUES (${userId}, ${titreFil(e.question)}) RETURNING id`)[0].id
    await tx`INSERT INTO tricobot_fil_message (idfil, role, texte, documents) VALUES (${id}, 'personne', ${e.question}, ${tx.json(e.documents)})`
    await tx`INSERT INTO tricobot_fil_message (idfil, role, texte, brouillons) VALUES (${id}, 'tricobot', ${e.reponse}, ${tx.json(e.brouillons as never)})`
    return id
  })) as number
}

/** Past conversations holding every word, newest first, with where they say it. */
export async function chercherFils(userId: number, recherche: string, sauf?: number): Promise<{ id: number; date: string; titre: string; extraits: string[] }[]> {
  const mots = recherche.split(/\s+/).filter((m) => m.length > 1).slice(0, 6)
  if (!mots.length) return (await listerFils(userId)).filter((f) => f.id !== sauf).slice(0, 8).map((f) => ({ id: f.id, date: f.modifieLe, titre: f.titre, extraits: [] }))
  const s = mpsPg()
  const tous = mots.map((m) => s`AND EXISTS (SELECT 1 FROM tricobot_fil_message x WHERE x.idfil = f.id AND x.texte ILIKE ${motif(m)})`)
  const fils = await s<{ id: number; titre: string; modifie_le: Date }[]>`
    SELECT f.id, f.titre, f.modifie_le FROM tricobot_fil f
    WHERE f.idutilisateur = ${userId} AND ${vivant()} AND f.id <> ${sauf ?? 0} ${tous.reduce((a, b) => s`${a} ${b}`, s``)}
    ORDER BY f.modifie_le DESC LIMIT 8`
  if (!fils.length) return []
  const messages = await s<{ idfil: number; texte: string }[]>`
    SELECT idfil, texte FROM tricobot_fil_message
    WHERE idfil = ANY(${fils.map((f) => f.id)}) AND texte ILIKE ANY(${mots.map(motif)}) ORDER BY id`
  return fils.map((f) => ({
    id: f.id, titre: f.titre, date: f.modifie_le.toISOString(),
    extraits: messages.filter((m) => m.idfil === f.id).slice(0, 2).map((m) => extrait(m.texte, mots)),
  }))
}

export async function purgerFils(): Promise<number> {
  return (await mpsPg()`DELETE FROM tricobot_fil WHERE modifie_le <= now() - make_interval(days => ${CONSERVATION_JOURS})`).count
}

// ── Souvenirs ──

export async function lireSouvenirs(userId: number): Promise<Souvenir[]> {
  const rows = await mpsPg()<{ id: number; texte: string; cree_le: Date }[]>`
    SELECT id, texte, cree_le FROM tricobot_souvenir WHERE idutilisateur = ${userId} ORDER BY id`
  return rows.map((r) => ({ id: r.id, texte: r.texte, creeLe: r.cree_le.toISOString() }))
}

/** Null when the person already has SOUVENIRS_MAX of them. */
export async function retenir(userId: number, texte: string): Promise<number | null> {
  const t = texte.replace(/\s+/g, ' ').trim().slice(0, SOUVENIR_LONGUEUR_MAX)
  const s = mpsPg()
  const [deja] = await s<{ id: number }[]>`SELECT id FROM tricobot_souvenir WHERE idutilisateur = ${userId} AND lower(texte) = lower(${t})`
  if (deja) return deja.id
  const [r] = await s<{ id: number }[]>`
    INSERT INTO tricobot_souvenir (idutilisateur, texte)
    SELECT ${userId}, ${t} WHERE (SELECT count(*) FROM tricobot_souvenir WHERE idutilisateur = ${userId}) < ${SOUVENIRS_MAX}
    RETURNING id`
  return r?.id ?? null
}

export async function oublier(userId: number, id: number): Promise<boolean> {
  return (await mpsPg()`DELETE FROM tricobot_souvenir WHERE id = ${id} AND idutilisateur = ${userId}`).count > 0
}
