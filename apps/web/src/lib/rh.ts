// RH menu — shared types and helpers for RH › Employés (the fiche, its list,
// its Suivi card). « Charge de travail » left the console on 2026-12-03, and
// its types and formats left this file with it.

import { API_URL } from '@/lib/api'
import { fmtNum } from '@/lib/format'

/** The company an employee belongs to (API lib/rh-store.ts `SocieteRh`). */
export type SocieteRh = 'etm' | 'trm'

export const SOCIETES_RH: ReadonlyArray<{ code: SocieteRh; id: number; nom: string }> = [
  { code: 'etm', id: 1, nom: 'ETS Malterre' },
  { code: 'trm', id: 2, nom: 'Tricotage Malterre' },
]

export function nomSociete(code: SocieteRh): string {
  return SOCIETES_RH.find((x) => x.code === code)?.nom ?? code
}

export interface Employe {
  id: number
  prenom: string
  nom: string
  societe: SocieteRh
  poste: string
  email: string
  /** YYYY-MM-DD */
  dateEmbauche: string | null
  dateNaissance: string | null
  /** YYYY-MM-DD: the day the employee left, or will leave. */
  dateDepart: string | null
  /** Left already (the departure date is today or earlier), computed by the
   *  API: apps/api/src/lib/rh-depart.ts. Never derive it here. */
  archive: boolean
  idutilisateur: number | null
  heuresContrat: number
  photoMaj: string | null
}

// ── Documents (apps/api/src/lib/rh-documents.ts) ──

export interface DocumentRh {
  id: number
  libelle: string
  nomFichier: string
  typeMime: string
  taille: number
  sha256: string
  /** ISO, server time */
  ajouteLe: string
  ajoutePar: string
}

/** Mirror of the API's limit for one file. */
export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024

export function documentUrl(idemploye: number, d: Pick<DocumentRh, 'id'>): string {
  return `${API_URL}/rh/employes/${idemploye}/documents/${d.id}`
}

/** What the API serves inline, hence what the viewer can show (`afficheEnLigne`). */
export function documentAffichable(typeMime: string): boolean {
  return typeMime === 'application/pdf' || /^image\/(png|jpeg|gif|webp)$/.test(typeMime)
}

// ── Suivi (append-only record, apps/api/src/lib/rh-suivi.ts) ──

export const TYPES_EVENEMENT = [
  { cle: 'entretien', label: 'Entretien' },
  { cle: 'information', label: 'Information / annonce' },
  { cle: 'avertissement', label: 'Avertissement / sanction' },
  { cle: 'formation', label: 'Formation' },
  { cle: 'medical', label: 'Visite médicale' },
  { cle: 'courrier', label: 'Courrier / email' },
  { cle: 'note', label: 'Note' },
  { cle: 'rectificatif', label: 'Rectificatif' },
] as const

export type TypeEvenement = (typeof TYPES_EVENEMENT)[number]['cle']

export function libelleType(cle: string): string {
  return TYPES_EVENEMENT.find((t) => t.cle === cle)?.label ?? cle
}

export interface PieceJointe {
  id: number
  nom: string
  typeMime: string
  taille: number
  sha256: string
}

export interface Evenement {
  id: number
  idemploye: number
  /** YYYY-MM-DD — when it happened */
  dateEvenement: string
  type: string
  titre: string
  presents: string
  contenu: string
  rectifie: number | null
  rectifiePar: number[]
  /** ISO, server time — when it was recorded */
  creeLe: string
  creePar: string
  hash: string
  pieces: PieceJointe[]
}

export function pieceUrl(idemploye: number, e: Pick<Evenement, 'id'>, p: Pick<PieceJointe, 'id'>): string {
  return `${API_URL}/rh/employes/${idemploye}/evenements/${e.id}/pieces/${p.id}`
}

export function nomComplet(e: Pick<Employe, 'prenom' | 'nom'>): string {
  return [e.prenom, e.nom].filter(Boolean).join(' ')
}

export function initiales(e: Pick<Employe, 'prenom' | 'nom'>): string {
  return `${e.prenom.charAt(0)}${e.nom.charAt(0)}`.toUpperCase()
}

export function photoUrl(e: Pick<Employe, 'id' | 'photoMaj'>): string | undefined {
  return e.photoMaj ? `${API_URL}/rh/employes/${e.id}/photo?v=${encodeURIComponent(e.photoMaj)}` : undefined
}

// ── Dates ────────────────────────────────────────────────

function parseIso(d: string): { y: number; m: number; j: number } {
  return { y: Number(d.slice(0, 4)), m: Number(d.slice(5, 7)), j: Number(d.slice(8, 10)) }
}

/** 2025-11-25 → 25/11/2025 */
export function formatDateFr(d: string | null | undefined): string {
  if (!d) return ''
  const { y, m, j } = parseIso(d)
  return `${String(j).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`
}

/** Whole years and months between a date and `today`, e.g. { ans: 3, mois: 4 }. */
export function ecart(d: string, today = new Date()): { ans: number; mois: number } {
  const { y, m, j } = parseIso(d)
  let mois = (today.getFullYear() - y) * 12 + (today.getMonth() + 1 - m)
  if (today.getDate() < j) mois -= 1
  mois = Math.max(0, mois)
  return { ans: Math.floor(mois / 12), mois: mois % 12 }
}

/** « 3 ans et 4 mois », « 7 mois », « moins d’un mois ». */
export function formatAnciennete(d: string | null, today = new Date()): string {
  if (!d) return ''
  const { ans, mois } = ecart(d, today)
  const a = ans > 0 ? `${ans} an${ans > 1 ? 's' : ''}` : ''
  const m = mois > 0 ? `${mois} mois` : ''
  if (a && m) return `${a} et ${m}`
  return a || m || 'moins d’un mois'
}

export function age(d: string | null, today = new Date()): number | null {
  return d ? ecart(d, today).ans : null
}

/** Days until the next birthday (0 = today). A 29 February falls on 1 March. */
export function joursAvantAnniversaire(d: string | null, today = new Date()): number | null {
  if (!d) return null
  const { m, j } = parseIso(d)
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  let next = new Date(t0.getFullYear(), m - 1, j)
  if (next < t0) next = new Date(t0.getFullYear() + 1, m - 1, j)
  return Math.round((next.getTime() - t0.getTime()) / 86_400_000)
}

/** A YYYY-MM-DD date as a local Date, for `ecart()` and friends. */
export function dateLocale(d: string): Date {
  const { y, m, j } = parseIso(d)
  return new Date(y, m - 1, j)
}

export function todayIso(today = new Date()): string {
  const y = today.getFullYear()
  const m = String(today.getMonth() + 1).padStart(2, '0')
  const j = String(today.getDate()).padStart(2, '0')
  return `${y}-${m}-${j}`
}

// ── Contract ─────────────────────────────────────────────

/** « 2,3 h » — hours always with one decimal, French comma. */
export function fmtHeures(h: number): string {
  return `${fmtNum(h, h % 1 === 0 ? 0 : h * 10 % 1 === 0 ? 1 : 2)} h`
}
