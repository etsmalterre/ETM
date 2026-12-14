// Expe › Transporteurs (repo expe; Vincent 2026-11-30): the carriers' sheet
// and the people to write to.
//
// The carrier is the legacy `transporteur` row, shared with ETM (the carrier
// of an avis, of a bon de transfert): its name, one phone, one mail, a
// comment, and `est_visible` (a hidden carrier leaves every choice list, its
// documents keep it). Expe edits it in place and may create one.
//
// Its people are Expe's own table `transporteur_contact` (migration 0094):
// ETM's `contact` has no carrier link. A contact ticked
// `destinataire_demande` is put in « À » of every pickup request to that
// carrier (routes/expe-transport.ts), one ticked `destinataire_cotation` in
// « À » of every price request (migration 0099: carriers have their own
// address for that, cotation@transports-cognard.fr…); the carrier's own mail
// is offered when none is. A contact is archived, never deleted.
//
// Expe's own settings of a carrier live in `expe_transporteur` (migration
// 0127), one row once a setting is given. The first one: `lien_suivi`, the
// address of its public tracking page (lib/expe-lien-suivi.ts).

import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import type { Auteur } from './expe-envoi.js'
import { lireLien } from './expe-lien-suivi.js'

export interface ContactTransporteur {
  id: number
  prenom: string
  nom: string
  /** What the person does there: « Exploitation », « Facturation »… */
  fonction: string
  tel: string
  mail: string
  /** Put in « À » of the pickup requests. */
  destinataire_demande: boolean
  /** Put in « À » of the price requests. */
  destinataire_cotation: boolean
  /** Put in « À » of a clarification of an invoice (its accounts, often). */
  destinataire_facture: boolean
}

export interface FicheTransporteur {
  id: number
  nom: string
  tel: string
  mail: string
  commentaire: string
  /** Offered in the choice lists (Expe and ETM). */
  visible: boolean
  /** The address of its public tracking page, « {numero} » standing for the
   *  shipment's number; '' when it has none (lib/expe-lien-suivi.ts). */
  lien_suivi: string
  contacts: ContactTransporteur[]
}

const txt = (v: unknown): string => (v == null ? '' : String(v).trim())

/** Every carrier with its contacts, visible ones first, by name. */
export async function listerFiches(sql: Sql = mpsPg()): Promise<FicheTransporteur[]> {
  const [transporteurs, contacts] = await Promise.all([
    sql<{ id: number; nom: string | null; tel: string | null; mail: string | null; commentaire: string | null; est_visible: number | null; lien_suivi: string | null }[]>`
      SELECT t.idtransporteur AS id, t.nom::text AS nom, t.tel::text AS tel, t.mail::text AS mail, t.commentaire::text AS commentaire, t.est_visible,
             x.lien_suivi
        FROM transporteur t
        LEFT JOIN expe_transporteur x ON x.idtransporteur = t.idtransporteur`,
    sql<(ContactTransporteur & { idtransporteur: number })[]>`
      SELECT id, idtransporteur, prenom, nom, fonction, tel, mail, destinataire_demande, destinataire_cotation, destinataire_facture
        FROM transporteur_contact WHERE archive_le IS NULL ORDER BY nom, prenom, id`,
  ])
  return transporteurs
    .map((t) => ({
      id: Number(t.id),
      nom: txt(t.nom),
      tel: txt(t.tel),
      mail: txt(t.mail),
      // Legacy comments carry \r line ends.
      commentaire: txt(t.commentaire).replace(/\r\n?/g, '\n'),
      visible: Number(t.est_visible) === 1,
      lien_suivi: txt(t.lien_suivi),
      contacts: contacts.filter((c) => Number(c.idtransporteur) === Number(t.id)).map((c) => ({
        id: Number(c.id), prenom: c.prenom, nom: c.nom, fonction: c.fonction, tel: c.tel, mail: c.mail,
        destinataire_demande: c.destinataire_demande, destinataire_cotation: c.destinataire_cotation, destinataire_facture: c.destinataire_facture,
      })),
    }))
    .filter((t) => t.nom !== '')
    .sort((a, b) => Number(b.visible) - Number(a.visible) || a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' }))
}

export class RefusTransporteur extends Error {
  constructor(public code: 'introuvable' | 'nom_vide' | 'nom_pris', message: string) { super(message) }
}

const MAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const mailOuVide = z.string().trim().max(200).refine((s) => s === '' || MAIL.test(s), 'Adresse e-mail invalide')

const corpsTransporteur = z.object({
  nom: z.string().trim().min(1).max(100).optional(),
  tel: z.string().trim().max(60).optional(),
  mail: mailOuVide.optional(),
  commentaire: z.string().max(2000).optional(),
  visible: z.boolean().optional(),
  lien_suivi: z.string().max(1000).optional(),
})
export type ModifTransporteur = z.infer<typeof corpsTransporteur>

export function lireModifTransporteur(body: unknown): ModifTransporteur | null {
  const p = corpsTransporteur.safeParse(body)
  if (!p.success || Object.values(p.data).every((v) => v === undefined)) return null
  if (p.data.lien_suivi === undefined) return p.data
  // Stored as a web address or not at all: the customer's browser opens it.
  const lien = lireLien(p.data.lien_suivi)
  return lien === null ? null : { ...p.data, lien_suivi: lien }
}

async function nomLibre(tx: Sql, nom: string, sauf: number): Promise<void> {
  const pris = await tx`SELECT 1 FROM transporteur WHERE lower(trim(nom::text)) = lower(${nom}) AND idtransporteur <> ${sauf} LIMIT 1`
  if (pris.length > 0) throw new RefusTransporteur('nom_pris', 'Un transporteur porte déjà ce nom.')
}

/** A new carrier, visible. Returns its id. */
export async function creerTransporteur(nom: string, sql: Sql = mpsPg()): Promise<number> {
  const n = nom.trim()
  if (!n) throw new RefusTransporteur('nom_vide', 'Le nom du transporteur est obligatoire.')
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql
    await nomLibre(tx, n, 0)
    const [cree] = await tx<{ id: number }[]>`
      INSERT INTO transporteur (nom, tel, fax, mail, commentaire, est_visible, destinatairefax)
      VALUES (${n}, '', '', '', '', 1, '') RETURNING idtransporteur AS id`
    return Number(cree.id)
  }) as Promise<number>
}

export async function modifierTransporteur(id: number, m: ModifTransporteur, sql: Sql = mpsPg()): Promise<void> {
  await sql.begin(async (t) => {
    const tx = t as unknown as Sql
    const existe = await tx`SELECT 1 FROM transporteur WHERE idtransporteur = ${id}`
    if (existe.length === 0) throw new RefusTransporteur('introuvable', 'Ce transporteur n’existe plus.')
    if (m.nom !== undefined) {
      await nomLibre(tx, m.nom, id)
      await tx`UPDATE transporteur SET nom = ${m.nom} WHERE idtransporteur = ${id}`
    }
    if (m.tel !== undefined) await tx`UPDATE transporteur SET tel = ${m.tel} WHERE idtransporteur = ${id}`
    if (m.mail !== undefined) await tx`UPDATE transporteur SET mail = ${m.mail} WHERE idtransporteur = ${id}`
    if (m.commentaire !== undefined) await tx`UPDATE transporteur SET commentaire = ${m.commentaire} WHERE idtransporteur = ${id}`
    if (m.visible !== undefined) await tx`UPDATE transporteur SET est_visible = ${m.visible ? 1 : 0} WHERE idtransporteur = ${id}`
    if (m.lien_suivi !== undefined) {
      await tx`
        INSERT INTO expe_transporteur (idtransporteur, lien_suivi, modifie_le) VALUES (${id}, ${m.lien_suivi}, now())
        ON CONFLICT (idtransporteur) DO UPDATE SET lien_suivi = EXCLUDED.lien_suivi, modifie_le = now()`
    }
  })
}

const corpsContact = z.object({
  prenom: z.string().trim().max(80).default(''),
  nom: z.string().trim().max(80).default(''),
  fonction: z.string().trim().max(80).default(''),
  tel: z.string().trim().max(60).default(''),
  mail: mailOuVide.default(''),
  destinataire_demande: z.boolean().default(false),
  destinataire_cotation: z.boolean().default(false),
  destinataire_facture: z.boolean().default(false),
}).refine((c) => c.nom !== '' || c.prenom !== '' || c.mail !== '', 'Un nom ou une adresse e-mail est obligatoire')
export type SaisieContact = z.infer<typeof corpsContact>

export function lireContact(body: unknown): SaisieContact | null {
  const p = corpsContact.safeParse(body)
  return p.success ? p.data : null
}

export async function ajouterContact(idtransporteur: number, c: SaisieContact, par: Auteur, sql: Sql = mpsPg()): Promise<number> {
  const existe = await sql`SELECT 1 FROM transporteur WHERE idtransporteur = ${idtransporteur}`
  if (existe.length === 0) throw new RefusTransporteur('introuvable', 'Ce transporteur n’existe plus.')
  const [cree] = await sql<{ id: number }[]>`
    INSERT INTO transporteur_contact (idtransporteur, prenom, nom, fonction, tel, mail, destinataire_demande, destinataire_cotation, destinataire_facture, cree_par_id, cree_par)
    VALUES (${idtransporteur}, ${c.prenom}, ${c.nom}, ${c.fonction}, ${c.tel}, ${c.mail}, ${c.destinataire_demande}, ${c.destinataire_cotation}, ${c.destinataire_facture}, ${par.id}, ${par.nom})
    RETURNING id`
  return Number(cree.id)
}

export async function modifierContact(id: number, c: SaisieContact, sql: Sql = mpsPg()): Promise<void> {
  const fait = await sql`
    UPDATE transporteur_contact
       SET prenom = ${c.prenom}, nom = ${c.nom}, fonction = ${c.fonction}, tel = ${c.tel}, mail = ${c.mail},
           destinataire_demande = ${c.destinataire_demande}, destinataire_cotation = ${c.destinataire_cotation},
           destinataire_facture = ${c.destinataire_facture}
     WHERE id = ${id} AND archive_le IS NULL RETURNING id`
  if (fait.length === 0) throw new RefusTransporteur('introuvable', 'Ce contact n’existe plus.')
}

export async function archiverContact(id: number, sql: Sql = mpsPg()): Promise<void> {
  const fait = await sql`UPDATE transporteur_contact SET archive_le = now() WHERE id = ${id} AND archive_le IS NULL RETURNING id`
  if (fait.length === 0) throw new RefusTransporteur('introuvable', 'Ce contact n’existe plus.')
}

export interface Destinataire { email: string; name?: string; source: 'contact' | 'manual'; contactId?: number }

/** Who a price request to this carrier goes to: its contacts ticked
 *  « Demandes de prix », else those of the pickup requests, else its own
 *  mail; the others as suggestions. Pure. */
export function destinatairesCotation(f: Pick<FicheTransporteur, 'nom' | 'mail' | 'contacts'>): { selected: Destinataire[]; suggestions: Destinataire[] } {
  return f.contacts.some((c) => c.destinataire_cotation && MAIL.test(c.mail.trim()))
    ? destinatairesDemande(f, 'destinataire_cotation')
    : destinatairesDemande(f)
}

/** Who the clarification of an invoice goes to: its contacts ticked
 *  « Factures », else as a pickup request. Pure. */
export function destinatairesFacture(f: Pick<FicheTransporteur, 'nom' | 'mail' | 'contacts'>): { selected: Destinataire[]; suggestions: Destinataire[] } {
  return f.contacts.some((c) => c.destinataire_facture && MAIL.test(c.mail.trim()))
    ? destinatairesDemande(f, 'destinataire_facture')
    : destinatairesDemande(f)
}

/** Who a pickup request to this carrier goes to: its contacts ticked
 *  « destinataire des demandes », else its own mail; the others as
 *  suggestions. Pure. */
export function destinatairesDemande(
  f: Pick<FicheTransporteur, 'nom' | 'mail' | 'contacts'>,
  coche: 'destinataire_demande' | 'destinataire_cotation' | 'destinataire_facture' = 'destinataire_demande',
): { selected: Destinataire[]; suggestions: Destinataire[] } {
  const selected: Destinataire[] = []
  const suggestions: Destinataire[] = []
  const vus = new Set<string>()
  for (const c of f.contacts) {
    const email = c.mail.trim()
    if (!MAIL.test(email) || vus.has(email.toLowerCase())) continue
    vus.add(email.toLowerCase())
    const name = [c.prenom, c.nom].map((s) => s.trim()).filter(Boolean).join(' ')
    const d: Destinataire = { email, source: 'contact', contactId: c.id, ...(name ? { name } : {}) }
    if (c[coche]) selected.push(d); else suggestions.push(d)
  }
  const generique = f.mail.trim()
  if (MAIL.test(generique) && !vus.has(generique.toLowerCase())) {
    const d: Destinataire = { email: generique, name: f.nom, source: 'manual' }
    if (selected.length === 0) selected.push(d); else suggestions.push(d)
  }
  return { selected, suggestions }
}

export async function lireFiche(id: number, sql: Sql = mpsPg()): Promise<FicheTransporteur | null> {
  return (await listerFiches(sql)).find((f) => f.id === id) ?? null
}
