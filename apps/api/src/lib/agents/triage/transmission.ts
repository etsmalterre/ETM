// Agent « Triage » — handing a mail to the agent behind its category.
//
// A direct in-process call (MFProd's shape, no queue) to the agent's own
// `traiterMessage`, under THAT agent's lock (verrous.ts) and with ITS mode
// and prompt version: the Triage only decides who gets the mail, never how it
// is read. Handed over whenever the agent is on: while the Triage is in
// service the agent no longer polls the mailbox itself (relais.ts). An agent
// that already has a run for the message — read by its own fallback poll
// while the Triage was failing — is never called again (« déjà traité »).
//
// Which agents a mailbox's Triage hands to is the mailbox's (constantes.ts
// `cibles`): contact@ feeds the dyers' agents and Transport, isabelle@ feeds
// « Achats › Divers » (2026-12-14). The mail is read in the mailbox of the
// Triage that hands it over.
//
// No import of catalog.ts / scheduler.ts here (catalog imports the Triage).

import { lireMessage, type MessageInfo } from '../../gmail-reader.js'
import {
  BL_ENNOBLISSEUR_BOITE,
  BL_ENNOBLISSEUR_SLUG,
  BL_ENNOBLISSEUR_VERSION_INITIALE,
  traiterMessage as recevoirBl,
} from '../bl-ennoblisseur.js'
import { profilDe, profilDuSousTraitant } from '../bl-profils.js'
import {
  FACTURES_SST_SLUG,
  FACTURES_SST_VERSION_INITIALE,
  traiterMessage as recevoirFacture,
} from '../factures-sst/agent.js'
import { fournisseurDe, fournisseurDuSousTraitant } from '../factures-sst/extraction.js'
import {
  FACTURES_TRANSPORT_NOM,
  FACTURES_TRANSPORT_SLUG,
  FACTURES_TRANSPORT_VERSION_INITIALE,
} from '../factures-transport/agent.js'
import { recevoirFactureTransport, refusTransporteur } from '../factures-transport/recevoir.js'
import { ACHATS_VERSION_INITIALE, achatsALArret, recevoirAchat } from '../achats/agent.js'
import { ACHATS_NOM, ACHATS_SLUG, COMPETENCE_SUIVI_NOM } from '../achats/constantes.js'
import { lireEtat, lireRuns, versionActive, type AgentMode, type AgentRun, type AgentState, type AgentVersion, type Auteur, type RunSource, type VersionInitiale } from '../store.js'
import { apresVerrou } from '../verrous.js'
import { TRIAGE_BOITE, TRIAGE_CONTACT, type BoiteTriage } from './constantes.js'
import type { Categorie } from './categories.js'
import type { Organisation } from './annuaire.js'

export interface Transmission {
  categorie: string
  /** Slug of the agent behind the category. */
  agent: string
  nom: string
  le: string
  /** transmis = the agent processed it now; deja_traite = it had already;
   *  non_transmis = it is off; erreur = retried. */
  statut: 'transmis' | 'deja_traite' | 'non_transmis' | 'erreur'
  raison: string | null
  runs: Array<{ id: string; statut: string; resume: string }>
  tentatives: number
}

export interface Destinataire {
  slug: string
  nom: string
  versionInitiale: VersionInitiale
  /** `triage`: the mailbox the mail is in; `triageRun`: the Triage run that sorted it
   *  (null: not stored yet, a replay). An agent of contact@ ignores both. */
  recevoir(m: MessageInfo, ctx: {
    mode: AgentMode; version: AgentVersion; source: RunSource; lancePar: Auteur | null; expediteur: Organisation | null
    triage: BoiteTriage; triageRun: string | null
  }): Promise<AgentRun[]>
  /** An agent whose switch is a skill's, not the agent's own mode (Achats › Divers):
   *  whether it takes no mail right now. Absent: the agent's mode « off » alone decides. */
  arret?(state: AgentState): boolean
  /** Why this agent takes no mail from that sender (Transport: not a carrier
   *  of the annuaire), checked before anything is read; null = it takes it. */
  refus?(expediteur: Organisation | null): string | null
  /** The dyer its runs recognised in the PDF (refines the sub-category). */
  sousCategorie(runs: readonly AgentRun[]): string | null
}

const premier = (xs: Array<string | null | undefined>): string | null => xs.find((x): x is string => !!x) ?? null

export const DESTINATAIRES: Record<string, Destinataire> = {
  [BL_ENNOBLISSEUR_SLUG]: {
    slug: BL_ENNOBLISSEUR_SLUG,
    nom: 'Flux Ennoblisseur',
    versionInitiale: BL_ENNOBLISSEUR_VERSION_INITIALE,
    recevoir: recevoirBl,
    sousCategorie: (runs) => premier(runs.map((r) => profilDe((r.resultat as { profil?: string | null }).profil)?.nom)),
  },
  [FACTURES_SST_SLUG]: {
    slug: FACTURES_SST_SLUG,
    // One of the agents of Flux Ennoblisseur since 2026-11-11: named under its group out of it.
    nom: 'Flux Ennoblisseur › Factures',
    versionInitiale: FACTURES_SST_VERSION_INITIALE,
    recevoir: recevoirFacture,
    sousCategorie: (runs) => premier(runs.map((r) => fournisseurDe((r.resultat as { fournisseur?: string | null }).fournisseur)?.nom)),
  },
  // Expe's agent (Vincent 2026-12-11): a carrier's invoice on contact@ is
  // dropped in Expe › Transporteurs › Factures as « Ajouter une facture » does.
  [FACTURES_TRANSPORT_SLUG]: {
    slug: FACTURES_TRANSPORT_SLUG,
    nom: FACTURES_TRANSPORT_NOM,
    versionInitiale: FACTURES_TRANSPORT_VERSION_INITIALE,
    recevoir: recevoirFactureTransport,
    refus: refusTransporteur,
    sousCategorie: (runs) => premier(runs.map((r) => (r.resultat as { transporteur?: string | null }).transporteur)),
  },
  // « Achats › Divers » (Vincent 2026-12-14): the purchase mails of a followed mailbox
  // (isabelle@), read as soon as its Triage sorted them. No sub-category: what he read in
  // a confidential mailbox stays in his own runs (acces.ts).
  [ACHATS_SLUG]: {
    slug: ACHATS_SLUG,
    nom: `${ACHATS_NOM} › ${COMPETENCE_SUIVI_NOM}`,
    versionInitiale: ACHATS_VERSION_INITIALE,
    recevoir: recevoirAchat,
    arret: achatsALArret,
    sousCategorie: () => null,
  },
}

// The BL and invoice agents read the same mailbox as the Triage (Transport
// reads its attachments from TRIAGE_BOITE itself, recevoir.ts).
if (BL_ENNOBLISSEUR_BOITE !== TRIAGE_BOITE) console.warn(`[agents] triage: ${TRIAGE_BOITE} ≠ ${BL_ENNOBLISSEUR_BOITE} — the hand-off reads attachments from the Triage's mailbox`)

const resumes = (runs: readonly AgentRun[]) => runs.map((r) => ({ id: r.id, statut: r.statut, resume: r.resume }))

export interface OptionsTransmission {
  /** The mailbox whose Triage hands the mail over (contact@'s by default). */
  triage?: BoiteTriage
  par?: Auteur | null
  /** Fetched from the Triage's mailbox when absent (a correction, a retry). */
  message?: MessageInfo
  destinataires?: Record<string, Destinataire>
  tentatives?: number
  /** The sender's company (annuaire.ts), for `Destinataire.refus` and the agent. */
  expediteur?: Organisation | null
  /** The Triage run that sorted the mail. */
  triageRun?: string | null
}

/** Hand one mail to the agent behind `c`. Never throws: an error is a
 *  transmission « erreur », retried by the next polls (relancer, agent.ts).
 *  The caller checked that this mailbox hands to that agent (`transmetA`). */
export async function transmettre(c: Categorie, messageId: string, o: OptionsTransmission = {}): Promise<Transmission> {
  const triage = o.triage ?? TRIAGE_CONTACT
  const par = o.par ?? null
  const expediteur = o.expediteur ?? null
  const d = c.cible ? (o.destinataires ?? DESTINATAIRES)[c.cible] : undefined
  const t: Transmission = {
    categorie: c.cle, agent: c.cible ?? '', nom: d?.nom ?? c.cible ?? '', le: new Date().toISOString(),
    statut: 'non_transmis', raison: null, runs: [], tentatives: o.tentatives ?? 1,
  }
  if (!d) { t.raison = 'aucun agent derrière cette catégorie'; return t }
  const refus = d.refus?.(expediteur) ?? null
  if (refus) { t.raison = refus; return t }
  try {
    const state = await lireEtat(d.slug, d.versionInitiale)
    if (state.mode === 'off' || d.arret?.(state)) { t.raison = `${d.nom} est à l’arrêt`; return t }
    // Under the agent's lock: never next to one of its own runs on the same mail.
    return await apresVerrou(d.slug, async () => {
      const deja = (await lireRuns(d.slug)).filter((r) => r.message?.id === messageId)
      if (deja.length) {
        t.statut = 'deja_traite'
        t.runs = resumes(deja)
        t.raison = `${d.nom} avait déjà traité ce mail`
        return t
      }
      const m = o.message ?? (await lireMessage(triage.boite, messageId))
      const runs = await d.recevoir(m, { mode: state.mode, version: versionActive(state), source: 'triage', lancePar: par, expediteur, triage, triageRun: o.triageRun ?? null })
      t.statut = 'transmis'
      t.runs = resumes(runs)
      return t
    })
  } catch (err) {
    t.statut = 'erreur'
    t.raison = err instanceof Error ? err.message : String(err)
    console.error(`[agents] ${triage.slug}: hand-off of ${messageId} to ${d.slug} failed:`, t.raison)
    return t
  }
}

/** The sub-category of a category on one mail: never the model's choice.
 *  For a category handed to an agent, the dyer it recognised in the PDF, else
 *  the dyer's contact that sent it; otherwise the sender's company. */
export async function sousCategorie(
  c: Categorie,
  org: Organisation | null,
  transmissions: readonly Transmission[],
  destinataires: Record<string, Destinataire> = DESTINATAIRES,
): Promise<string | null> {
  const d = c.cible ? destinataires[c.cible] : undefined
  if (d) {
    const ids = new Set(transmissions.filter((t) => t.agent === d.slug).flatMap((t) => t.runs.map((r) => r.id)))
    if (ids.size) {
      const lu = d.sousCategorie((await lireRuns(d.slug)).filter((r) => ids.has(r.id)))
      if (lu) return lu
    }
    if (org?.type === 'transporteur') return org.nom
    if (org?.type === 'sous_traitant') return profilDuSousTraitant(org.id)?.nom ?? fournisseurDuSousTraitant(org.id)?.nom ?? org.nom
    return null
  }
  return org && org.type !== 'interne' ? org.nom : null
}
