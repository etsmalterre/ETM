// RH › Entretiens: web types and helpers of the individual interview
// campaigns (API rules in apps/api/src/lib/rh-entretiens.ts). The API computes
// every status and what is frozen; nothing is derived here.

import { API_URL } from '@/lib/api'
import type { SocieteRh } from '@/lib/rh'

export const TYPES_ENTRETIEN = [
  { cle: 'obligatoire', label: 'Obligatoire' },
  { cle: 'complementaire', label: 'Complémentaire' },
] as const

export type TypeEntretien = (typeof TYPES_ENTRETIEN)[number]['cle']

export function libelleTypeEntretien(cle: string): string {
  return TYPES_ENTRETIEN.find((t) => t.cle === cle)?.label ?? cle
}

export const PARTIES = [
  { cle: 'generale', label: 'Partie générale' },
  { cle: 'personnelle', label: 'Partie personnelle' },
] as const

export type PartieEntretien = (typeof PARTIES)[number]['cle']

/** Mirrors of the API's limits. */
export const MAX_TITRE_ENTRETIEN = 120
export const MAX_PERIODE = 60
export const MAX_POINTS = 30
export const MAX_TITRE_POINT = 200
export const MAX_TEXTE_POINT = 5000
export const MAX_SCAN_BYTES = 15 * 1024 * 1024
export const MAX_ANNEXES = 10
export const MAX_ANNEXE_BYTES = 15 * 1024 * 1024
/** What prints with the part: a PDF's pages, an image as a page. */
export const TYPES_ANNEXE = ['application/pdf', 'image/png', 'image/jpeg']

export interface PointEntretien {
  titre: string
  texte: string
}

/** Where a part stands: a state, never an action that is due (no colour). */
export type StatutPartie = 'a_preparer' | 'a_signer' | 'signe'

export const LIBELLES_STATUT: Record<StatutPartie, string> = {
  a_preparer: 'À préparer',
  a_signer: 'À signer',
  signe: 'Signé',
}

export interface EntretienResume {
  id: number
  societe: SocieteRh
  titre: string
  type: TypeEntretien
  periode: string
  creeLe: string
  participants: number
  /** Participants with nothing left to sign. */
  signes: number
}

export interface PartieParticipant {
  statut: StatutPartie
  /** The signed scan: an attachment of a Suivi event of the employee. */
  signature: {
    idevenement: number
    dateEntretien: string
    piece: { id: number; nom: string; typeMime: string } | null
  } | null
}

/** A file joined to a part, appended to its printed PDF. Never the bytes. */
export interface AnnexeEntretien {
  id: number
  libelle: string
  nomFichier: string
  typeMime: string
  taille: number
  sha256: string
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
  archive: boolean
  /** The personal part. */
  points: PointEntretien[]
  /** The personal part's annexes, in print order. */
  annexes: AnnexeEntretien[]
  generale: PartieParticipant
  personnelle: PartieParticipant
}

/** One campaign as the employee's fiche shows it (RH › Employés, card « Entretiens »). */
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

export interface EntretienDetail {
  id: number
  societe: SocieteRh
  titre: string
  type: TypeEntretien
  periode: string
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

/** One part of one participant, to print. */
export function documentPartieUrl(identretien: number, idparticipant: number, partie: PartieEntretien): string {
  return `${API_URL}/rh/entretiens/${identretien}/participants/${idparticipant}/${partie}.pdf`
}

/** A signed scan, through the Entretiens tab's own route (the Suivi's answers
 *  404 to someone without the Suivi tab). */
export function signatureUrl(idemploye: number, idevenement: number, idpiece: number): string {
  return `${API_URL}/rh/employes/${idemploye}/entretiens/signatures/${idevenement}/${idpiece}`
}

/** Every participant's documents in one file. */
export function documentsEntretienUrl(identretien: number): string {
  return `${API_URL}/rh/entretiens/${identretien}/documents.pdf`
}

/** One annex, to view. */
export function annexeUrl(identretien: number, idannexe: number): string {
  return `${API_URL}/rh/entretiens/${identretien}/annexes/${idannexe}`
}

/** Where a part's annexes are added: the general part, or one participant's. */
export function annexesPartieUrl(identretien: number, idparticipant: number | null): string {
  return idparticipant === null
    ? `${API_URL}/rh/entretiens/${identretien}/annexes`
    : `${API_URL}/rh/entretiens/${identretien}/participants/${idparticipant}/annexes`
}
