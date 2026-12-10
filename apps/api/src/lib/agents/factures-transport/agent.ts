// Agent « Factures transport » (Expe, Vincent 2026-12-10): Tricobot reads a
// carrier's invoice when Laetitia adds it in Expe › Transporteurs › Factures,
// whatever the carrier and whatever its layout (OCR, then the model fills a
// strict JSON schema: lecture.ts). It replaces the deterministic Mazet reader
// of 2026-12-08: one reader per format does not scale.
//
// Never on its own for now (declenchement « ecran »): the Triage will hand it
// the carriers' invoices of contact@ later (its category « Facture
// transport », triage v3), through the same `lireFactureTransport`.
//
// What it writes: the invoice's head, lines and foot as read, and its
// remarks, in Expe's tables (lib/expe-factures.ts `deposerFacture` stores
// them). The checks (grid of the day, our weight, foot recomputed) are code,
// computed on every read of the invoice, never the model's.
//
// Its score, per run (one invoice): when a person marks the invoice
// « Vérifiée », what they changed in Tricobot's reading since (« Corriger »)
// is computed (lecture.ts `corrections`): nothing = réussite, else échec
// with the changes. Matching lines to transports is not the reading's work
// and never counts.

import { chatJson, ocrPdf } from '../../mistral.js'
import { enregistrerRetour } from '../retours.js'
import {
  ajouterRun, enregistrerFichier, lireEtat, lireRun, modifierRun, nouvelIdRun, versionActive,
  type AgentRun, type Auteur, type RunStatut, type VersionInitiale,
} from '../store.js'
import {
  FACTURE_TRANSPORT_PROMPT_V1, FACTURE_TRANSPORT_SCHEMA, corrections, normaliserFacture, type FactureActuelle, type FactureLue,
} from './lecture.js'

export const FACTURES_TRANSPORT_SLUG = 'factures-transport'

export const FACTURES_TRANSPORT_VERSION_INITIALE: VersionInitiale = {
  model: 'mistral-medium-latest',
  prompt: FACTURE_TRANSPORT_PROMPT_V1,
  note: 'Version initiale : lit la facture de n’importe quel transporteur déposée dans Expe › Transporteurs › Factures (en-tête, envois, gasoil, totaux) et dit ce qu’il a remarqué.',
}

export interface ResultatFactureTransport {
  /** The carrier the invoice was added to, by name. */
  transporteur: string
  /** The invoice stored from this reading (Expe's transporteur_facture.id). */
  idfacture: number | null
  ocr: string | null
  lue: FactureLue | null
}

export const resultatFactureTransport = (run: AgentRun) => run.resultat as unknown as ResultatFactureTransport

/** What became of a PDF: the invoice read, or why not (the journal says it). */
export type Lecture =
  | { lue: FactureLue; run: AgentRun }
  | { lue: null; run: AgentRun | null; motif: string }

/** Read one carrier's invoice (« Ajouter une facture »). Never throws for the
 *  model: a reading that fails leaves the invoice to be typed. */
export async function lireFactureTransport(p: {
  pdf: { nom: string; contenu: Buffer }
  transporteur: string
  par: Auteur
}): Promise<Lecture> {
  const state = await lireEtat(FACTURES_TRANSPORT_SLUG, FACTURES_TRANSPORT_VERSION_INITIALE)
  if (state.mode === 'off') {
    return { lue: null, run: null, motif: 'Tricobot ne lit pas les factures : l’agent « Factures transport » est à l’arrêt. À saisir' }
  }
  const version = versionActive(state)
  const t0 = Date.now()
  const id = nouvelIdRun()
  const res: ResultatFactureTransport = { transporteur: p.transporteur, idfacture: null, ocr: null, lue: null }
  let coutUsd = 0
  let statut: RunStatut = 'ecrit'
  let resume: string
  let erreur: string | undefined
  try {
    const o = await ocrPdf(p.pdf.contenu)
    coutUsd += o.usd
    res.ocr = o.text
    const r = await chatJson({
      model: version.model,
      system: version.prompt,
      user: `Facture ajoutée au transporteur « ${p.transporteur} ».\n\nTexte OCR de la facture :\n\n${o.text}`,
      schemaName: 'facture_transport',
      schema: FACTURE_TRANSPORT_SCHEMA,
    })
    coutUsd += r.usd
    const lue = normaliserFacture(r.data)
    res.lue = lue
    const titre = `${p.transporteur} · ${lue.avoir ? 'Avoir' : 'Facture'} ${lue.numero || 'sans numéro'}`
    if (!lue.numero || lue.lignes.length === 0 || lue.avoir) statut = 'a_verifier'
    resume = `${titre} · ${lue.lignes.length} ligne${lue.lignes.length > 1 ? 's' : ''}${lue.remarques.length ? `, ${lue.remarques.length} remarque${lue.remarques.length > 1 ? 's' : ''}` : ''}`
  } catch (err) {
    statut = 'erreur'
    erreur = err instanceof Error ? err.message : String(err)
    resume = `Lecture impossible : ${p.pdf.nom}`
  }
  const run: AgentRun = {
    id,
    slug: FACTURES_TRANSPORT_SLUG,
    createdAt: new Date().toISOString(),
    source: 'manuel',
    mode: state.mode,
    lancePar: p.par,
    fichiers: [{ nom: p.pdf.nom, fichier: await enregistrerFichier(id, 0, p.pdf.contenu), taille: p.pdf.contenu.length }],
    version: version.version,
    model: version.model,
    statut,
    erreur,
    resultat: res as unknown as Record<string, unknown>,
    resume,
    coutUsd,
    dureeMs: Date.now() - t0,
  }
  await ajouterRun(run)
  if (!res.lue) return { lue: null, run, motif: 'Tricobot n’a pas pu lire la facture. À saisir' }
  return { lue: res.lue, run }
}

/** The invoice a run's reading was stored as (once Expe saved it). */
export async function rattacherFacture(runId: string, idfacture: number): Promise<void> {
  await modifierRun(FACTURES_TRANSPORT_SLUG, runId, (r) => {
    r.resultat = { ...r.resultat, idfacture }
  })
}

/** « Vérifiée »: the run's score from what the person changed in the reading.
 *  A second verification (after « Vérification annulée ») replaces the first. */
export async function noterVerification(runId: string, actuelle: FactureActuelle, par: Auteur): Promise<void> {
  const run = await lireRun(FACTURES_TRANSPORT_SLUG, runId)
  const lue = run ? resultatFactureTransport(run).lue : null
  if (!lue) return
  const c = corrections(lue, actuelle)
  await enregistrerRetour({ slug: FACTURES_TRANSPORT_SLUG, runId, cle: null, juste: c.length === 0, commentaire: '', corrections: c, par })
}

/** The catalog's `sonder`: this agent only reads from Expe › Transporteurs. */
export async function sonder(): Promise<AgentRun[]> {
  throw new Error('Tricobot lit les factures quand on les ajoute dans Expe › Transporteurs › Factures.')
}
