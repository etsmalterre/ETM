// Agent « Lecture factures » (Vincent 2026-12-22): Tricobot reads the invoice
// dropped in console › Comptabilité › Factures reçues, whoever sent it (OCR,
// then the model fills a strict JSON schema: lecture.ts), and fills the form.
// ONE agent for ETS Malterre and Tricotage Malterre, in both « Agents IA »
// menus: same prompt, same versions, same retours; each run says its company.
//
// Never on its own (declenchement « ecran »): lib/factures-recues.ts starts it
// when a file is dropped, or on « Lire avec Tricobot », and stores what it read
// « à vérifier ». Its score, per run: when a person validates the invoice, what
// they changed (lecture.ts `corrections`): nothing = réussite, else échec with
// the changes, and their why when they give one.

import { chatJson, ocrDocument } from '../../mistral.js'
import { typeDocument } from '../../factures-recues-regles.js'
import { enregistrerRetour } from '../retours.js'
import {
  ajouterRun, enregistrerFichier, lireEtat, lireRun, modifierRun, versionActive,
  type AgentMode, type AgentRun, type AgentVersion, type Auteur, type RunSource, type RunStatut, type VersionInitiale,
} from '../store.js'
import {
  LECTURE_FACTURES_PROMPT_V1, LECTURE_FACTURES_SCHEMA, corrections, normaliser, societeAdressee, type FactureLue, type Lue,
} from './lecture.js'

export const LECTURE_FACTURES_SLUG = 'lecture-factures'
export const LECTURE_FACTURES_NOM = 'Lecture facture'
export const NOM_SOCIETE = { 1: 'ETS Malterre', 2: 'Tricotage Malterre' } as const

export const LECTURE_FACTURES_VERSION_INITIALE: VersionInitiale = {
  model: 'mistral-medium-latest',
  prompt: LECTURE_FACTURES_PROMPT_V1,
  note: 'Version initiale : lit la facture ou le reçu de n’importe quel fournisseur et remplit la fiche (fournisseur, dates, lignes, TVA, totaux, règlement).',
}

export interface ResultatLectureFacture {
  /** 1 ETS Malterre, 2 Tricotage Malterre; null on a manual test. */
  societe: 1 | 2 | null
  idfacture: number | null
  pages: { nom: string; ocr: string | null; erreur: string | null }[]
  lue: Lue | null
  client: string
  remarques: string[]
}
export const resultatLectureFacture = (run: AgentRun) => run.resultat as unknown as ResultatLectureFacture

export const agentEnService = async () => (await lireEtat(LECTURE_FACTURES_SLUG, LECTURE_FACTURES_VERSION_INITIALE)).mode !== 'off'

const EXTENSIONS: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

export interface Demande {
  id: string
  documents: { nom: string; contenu: Buffer }[]
  societe: 1 | 2 | null
  idfacture: number | null
  par: Auteur | null
  source: RunSource
  /** Defaults: the agent's mode and its version in service. */
  mode?: AgentMode
  version?: AgentVersion
  retraiteDe?: string
}

/** Read one invoice (its documents, in order, are one). Never throws for the
 *  services: `lue` null, the run says why. */
export async function lireFacture(p: Demande): Promise<{ run: AgentRun; facture: FactureLue | null }> {
  const state = await lireEtat(LECTURE_FACTURES_SLUG, LECTURE_FACTURES_VERSION_INITIALE)
  const version = p.version ?? versionActive(state)
  const t0 = Date.now()
  const res: ResultatLectureFacture = { societe: p.societe, idfacture: p.idfacture, pages: [], lue: null, client: '', remarques: [] }
  let facture: FactureLue | null = null
  let coutUsd = 0
  let statut: RunStatut = p.idfacture === null ? 'simule' : 'ecrit'
  let resume: string
  let erreur: string | undefined
  try {
    for (const d of p.documents) {
      const type = typeDocument(d.contenu)
      if (!type) throw new Error(`${d.nom} : ni un PDF ni une photo`)
      const o = await ocrDocument(d.contenu, type)
      coutUsd += o.usd
      res.pages.push({ nom: d.nom, ocr: o.text, erreur: null })
    }
    const ocr = res.pages.map((x) => x.ocr).join('\n\n---\n\n')
    if (!ocr.trim()) throw new Error('Aucun texte lisible sur le document')
    const r = await chatJson({
      model: version.model, system: version.prompt, user: `Texte OCR du document :\n\n${ocr}`,
      schemaName: 'facture_recue', schema: LECTURE_FACTURES_SCHEMA,
    })
    coutUsd += r.usd
    facture = normaliser(r.data)
    const adressee = societeAdressee(facture.client)
    if (p.societe && adressee && adressee !== p.societe) {
      facture.remarques.unshift(adressee === 'autre'
        ? `Elle est adressée à « ${facture.client} » : vérifie qu’elle est bien pour ${NOM_SOCIETE[p.societe]}.`
        : `Elle est adressée à « ${facture.client} » : dépose-la plutôt dans ${NOM_SOCIETE[adressee]}.`)
    }
    const { lue } = facture
    res.lue = lue
    res.client = facture.client
    res.remarques = facture.remarques
    if (statut === 'ecrit' && !lue.fournisseur_nom && lue.total_ttc === null) statut = 'a_verifier'
    resume = [lue.fournisseur_nom || 'Fournisseur illisible', lue.numero && `n° ${lue.numero}`, `${lue.lignes.length} ligne${lue.lignes.length > 1 ? 's' : ''}`].filter(Boolean).join(' · ')
  } catch (err) {
    statut = 'erreur'
    erreur = err instanceof Error ? err.message : String(err)
    resume = `Lecture impossible : ${p.documents[0]?.nom ?? 'aucun document'}`
  }
  const run: AgentRun = {
    id: p.id, slug: LECTURE_FACTURES_SLUG, createdAt: new Date().toISOString(), source: p.source, mode: p.mode ?? state.mode,
    ...(p.retraiteDe ? { retraiteDe: p.retraiteDe } : {}), lancePar: p.par, message: null,
    fichiers: await Promise.all(p.documents.map(async (d, i) => ({
      nom: d.nom, fichier: await enregistrerFichier(p.id, i, d.contenu, EXTENSIONS[typeDocument(d.contenu) ?? ''] ?? 'pdf'), taille: d.contenu.length,
    }))),
    version: version.version, model: version.model, statut, erreur, resultat: res as unknown as Record<string, unknown>, resume, coutUsd, dureeMs: Date.now() - t0,
  }
  await ajouterRun(run)
  return { run, facture }
}

/** The invoice validated: the run's score, from what the person changed, with
 *  their why when they wrote one.
 *  Returns the changes, null when the run is gone. */
export async function noterValidation(runId: string, actuelle: Lue, par: Auteur, commentaire = '', repris: readonly string[] = []): Promise<string[] | null> {
  const run = await lireRun(LECTURE_FACTURES_SLUG, runId)
  const lue = run ? resultatLectureFacture(run).lue : null
  if (!run || !lue) return null
  const c = corrections(lue, actuelle, repris)
  await enregistrerRetour({ slug: LECTURE_FACTURES_SLUG, runId, cle: null, juste: c.length === 0, commentaire: c.length ? commentaire : '', corrections: c, par })
  // Read badly enough to be « à vérifier »: the person just did.
  if (run.statut === 'a_verifier') {
    await modifierRun(LECTURE_FACTURES_SLUG, runId, (x) => {
      x.verification = { statutAvant: x.statut, commentaire: '', par, le: new Date().toISOString() }
      x.statut = 'verifie'
    })
  }
  return c
}

/** The person's why, added to their retour (kept when a pilot changed the score since). */
export async function commenterValidation(runId: string, commentaire: string): Promise<boolean> {
  const run = await modifierRun(LECTURE_FACTURES_SLUG, runId, (x) => {
    const e = x.evaluation?.avant ?? x.evaluation
    if (e) e.commentaire = commentaire
  })
  return run?.evaluation != null
}

/** « Retraiter » and the manual test: read again, nothing written on the invoice. */
export async function relireSansEcrire(
  pdfs: { nom: string; contenu: Buffer }[],
  ctx: { mode: AgentMode; version: AgentVersion; source: RunSource; lancePar?: Auteur | null; retraiteDe?: string },
  id: string,
): Promise<AgentRun[]> {
  const origine = ctx.retraiteDe ? await lireRun(LECTURE_FACTURES_SLUG, ctx.retraiteDe) : null
  const { run } = await lireFacture({
    id, documents: pdfs, societe: origine ? resultatLectureFacture(origine).societe : null, idfacture: null,
    par: ctx.lancePar ?? null, source: ctx.source, mode: ctx.mode, version: ctx.version, retraiteDe: ctx.retraiteDe,
  })
  return [run]
}

/** The catalog's `sonder`: this agent never reads a mailbox. */
export async function sonder(): Promise<AgentRun[]> {
  throw new Error('Tricobot lit une facture quand on la dépose dans Comptabilité › Factures reçues.')
}
