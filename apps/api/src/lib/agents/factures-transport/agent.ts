// Agent « Transport » (Expe, Vincent 2026-12-10; named « Factures transport »
// until 2026-12-11, its slug kept): Tricobot reads a carrier's invoice,
// whatever the carrier and whatever its layout (OCR, then the model fills a
// strict JSON schema: lecture.ts). It replaces the deterministic Mazet reader
// of 2026-12-08: one reader per format does not scale.
//
// Two ways in, never on its own (declenchement « ecran », no poll):
//   - « Ajouter une facture » in Expe › Transporteurs › Factures (Laetitia);
//   - the Triage, for a mail of contact@ it sorted « Facture transport » from
//     a carrier of the annuaire (recevoir.ts, Vincent 2026-12-11). The Triage
//     stays the only reader of contact@; Laetitia's mailbox is never read.
// Both go through the same `deposerFacture` of lib/expe-factures.ts, hence
// the same `lireFactureTransport`.
//
// What it writes: the invoice's head, lines and foot as read, and its
// remarks, in Expe's tables (lib/expe-factures.ts `deposerFacture` stores
// them). The checks (price expected, our weight, foot recomputed) are code,
// computed on every read of the invoice, never the model's.
//
// From v2 (Vincent 2026-12-10, tarif.ts) it also reads, for each line, the
// unit price in the carrier's tariff valid on the line's day (Expe › Tarif,
// documents) and cites its box; the code multiplies and compares. Only a
// version carrying the tariff prompt (`promptsProfils.tarif`) does: v1 reads
// the invoice alone. A tariff reading that fails never loses the invoice.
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
  type AgentRun, type Auteur, type RunSource, type RunStatut, type VersionInitiale,
} from '../store.js'
import { listerTarifs, tarifsDuJour, texteDuTarif } from '../../expe-tarifs.js'
import { TARIF_PROMPT_V1, TARIF_SCHEMA, groupesParTarif, messageTarif, normaliserTarifs, type TarifLu } from './tarif.js'
import {
  FACTURE_TRANSPORT_PROMPT_V1, FACTURE_TRANSPORT_SCHEMA, corrections, normaliserFacture, type FactureActuelle, type FactureLue,
} from './lecture.js'

export const FACTURES_TRANSPORT_SLUG = 'factures-transport'
/** Its name on every screen (the console's folder card, the Triage's
 *  hand-offs). Never the slug: runs and retours are filed under the slug. */
export const FACTURES_TRANSPORT_NOM = 'Transport'
/** Its one skill (claude_doc/agents_autonomie.md): matching and checking an
 *  invoice he read, supervised then autonomous, one point per invoice. */
export const COMPETENCE_VERIFICATION = 'verification'

export const FACTURES_TRANSPORT_VERSION_INITIALE: VersionInitiale = {
  model: 'mistral-medium-latest',
  prompt: FACTURE_TRANSPORT_PROMPT_V1,
  note: 'Version initiale : lit la facture de n’importe quel transporteur déposée dans Expe › Transporteurs › Factures (en-tête, envois, gasoil, totaux) et dit ce qu’il a remarqué.',
}

/** v2: the invoice prompt unchanged, and the tariff's (tarif.ts). Offered in
 *  the console's Prompt tab until published (a person's decision). */
export const FACTURES_TRANSPORT_PROMPT_LIVRE: VersionInitiale = {
  model: 'mistral-medium-latest',
  prompt: FACTURE_TRANSPORT_PROMPT_V1,
  note: 'Lit aussi le tarif du transporteur valable au jour de chaque ligne (Expe › Tarif) : le prix unitaire et sa case, le code fait le calcul.',
  promptsProfils: { tarif: TARIF_PROMPT_V1 },
}

/** The prompts a version reads with (catalog.ts `promptsSpecialises`). */
export const PROMPTS_FACTURES_TRANSPORT: ReadonlyArray<{ cle: string; nom: string; defaut: string | null }> = [
  { cle: 'facture', nom: 'Facture', defaut: null },
  { cle: 'tarif', nom: 'Tarif', defaut: TARIF_PROMPT_V1 },
]

export interface ResultatFactureTransport {
  /** The carrier the invoice was added to, by name. */
  transporteur: string
  /** The invoice stored from this reading (Expe's transporteur_facture.id). */
  idfacture: number | null
  ocr: string | null
  lue: FactureLue | null
  /** v2: the tariffs given to the model (id, wording), and why none was read. */
  tarifs?: { id: number; libelle: string }[]
  tarif_motif?: string
}

export const resultatFactureTransport = (run: AgentRun) => run.resultat as unknown as ResultatFactureTransport

/** What became of a PDF: the invoice read, or why not (the journal says it). */
export type Lecture =
  | { lue: FactureLue; run: AgentRun }
  | { lue: null; run: AgentRun | null; motif: string }

/** Where a reading came from: a person's « Ajouter une facture » (manuel), or
 *  a mail the Triage handed over (triage, with the mail, recevoir.ts). */
export interface OrigineLecture {
  source: RunSource
  message: AgentRun['message']
}

/** Read one carrier's invoice (« Ajouter une facture », or a PDF of a mail the
 *  Triage handed over). Never throws for the model: a reading that fails
 *  leaves the invoice to be typed. */
export async function lireFactureTransport(p: {
  pdf: { nom: string; contenu: Buffer }
  idtransporteur: number
  transporteur: string
  par: Auteur
  origine?: OrigineLecture
}): Promise<Lecture> {
  const state = await lireEtat(FACTURES_TRANSPORT_SLUG, FACTURES_TRANSPORT_VERSION_INITIALE)
  if (state.mode === 'off') {
    return { lue: null, run: null, motif: `Tricobot ne lit pas les factures : l’agent « ${FACTURES_TRANSPORT_NOM} » est à l’arrêt. À saisir` }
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
    const promptTarif = version.promptsProfils?.tarif
    if (promptTarif && lue.lignes.length > 0) {
      try {
        const t = await lireTarifs({ idtransporteur: p.idtransporteur, transporteur: p.transporteur, model: version.model, prompt: promptTarif, lue })
        coutUsd += t.usd
        res.tarifs = t.tarifs
        if (t.motif) res.tarif_motif = t.motif
      } catch (err) {
        res.tarif_motif = `Lecture du tarif impossible : ${err instanceof Error ? err.message : String(err)}`
      }
    }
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
    source: p.origine?.source ?? 'manuel',
    mode: state.mode,
    lancePar: p.par,
    message: p.origine?.message ?? null,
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

const jj = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`

/** Each line's price read in the tariff valid on its day (one call per set
 *  of documents), written on the lines (`tarif`). */
async function lireTarifs(p: {
  idtransporteur: number; transporteur: string; model: string; prompt: string; lue: FactureLue
}): Promise<{ usd: number; tarifs: { id: number; libelle: string }[]; motif: string | null }> {
  const tous = (await listerTarifs(p.idtransporteur)).map((t) => ({ ...t, libelle: t.libelle || t.fichier_nom }))
  const groupes = groupesParTarif(p.lue.lignes, (jour) => tarifsDuJour(tous, jour))
  if (groupes.length === 0) return { usd: 0, tarifs: [], motif: tous.length ? 'Aucun tarif ne couvre les jours de ses lignes.' : 'Aucun tarif déposé pour ce transporteur.' }
  let usd = 0
  const lus = new Map<number, { id: number; libelle: string }>()
  for (const g of groupes) {
    const textes: { libelle: string; periode: string; texte: string }[] = []
    for (const t of g.tarifs) {
      const x = await texteDuTarif(t.id)
      usd += x?.usd ?? 0
      if (!x?.texte) continue
      textes.push({ libelle: t.libelle, periode: t.valable_au ? `valable du ${jj(t.valable_du)} au ${jj(t.valable_au)}` : `valable depuis le ${jj(t.valable_du)}`, texte: x.texte })
      lus.set(t.id, { id: t.id, libelle: t.libelle })
    }
    if (textes.length === 0) continue
    const r = await chatJson({
      model: p.model,
      system: p.prompt,
      user: messageTarif(p.transporteur, textes, g.indices.map((i) => ({ index: i, ...p.lue.lignes[i] }))),
      schemaName: 'tarif_transport',
      schema: TARIF_SCHEMA,
    })
    usd += r.usd
    for (const [i, t] of normaliserTarifs(r.data, g.indices, g.tarifs)) p.lue.lignes[i].tarif = t satisfies TarifLu
  }
  return { usd, tarifs: [...lus.values()], motif: lus.size ? null : 'Le texte du tarif n’a pas pu être lu.' }
}

/** The invoice a run's reading was stored as (once Expe saved it). */
export async function rattacherFacture(runId: string, idfacture: number): Promise<void> {
  await modifierRun(FACTURES_TRANSPORT_SLUG, runId, (r) => {
    r.resultat = { ...r.resultat, idfacture }
  })
}

/** « Vérifiée »: the run's score from what the person changed in the reading.
 *  A second verification (after « Vérification annulée ») replaces the first. */
export async function noterVerification(
  runId: string, actuelle: FactureActuelle, par: Auteur,
  /** What the person changed of his matching and verdicts (since 2026-12-10), with their why. */
  verification: { corrections: string[]; commentaire: string } = { corrections: [], commentaire: '' },
): Promise<number> {
  const run = await lireRun(FACTURES_TRANSPORT_SLUG, runId)
  const lue = run ? resultatFactureTransport(run).lue : null
  if (!lue) return 0
  const lecture = corrections(lue, actuelle)
  const c = [...lecture, ...verification.corrections]
  await enregistrerRetour({ slug: FACTURES_TRANSPORT_SLUG, runId, cle: null, juste: c.length === 0, commentaire: verification.commentaire, corrections: c, par })
  return lecture.length
}

/** The catalog's `sonder`: this agent never reads a mailbox itself (the
 *  Triage hands it the carriers' mails of contact@). */
export async function sonder(): Promise<AgentRun[]> {
  throw new Error('Tricobot lit les factures quand on les ajoute dans Expe › Transporteurs › Factures, ou quand le Triage les lui transmet depuis contact@.')
}
