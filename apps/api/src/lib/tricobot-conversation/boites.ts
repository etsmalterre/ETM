// The mailboxes Tricobot's conversation reads for a person (feature
// ia-general, Vincent 2026-12-22: « Laetitia, elle a ni contact, ni Isabelle.
// Isabelle, elle a contact et Isabelle. Vincent, il a contact, Isabelle et
// Vincent »). Ticked by an admin in the console's Utilisateurs, under the
// Tricobot rights; nothing by default, an admin too.
//
// - A mailbox that can be ticked: contact@ and the address of an ETM account,
//   in the company's domain only. Never an outside address.
// - « Voir comme »: Tricobot reads only the mailboxes ticked for BOTH the
//   person behind the session and the account looked through (as the
//   Triage's readers rule, lib/agents/triage/acces.ts): nobody reads
//   Isabelle's mail by looking through her account.
// - Read-only: it searches and reads; it never sends, labels nor archives.
// - Independent of the Triage's readers (isabelle@'s Triage stays Isabelle's
//   and Vincent's): this list is Tricobot's only.

import type { Request } from 'express'
import { mpsPg } from '../mps-pg.js'
import { TRIAGE_BOITE } from '../agents/triage/constantes.js'

export const DOMAINE = '@etsmalterre.com'

export interface BoitePossible {
  boite: string
  /** Who it is: « Boîte commune » or the account's name. */
  libelle: string
}

const norme = (b: string) => b.trim().toLowerCase()

/** contact@ first, then the address of every active account of the domain. */
export async function boitesPossibles(): Promise<BoitePossible[]> {
  const rows = await mpsPg()<{ email: string; prenom: string | null; nom: string | null }[]>`
    SELECT email, prenom, nom FROM utilisateur
    WHERE actif AND email IS NOT NULL AND lower(email) LIKE ${`%${DOMAINE}`}
    ORDER BY lower(email)`
  const contact = norme(TRIAGE_BOITE)
  const vues = new Set<string>([contact])
  const out: BoitePossible[] = [{ boite: contact, libelle: 'Boîte commune' }]
  for (const r of rows) {
    const b = norme(r.email)
    if (vues.has(b)) continue
    vues.add(b)
    out.push({ boite: b, libelle: `${r.prenom ?? ''} ${r.nom ?? ''}`.trim() || b })
  }
  return out
}

export async function boitesCochees(userId: number): Promise<string[]> {
  const rows = await mpsPg()<{ boite: string }[]>`
    SELECT boite FROM tricobot_boite WHERE idutilisateur = ${userId} ORDER BY boite`
  return rows.map((r) => r.boite)
}

/** Replaces a person's mailboxes. Refuses one that cannot be ticked. */
export async function cocherBoites(userId: number, boites: string[]): Promise<string[]> {
  const possibles = new Set((await boitesPossibles()).map((b) => b.boite))
  const voulues = [...new Set(boites.map(norme))]
  const refusees = voulues.filter((b) => !possibles.has(b))
  if (refusees.length) throw new BoiteRefusee(refusees)
  await mpsPg().begin(async (t) => {
    const tx = t as unknown as ReturnType<typeof mpsPg>
    await tx`DELETE FROM tricobot_boite WHERE idutilisateur = ${userId}`
    for (const b of voulues) await tx`INSERT INTO tricobot_boite (idutilisateur, boite) VALUES (${userId}, ${b})`
  })
  return boitesCochees(userId)
}

export class BoiteRefusee extends Error {
  constructor(readonly boites: string[]) {
    super(`mailbox not allowed: ${boites.join(', ')}`)
  }
}

/** Pure: the mailboxes of both accounts (« Voir comme »). */
export function intersection(reel: string[], vu: string[] | null): string[] {
  if (vu === null) return [...reel]
  const v = new Set(vu)
  return reel.filter((b) => v.has(b))
}

/** The mailboxes Tricobot may read for this request. */
export async function boitesLisibles(req: Pick<Request, 'userId' | 'session'>): Promise<string[]> {
  const vu = req.userId
  if (vu === undefined) return []
  const reel = req.session?.idutilisateur ?? vu
  const [mesBoites, sesBoites] = await Promise.all([boitesCochees(reel), reel === vu ? null : boitesCochees(vu)])
  return intersection(mesBoites, sesBoites)
}
