// « Agents IA » — /api/agents-ia (ETM) and /api/agents-ia-trm (TRM). The
// screen Agents IA › Agents (ETM apps/web pages/AgentsIa.tsx, imported by TRM)
// reads and pilots the agents of lib/agents/.
//
// One route set, mounted once per app (createAgentsIaRouter): each mount lists
// only its app's agents and checks its app's permission store
// (lib/agents/app-scope.ts) — an agent of the other app answers 404.
//
// Reads need a session only (the menu `screen_agents_ia` is the curtain);
// every write needs `edit_agents_ia`, checked here — there is no global auth
// middleware, an unguarded route is anonymous.

import { Router, type Request, type Response, type Router as RouterType } from 'express'
import multer from 'multer'
import { z } from 'zod'
import { query, queryRaw, fixEncoding } from '../lib/hfsql-auto.js'
import { isEffectiveAdmin } from '../lib/auth.js'
import { agentDef, agentsDe, dossierDef, dossiersDe, type AgentDef } from '../lib/agents/catalog.js'
import { avecScope, scopeDe, type AgentsIaScope, type DroitIa } from '../lib/agents/app-scope.js'
import {
  AGENT_MODES,
  activerVersion,
  changerMode,
  changerOption,
  optionDe,
  lireEtat,
  lireFichier,
  lireRun,
  lireRuns,
  modifierRun,
  estPublie,
  publierVersion,
  versionActive,
  type AgentMode,
  type AgentRun,
  type AgentState,
  type Auteur,
  type Evaluation,
  type Note,
} from '../lib/agents/store.js'
import { etatSondage, lancerSondage, prochainQuotidien, SondageEnCoursError } from '../lib/agents/scheduler.js'
import { SUPERVISEUR_SLUG, type ResultatSuperviseur } from '../lib/agents/superviseur/superviseur.js'
import { notesDuBilan } from '../lib/agents/superviseur/score.js'
import { formerTricobot, traiterPoint, TraitementInvalide } from '../lib/agents/superviseur/points.js'
import { lireHistorique, versionDesPoints } from '../lib/agents/superviseur/historique.js'
import { CHAT_MODELS } from '../lib/mistral.js'
import { gmailLectureErreur, lireFil, lirePieceJointe } from '../lib/gmail-reader.js'
import { correctionTransmet, corrigerTriage, CorrectionInvalide } from '../lib/agents/triage/agent.js'
import { transmet, transmetA, triageDe, type BoiteTriage } from '../lib/agents/triage/constantes.js'
import { lecteurAgent, lecteurTriage, masquerRunTriage } from '../lib/agents/triage/acces.js'
import { ACHATS_SLUG, boiteDesAchats } from '../lib/agents/achats/constantes.js'
import { resultatAchat } from '../lib/agents/achats/agent.js'
import { achat } from '../lib/agents/achats/db.js'
import { LIBELLE_STATUT } from '../lib/agents/achats/etat.js'
import { CATEGORIES } from '../lib/agents/triage/categories.js'
import { BL_ENNOBLISSEUR_SLUG, etiqueterVerifie } from '../lib/agents/bl-ennoblisseur.js'
import { rouleauxEnStock, type RouleauEnStock } from '../lib/agents/bl-ennoblisseur-db.js'
import { comparerObservationsBl } from '../lib/agents/bl-observation.js'
import { bilanObservationBl, type BilanObservation } from '../lib/agents/flux-ennoblisseur/observation.js'
import { DESTINATAIRES } from '../lib/agents/triage/transmission.js'
import { relaisTriage } from '../lib/agents/triage/relais.js'
import { relaisAchats } from '../lib/agents/achats/relais.js'
import { etatReprise, lancerReprise, RepriseRefusee, REPRISE_JOURS_MAX } from '../lib/agents/triage/reprise.js'
import { apportMesures, conseiller, faitSeul, libelleEtat, mesurer, MODES_COMPETENCE, FENETRE_DEFAUT, type ModeCompetence } from '../lib/agents/competences.js'
import { changerModeCompetence, etatCompetence, horsScore, modePlafonne, noteBinaire, reglerCycle } from '../lib/agents/store.js'
import { competenceDuRun as competenceDuRunFlux, runsDesCompetences } from '../lib/agents/flux-ennoblisseur/competences-flux.js'
import { mailsDuFlux } from '../lib/agents/flux-ennoblisseur/mails.js'
import { indexerTriage, sourceDuFil } from '../lib/charge-ops/lecture.js'
import { NOTE_MAX } from '../lib/agents/notes-courtes.js'
import { typeDocument } from '../lib/factures-recues-regles.js'

const routes: RouterType = Router()

/** The router of one app's « Agents IA › Agents » (index.ts mounts ETM's and TRM's). */
export function createAgentsIaRouter(scope: AgentsIaScope): RouterType {
  return Router().use(avecScope(scope), routes)
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } })

// ── helpers ──────────────────────────────────────────────

/** Also used by routes/automates.ts (Agents IA › Automates). */
export async function auteur(userId: number): Promise<Auteur> {
  try {
    const rows = await query<Record<string, unknown>>(
      `SELECT IDutilisateur, prenom, nom FROM utilisateur WHERE IDutilisateur = ${Math.trunc(userId)}`,
    )
    const fixed = await fixEncoding(rows, 'utilisateur', 'IDutilisateur', ['prenom', 'nom'])
    const nom = [fixed[0]?.prenom, fixed[0]?.nom].map((v) => String(v ?? '').trim()).filter(Boolean).join(' ')
    return { id: userId, nom: nom || `Utilisateur #${userId}` }
  } catch {
    return { id: userId, nom: `Utilisateur #${userId}` }
  }
}

/** 401 without a session. */
export function session(req: Request, res: Response): number | null {
  if (req.userId === undefined) {
    res.status(401).json({ error: 'not authenticated' })
    return null
  }
  return req.userId
}

/** Whether the caller holds a right in the store of the mount's app. */
function aLeDroit(req: Request, res: Response, id: number, droit: DroitIa): Promise<boolean> {
  return scopeDe(res).aLeDroit(id, isEffectiveAdmin(req), droit)
}

/** 401 / 403 unless the caller may pilot agents (and automates). */
export async function pilote(req: Request, res: Response): Promise<number | null> {
  const id = session(req, res)
  if (id === null) return null
  if (!(await aLeDroit(req, res, id, 'edit_agents_ia'))) {
    res.status(403).json({ error: 'permission denied: edit_agents_ia' })
    return null
  }
  return id
}

/** 401 / 403 unless the caller may handle points from the Notifications
 *  widget: the scoring right, or the widget with its Superviseur
 *  sub-permission (dashboard_notifications + dashboard_notif_superviseur). */
async function traiteurPoints(req: Request, res: Response): Promise<number | null> {
  const id = session(req, res)
  if (id === null) return null
  const [evalue, widget, sousDroit] = await Promise.all([
    aLeDroit(req, res, id, 'evaluer_agents_ia'),
    aLeDroit(req, res, id, 'dashboard_notifications'),
    aLeDroit(req, res, id, 'dashboard_notif_superviseur'),
  ])
  if (!evalue && !(widget && sousDroit)) {
    res.status(403).json({ error: 'permission denied: dashboard_notif_superviseur' })
    return null
  }
  return id
}

/** The mode shown and accepted: an agent that does not offer « essai » (it
 *  would change nothing — Superviseur) runs the same in it as in « actif »,
 *  so a state left in essai from before reads as actif. */
function modeAffiche(def: AgentDef, mode: AgentMode): AgentMode {
  return mode === 'off' || def.modes[mode] ? mode : 'actif'
}

function agentOu404(req: Request, res: Response): AgentDef | null {
  const def = agentDef(req.params.slug, scopeDe(res).app)
  if (!def) res.status(404).json({ error: 'agent inconnu' })
  return def ?? null
}

/** A run as the caller may see it: a confidential Triage's content is masked
 *  for whoever is not one of its readers (lib/agents/triage/acces.ts). */
const vuPar = (lecteur: boolean) => (r: AgentRun): AgentRun => (lecteur ? r : masquerRunTriage(r))

/** One run sent back after a write (notes, « vérifié »), as the caller may see it. */
async function envoyerRun(req: Request, res: Response, def: AgentDef, r: AgentRun): Promise<void> {
  const v = vuPar(await lecteurAgent(req, def.slug))(r)
  res.json({ ...v, ...apportDuRun(def, v) })
}

/** The skill a run exercised: the one it names, else the agent's first skill
 *  (Flux Ennoblisseur: the BL; Transport: its skill Facturation). */
const competenceDe = (def: AgentDef, r: AgentRun) => competenceDuRunFlux(r, def.competences?.[0]?.cle)

/** The runs of an agent. One with skills never shows those of a skill it no longer has
 *  (Flux Ennoblisseur › Délais, Contrôles, removed 2026-11-27): ignored everywhere. */
async function runsDe(def: AgentDef): Promise<AgentRun[]> {
  const runs = await lireRuns(def.slug)
  return def.competences?.length ? runsDesCompetences(runs, def.competences.map((c) => c.cle)) : runs
}

/** One run of an agent, or null: unknown, or of a skill the agent no longer has. */
async function runDe(def: AgentDef, id: string): Promise<AgentRun | null> {
  const r = await lireRun(def.slug, id)
  return r && def.competences?.length && !runsDesCompetences([r], def.competences.map((c) => c.cle)).length ? null : r
}

function statistiques(def: AgentDef, runs: AgentRun[], state: AgentState) {
  // Stats cover the active version only (MFProd rule): a new prompt starts a new score.
  // A run no skill had (a mail without a PDF) is none of a version's.
  const actifs = runs.filter((r) => r.version === state.activeVersion && !horsScore(r)
    && (!def.competences?.length || def.competences.some((c) => c.cle === competenceDe(def, r))))
  const parStatut: Record<string, number> = {}
  for (const r of actifs) parStatut[r.statut] = (parStatut[r.statut] ?? 0) + 1
  const note = (n: Note) => actifs.filter((r) => r.evaluation?.note === n).length
  // Correct by default (Triage): an uncorrected run is a réussite, never « à évaluer ».
  const evalues = def.confianceParDefaut ? actifs.filter((r) => r.statut !== 'erreur') : actifs
  return {
    total: actifs.length,
    parStatut,
    evaluations: def.confianceParDefaut
      ? { reussite: evalues.length - note('echec'), echec: note('echec'), aEvaluer: 0 }
      : {
          reussite: note('reussite'),
          echec: note('echec'),
          aEvaluer: actifs.filter((r) => !r.evaluation).length,
        },
    /** Point-scored agents (Superviseur): the score of every finding the
     *  version raised — the number a prompt version is judged on. */
    points: def.points ? def.points.score(actifs) : null,
    coutUsd: actifs.reduce((s, r) => s + (r.coutUsd || 0), 0),
    dernierRun: runs.length ? runs[runs.length - 1].createdAt : null,
    dernierControle: dernierControle(runs),
  }
}

/** Daily agents: how the last SCHEDULED run went — the only place a failed
 *  morning shows since the Superviseur's points list replaced its reports
 *  (2026-10-06). A run can succeed while some of its checks failed. */
function dernierControle(runs: AgentRun[]) {
  const r = [...runs].reverse().find((x) => x.source === 'planifie')
  if (!r) return null
  const controles = (r.resultat as { controles?: Array<{ libelle: string; erreur: string | null }> } | null)?.controles ?? []
  return {
    le: r.createdAt,
    erreur: r.statut === 'erreur' ? (r.erreur ?? 'Erreur inconnue') : null,
    controlesEnErreur: controles.filter((c) => c.erreur).map((c) => ({ libelle: c.libelle, erreur: c.erreur as string })),
  }
}

/** A run of an agent with skills: what its own point brings to the three measures
 *  (doctrine §4) and whether it was done alone, for the runs list and the run dialog. A BL is one point, read on
 *  the run itself: the run's row says what it is about (`reference`). An agent
 *  without skills, or a run no skill had: nothing. */
function apportDuRun(def: AgentDef, r: AgentRun) {
  const c = def.competences?.find((x) => x.cle === competenceDe(def, r))
  if (!c?.pointsDuRun) return {}
  const points = c.pointsDuRun(r)
  // `seul`: the run was done alone (autonomie), whatever a person said of it since.
  return { apport: apportMesures(points), reference: c.reference?.(r) ?? null, seul: faitSeul(points) }
}

/** A run without the heavy parts (OCR text, findings) for lists. */
function allege(r: AgentRun) {
  const { resultat, avisPoints: _avis, resolutionsPoints: _res, ...rest } = r
  const res = resultat as { extraction?: { pieces?: unknown[]; numero_bordereau?: string; numero_commande?: string } }
  const sup = resultat as Partial<ResultatSuperviseur>
  // Factures Ennoblisseur: the same three columns carry the invoice number, its gaps and its lots.
  const fac = resultat as { extraction?: { numero_facture?: string }; verification?: { lignes?: Array<{ verdict: string; lotEtm: string }> } | null }
  const lignesFac = fac.verification?.lignes
  return {
    ...rest,
    bordereau: res.extraction?.numero_bordereau ?? fac.extraction?.numero_facture ?? null,
    commande: res.extraction?.numero_commande
      ?? (lignesFac ? String(lignesFac.filter((l) => l.verdict === 'ecart' || l.verdict === 'non_rapproche').length) : null),
    nbPieces: res.extraction?.pieces?.length ?? (lignesFac ? new Set(lignesFac.filter((l) => l.lotEtm).map((l) => l.lotEtm)).size : null),
    // Superviseur
    nbNouveaux: sup.constats ? sup.constats.filter((c) => c.etat !== 'ouvert').length : null,
    nbOuverts: sup.constats ? sup.constats.filter((c) => c.etat === 'ouvert').length : null,
    nbFermes: sup.fermes ? sup.fermes.length : null,
    nbEcartes: sup.ecartes ? sup.ecartes.length : null,
    /** How the report's points stand (scored on it, or carried from earlier). */
    bilan: agentDef(r.slug)?.points?.bilan(r) ?? null,
    // Triage: categories, sender, hand-offs.
    ...(agentDef(r.slug)?.ligne?.(r) ?? {}),
  }
}

async function vueAgent(def: AgentDef, req: Request) {
  // BL read in observation: compared with the réception once the lot is in stock (throttled, never throws).
  if (def.slug === BL_ENNOBLISSEUR_SLUG) void comparerObservationsBl(def.slug)
  const [state, runs] = await Promise.all([lireEtat(def.slug, def.versionInitiale), runsDe(def)])
  const v = versionActive(state)
  // An agent a Triage hands mail to: where its mail comes from right now. « Achats ›
  // Divers » is fed by the Triage of the mailboxes it follows, never by contact@'s.
  const relais = def.slug === ACHATS_SLUG ? await relaisAchats() : def.slug in DESTINATAIRES ? await relaisTriage() : null
  const dossier = def.groupe ? dossierDef(def.groupe) ?? null : null
  // A Triage (one per mailbox): its mailbox, whether it hands mail over, and
  // whether the caller may read its mails and correct them.
  const t = triageDe(def.slug)
  // `reprise`: the last reprise since the API started (triage/reprise.ts), null without one.
  const triage = t ? { boite: t.boite, transmet: transmet(t), confidentiel: t.lecteurs !== null, lecteur: await lecteurTriage(req, t), reprise: etatReprise(t.slug) } : null
  return {
    relais,
    triage,
    slug: def.slug,
    nom: def.nom,
    /** The agent whose group shows it (« Factures » under « Flux Ennoblisseur »); null = on its own. */
    groupe: def.groupe ?? null,
    /** The folder `groupe` names (« Triage »), null when it names an agent or nothing. */
    dossier: dossier ? { cle: dossier.cle, nom: dossier.nom, description: dossier.description } : null,
    description: def.description,
    declencheur: def.declencheur,
    ecritures: def.ecritures,
    abstention: def.abstention,
    declenchement: def.declenchement,
    evaluation: { reussite: def.evaluation.reussite, echec: def.evaluation.echec },
    guideNotation: def.evaluation.guide,
    pointsEvaluables: def.pointsEvaluables,
    modes: def.modes,
    peutTester: !!def.traiter,
    controles: def.controles ?? [],
    options: (def.options ?? []).map((o) => ({ ...o, valeur: optionDe(state, o.cle, o.defaut) })),
    prochaineExecution:
      def.declenchement.type === 'quotidien' && state.mode !== 'off'
        ? prochainQuotidien(def.declenchement, Date.now(), state.dernierePlanification)
        : null,
    mode: modeAffiche(def, state.mode),
    startedAt: state.startedAt,
    modeChangedAt: state.modeChangedAt,
    modeChangedBy: state.modeChangedBy,
    versionActive: { version: v.version, model: v.model },
    stats: statistiques(def, runs, state),
    sondage: etatSondage(def.slug),
    competences: await vueCompetences(def, runs, state, vuPar(await lecteurAgent(req, def.slug))),
  }
}

/** Each skill: its mode, its three measures on the version it runs, and
 *  whether to propose going up or down (claude_doc/agents_autonomie.md). */
async function vueCompetences(def: AgentDef, runs: AgentRun[], state: AgentState, vu: (r: AgentRun) => AgentRun) {
  if (!def.competences) return []
  return Promise.all(def.competences.map(async (c) => {
    const stocke = etatCompetence(state, c.cle, c.defaut)
    // The mode as it runs (a state from before 2026-11-05 may still be capped by the agent's).
    const etat = { ...stocke, mode: modePlafonne(state.mode, stocke.mode) }
    // A skill runs on the agent's prompt: its versions are the agent's.
    const prompts = { activeVersion: state.activeVersion, versions: state.versions }
    // Its runs on the version in service: the list's « N à vérifier » under the group card.
    const enService = runs.filter((r) => competenceDe(def, r) === c.cle && r.version === prompts.activeVersion && !horsScore(r))
    let points: Awaited<ReturnType<typeof c.points>> = []
    let erreur: string | null = null
    let observation: BilanObservation | null = null
    try {
      points = await c.points(runs, def.slug, prompts.activeVersion)
      // In observation the Score shows executions, the comparison with people and the gaps (2026-11-09).
      // The gaps carry words of the runs: read on the runs as the caller may see them.
      if (etat.mode === 'essai') observation = (c.observation ?? bilanObservationBl)(runs.map(vu), prompts.activeVersion)
    } catch (e) { erreur = e instanceof Error ? e.message : String(e) }
    return {
      cle: c.cle,
      nom: c.nom,
      description: c.description,
      modes: c.modes,
      mode: etat.mode,
      taux: etat.taux ?? null,
      fenetre: etat.fenetre ?? null,
      libelle: libelleEtat(etat),
      changeLe: etat.changeLe ?? null,
      changePar: etat.changePar ?? null,
      version: prompts.activeVersion,
      /** The skill runs on the agent's own prompt: its versions are the agent's. Always true
       *  since Délais and Contrôles, which had their own, were removed (2026-11-27); kept for
       *  the console, which still reads it. */
      promptAgent: true,
      /** Its active version's model (« Mistral Small »), for the list and the header. */
      model: prompts.versions.find((v) => v.version === prompts.activeVersion)?.model ?? '',
      runs: { total: enService.length, aVerifier: enService.filter((r) => r.statut === 'a_verifier').length, erreurs: enService.filter((r) => r.statut === 'erreur').length },
      activeVersion: prompts.activeVersion,
      versions: [...prompts.versions].reverse(),
      mesures: mesurer(points),
      // In observation, going up is read on the observation points only (a version may have run supervisé before).
      conseil: conseiller(etat, c.modes, etat.mode === 'essai' ? points.filter((p) => p.observation) : points),
      observation,
      erreur,
    }
  }))
}

// ── agents ───────────────────────────────────────────────

routes.get('/', async (req, res) => {
  if (session(req, res) === null) return
  try {
    res.json(await Promise.all(agentsDe(scopeDe(res).app).map((d) => vueAgent(d, req))))
  } catch (err) {
    console.error('[agents-ia] list failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** Agents IA's folders (« Triage »): a name over agents, never an agent — no
 *  prompt, mode nor score. Its agents name it in their `groupe`. */
routes.get('/dossiers', (req, res) => {
  if (session(req, res) === null) return
  res.json(dossiersDe(scopeDe(res).app).map((d) => ({ cle: d.cle, nom: d.nom, description: d.description })))
})

routes.get('/:slug', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  try {
    const state = await lireEtat(def.slug, def.versionInitiale)
    res.json({
      ...(await vueAgent(def, req)),
      activeVersion: state.activeVersion,
      versions: [...state.versions].reverse(),
      // The prompts one version reads with, when there are several (the BL: one per dyer).
      promptsSpecialises: def.promptsSpecialises ?? [],
      // The shipped prompt, until a stored version carries it.
      promptLivre: def.promptLivre && !estPublie(def.promptLivre, state.versions) ? def.promptLivre : null,
      modeles: def.modeles.map((m) => ({ id: m, label: CHAT_MODELS[m]?.label ?? m })),
    })
  } catch (err) {
    console.error('[agents-ia] detail failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const modeBody = z.object({ mode: z.enum(AGENT_MODES as [string, ...string[]]) })

routes.patch('/:slug', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const p = modeBody.safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: 'mode invalide' }); return }
  if (!def.modes[p.data.mode as AgentMode]) { res.status(400).json({ error: 'mode non proposé pour cet agent' }); return }
  // One switch per skill (2026-11-05): an agent with skills has no mode of its own.
  if (def.competences?.length) { res.status(400).json({ error: 'Le mode se règle compétence par compétence.' }); return }
  try {
    await changerMode(def.slug, def.versionInitiale, p.data.mode as AgentState['mode'], await auteur(uid))
    res.json(await vueAgent(def, req))
  } catch (err) {
    console.error('[agents-ia] mode failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const competenceBody = z.object({
  mode: z.enum(MODES_COMPETENCE as [ModeCompetence, ...ModeCompetence[]]),
  taux: z.number().int().min(1).max(99).optional(),
  fenetre: z.number().int().min(2).max(100).optional(),
})

/** A skill's mode (piloting right, like the agent's). « autonomie » needs its share. */
routes.patch('/:slug/competences/:cle', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const c = def.competences?.find((x) => x.cle === req.params.cle)
  if (!c) { res.status(404).json({ error: 'compétence inconnue' }); return }
  const p = competenceBody.safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: 'mode invalide' }); return }
  if (!c.modes.includes(p.data.mode)) { res.status(400).json({ error: 'mode non proposé pour cette compétence' }); return }
  if (p.data.mode === 'autonomie' && !p.data.taux) { res.status(400).json({ error: 'taux_requis', message: 'Indiquez la part des exécutions faites seules.' }); return }
  try {
    const defauts = Object.fromEntries((def.competences ?? []).map((x) => [x.cle, x.defaut]))
    await changerModeCompetence(def.slug, def.versionInitiale, c.cle, { mode: p.data.mode, taux: p.data.taux, fenetre: p.data.fenetre ?? FENETRE_DEFAUT }, await auteur(uid), defauts)
    res.json(await vueAgent(def, req))
  } catch (err) {
    console.error('[agents-ia] competence mode failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

const cycleBody = z.object({ taux: z.number().int().min(1).max(99), fenetre: z.number().int().min(2).max(100) })

/** A skill's autonomy cycle (share done alone, block size), set whatever its mode (piloting right). */
routes.patch('/:slug/competences/:cle/cycle', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const c = def.competences?.find((x) => x.cle === req.params.cle)
  if (!c) { res.status(404).json({ error: 'compétence inconnue' }); return }
  if (!c.modes.includes('autonomie')) { res.status(400).json({ error: 'Cette compétence ne propose pas d’autonomie.' }); return }
  const p = cycleBody.safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: 'cycle invalide' }); return }
  try {
    await reglerCycle(def.slug, def.versionInitiale, c.cle, c.defaut, p.data)
    res.json(await vueAgent(def, req))
  } catch (err) {
    console.error('[agents-ia] competence cycle failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

function competenceOu404(def: AgentDef, req: Request, res: Response) {
  const c = def.competences?.find((x) => x.cle === req.params.cle)
  if (!c) res.status(404).json({ error: 'compétence inconnue' })
  return c ?? null
}

/** An agent with skills, seen above them (Vincent 2026-11-11): the mails it received,
 *  newest first, and where each one went (which skills, with their runs), waits, or why
 *  it went nowhere. ?limit= (default 300). */
routes.get('/:slug/mails', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  if (!def.competences?.length) { res.status(404).json({ error: 'cet agent n’a pas de compétences' }); return }
  try {
    // The agents of its group read the same mailbox on their own: their runs are columns too.
    const membres = await Promise.all(agentsDe(scopeDe(res).app).filter((a) => a.groupe === def.slug).map(async (a) => ({
      slug: a.slug, runs: await runsDe(a), titre: a.titreRun ?? ((r: AgentRun) => r.resume),
    })))
    // What an agent read in a confidential mailbox stays its readers': the run's line is masked.
    const vu = vuPar(await lecteurAgent(req, def.slug))
    const mails = mailsDuFlux((await runsDe(def)).map(vu), def.competences.map((c) => c.cle), membres, def.titreRun)
    const limit = Math.min(1000, Math.max(1, parseInt(String(req.query.limit ?? '300'), 10) || 300))
    res.json({ total: mails.length, mails: mails.slice(0, limit) })
  } catch (err) {
    console.error('[agents-ia] mails failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** A skill's three measures on one version (?version=N, « tout » = every
 *  version; default the one in service): the Score tab's version picker. */
routes.get('/:slug/competences/:cle/mesures', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const c = competenceOu404(def, req, res)
  if (!c) return
  try {
    const [state, runs] = await Promise.all([lireEtat(def.slug, def.versionInitiale), runsDe(def)])
    const tout = req.query.version === 'tout'
    const version = tout ? null : parseInt(String(req.query.version ?? ''), 10) || state.activeVersion
    const etat = etatCompetence(state, c.cle, c.defaut)
    const vu = vuPar(await lecteurAgent(req, def.slug))
    const observation = modePlafonne(state.mode, etat.mode) === 'essai' ? (c.observation ?? bilanObservationBl)(runs.map(vu), version) : null
    res.json({ cle: c.cle, version, mesures: mesurer(await c.points(runs, def.slug, version)), observation })
  } catch (err) {
    console.error('[agents-ia] competence measures failed:', err)
    res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error' })
  }
})

const optionBody = z.object({ cle: z.string().min(1).max(100), valeur: z.boolean() })

/** Switch one of the agent's options (piloting right, like the mode). */
routes.patch('/:slug/options', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const p = optionBody.safeParse(req.body)
  if (!p.success || !(def.options ?? []).some((o) => o.cle === p.data.cle)) { res.status(400).json({ error: 'option inconnue' }); return }
  try {
    await changerOption(def.slug, def.versionInitiale, p.data.cle, p.data.valeur)
    console.log(`[agents-ia] ${def.slug}: option ${p.data.cle} = ${p.data.valeur} by user ${uid}`)
    res.json(await vueAgent(def, req))
  } catch (err) {
    console.error('[agents-ia] option failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── prompt versions ──────────────────────────────────────

const versionBody = z.object({
  model: z.string().min(1),
  prompt: z.string().trim().min(20).max(30_000),
  // One or two short sentences: what changes for the people who use the agent (notes-courtes.ts).
  note: z.string().trim().max(NOTE_MAX, `La note est trop longue : une ou deux phrases courtes (${NOTE_MAX} caractères au plus).`).default(''),
  /** The version's specialised prompts, by key (catalog.ts `promptsSpecialises`). */
  promptsProfils: z.record(z.string().trim().min(20).max(30_000)).optional(),
})

routes.post('/:slug/versions', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const p = versionBody.safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: 'Validation failed', details: p.error.issues }); return }
  if (!def.modeles.includes(p.data.model)) { res.status(400).json({ error: 'modèle non autorisé pour cet agent' }); return }
  // Only the keys the agent reads with, never the one that is the version's own `prompt`.
  const cles = new Set((def.promptsSpecialises ?? []).filter((x) => x.defaut !== null).map((x) => x.cle))
  const inconnue = Object.keys(p.data.promptsProfils ?? {}).find((c) => !cles.has(c))
  if (inconnue) { res.status(400).json({ error: `prompt « ${inconnue} » inconnu pour cet agent` }); return }
  try {
    const s = await publierVersion(def.slug, def.versionInitiale, p.data, await auteur(uid))
    res.status(201).json({ activeVersion: s.activeVersion })
  } catch (err) {
    console.error('[agents-ia] publish failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

routes.post('/:slug/versions/:version/activer', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const v = parseInt(req.params.version, 10)
  try {
    const s = await activerVersion(def.slug, def.versionInitiale, v)
    res.json({ activeVersion: s.activeVersion })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'version invalide' })
  }
})

// ── runs ─────────────────────────────────────────────────

routes.get('/:slug/runs', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  try {
    const statut = typeof req.query.statut === 'string' && req.query.statut ? req.query.statut.split(',') : null
    // ?sans=ignore — the « Toutes » tab leaves out the mails that held no document to read.
    const sans = typeof req.query.sans === 'string' && req.query.sans ? req.query.sans.split(',') : []
    // ?note=echec — any of reussite / echec, or a_evaluer
    // for the runs nobody scored. A point-scored agent (Superviseur) is read
    // through its points: a report matches when one of its points does.
    const notes = typeof req.query.note === 'string' && req.query.note ? req.query.note.split(',') : null
    const notesDuRun = (r: AgentRun): Set<string> =>
      def.points ? notesDuBilan(def.points.bilan(r)) : new Set([r.evaluation ? r.evaluation.note : 'a_evaluer'])
    const parNote = (r: AgentRun) => !notes || notes.some((n) => notesDuRun(r).has(n))
    // Triage: ?categorie=qualite — the runs whose categories (as they stand) include it.
    const cat = typeof req.query.categorie === 'string' && req.query.categorie ? req.query.categorie : null
    const parCategorie = (r: AgentRun) => !cat || ((r.resultat as { categories?: string[] }).categories ?? []).includes(cat)
    // ?version=3 — the runs of one prompt version (the Exécutions tab opens on the active one).
    const version = parseInt(String(req.query.version ?? ''), 10) || null
    // ?competence=bl: the runs of one skill.
    const competence = typeof req.query.competence === 'string' && req.query.competence ? req.query.competence : null
    const parCompetence = (r: AgentRun) => !competence || !def.competences?.length || competenceDe(def, r) === competence
    // Triage: ?origine=reprise — the mails sorted by a reprise only; ?origine=direct — all but those.
    const origine = req.query.origine === 'reprise' || req.query.origine === 'direct' ? req.query.origine : null
    const parOrigine = (r: AgentRun) => !origine || (r.source === 'reprise') === (origine === 'reprise')
    const runs = (await runsDe(def))
      .filter((r) => (!version || r.version === version) && parCompetence(r) && parOrigine(r) && (!statut || statut.includes(r.statut)) && !sans.includes(r.statut) && parNote(r) && parCategorie(r))
      .reverse()
    const limit = Math.min(500, Math.max(1, parseInt(String(req.query.limit ?? '200'), 10) || 200))
    const page = runs.slice(0, limit).map(vuPar(await lecteurAgent(req, def.slug)))
    // `notes`: the scores ?note= matches on, so the screen can filter its tags without a round trip.
    res.json({ total: runs.length, runs: page.map((r) => ({ ...allege(r), notes: [...notesDuRun(r)], ...apportDuRun(def, r) })) })
  } catch (err) {
    console.error('[agents-ia] runs failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

routes.get('/:slug/runs/:id', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const brut = await runDe(def, req.params.id)
  if (!brut) { res.status(404).json({ error: 'exécution introuvable' }); return }
  const lecteur = await lecteurAgent(req, def.slug)
  const r = vuPar(lecteur)(brut)
  // A BL: the rolls of its lot as they stand in stock, so the dialog shows what
  // the réception kept, whether or not Tricobot pre-filled it. Best effort.
  let enStock: RouleauEnStock[] | null = null
  const resolution = def.slug === BL_ENNOBLISSEUR_SLUG ? (r.resultat as { resolution?: { ligneId?: number | null; lot?: string } | null }).resolution : null
  if (resolution?.ligneId && resolution.lot) {
    enStock = await rouleauxEnStock(resolution.ligneId, resolution.lot).catch((err) => {
      console.error('[agents-ia] rouleaux en stock failed:', err)
      return null
    })
  }
  // A Triage run: whether correcting it now would hand the mail to the new
  // category's agent (never for an old mail), so no dialog promises a
  // hand-over that will not happen.
  // `lecteur`: whether the caller may open its mail and correct it (a confidential mailbox).
  const triage = triageDe(def.slug) ? { correctionTransmet: correctionTransmet(r), lecteur } : {}
  // « Achats divers »: `lecteur` too (the mail and what he read in it are the mailbox's
  // readers'), and for them the purchase the mail went on, as it stands now.
  let achats = {}
  if (def.slug === ACHATS_SLUG) {
    const id = lecteur ? resultatAchat(r).idachat : null
    const a = id ? await achat(id).catch(() => null) : null
    achats = { lecteur, achat: a ? { id: a.id, designation: a.designation, marchand: a.marchand, numeroCommande: a.numeroCommande, statut: LIBELLE_STATUT[a.statut] } : null }
  }
  res.json({ ...r, ...(enStock ? { enStock } : {}), ...apportDuRun(def, r), ...triage, ...achats })
})

routes.get('/:slug/runs/:id/fichiers/:n', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const r = await lireRun(def.slug, req.params.id)
  const f = r?.fichiers[parseInt(req.params.n, 10)]
  const buf = f ? await lireFichier(f.fichier) : null
  if (!buf) { res.status(404).json({ error: 'fichier introuvable' }); return }
  // Pictures too (« Lecture factures »): the type of its bytes, never of its name.
  res.setHeader('Content-Type', typeDocument(buf) ?? 'application/pdf')
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(f!.nom)}"`)
  // Shown in the run dialog's iframe (web and API on different origins).
  res.removeHeader('X-Frame-Options')
  res.removeHeader('Content-Security-Policy')
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  res.send(buf)
})

/** Re-run the stored PDFs with the ACTIVE version. Writes only when the agent
 *  is « actif » (e.g. after the affectation was fixed); otherwise a dry run. */
routes.post('/:slug/runs/:id/retraiter', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  try {
    const r = await lireRun(def.slug, req.params.id)
    if (!r) { res.status(404).json({ error: 'exécution introuvable' }); return }
    const pdfs: Array<{ nom: string; contenu: Buffer }> = []
    for (const f of r.fichiers) {
      const b = await lireFichier(f.fichier)
      if (b) pdfs.push({ nom: f.nom, contenu: b })
    }
    if (!pdfs.length) { res.status(409).json({ error: 'aucun PDF conservé pour cette exécution' }); return }
    if (!def.traiter) { res.status(409).json({ error: 'cet agent ne lit pas de PDF' }); return }
    const state = await lireEtat(def.slug, def.versionInitiale)
    const runs = await def.traiter(pdfs, {
      mode: state.mode === 'actif' ? 'actif' : 'essai',
      version: versionActive(state),
      source: 'retraitement',
      message: r.message ?? null,
      lancePar: await auteur(uid),
      retraiteDe: r.id,
    })
    res.json({ runs: runs.map(allege) })
  } catch (err) {
    console.error('[agents-ia] retraiter failed:', err)
    res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error' })
  }
})

// ── Dev notes ────────────────────────────────────────────
// A pilot's note on a run, for the next version of the agent: listed in the
// version's « Retours » and in the « Nouvelle version » dialog. Never a score.

const noteDevBody = z.object({ commentaire: z.string().trim().min(1).max(2000) })

routes.post('/:slug/runs/:id/notes-dev', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const p = noteDevBody.safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: 'note vide' }); return }
  const note = { commentaire: p.data.commentaire, par: await auteur(uid), le: new Date().toISOString() }
  const r = await modifierRun(def.slug, req.params.id, (x) => { x.notesDev = [...(x.notesDev ?? []), note] })
  if (!r) { res.status(404).json({ error: 'exécution introuvable' }); return }
  await envoyerRun(req, res, def, r)
})

/** Remove one note, identified by its timestamp. */
routes.delete('/:slug/runs/:id/notes-dev/:le', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const r = await modifierRun(def.slug, req.params.id, (x) => { x.notesDev = (x.notesDev ?? []).filter((n) => n.le !== req.params.le) })
  if (!r) { res.status(404).json({ error: 'exécution introuvable' }); return }
  await envoyerRun(req, res, def, r)
})

// ── Score correction (BL Ennoblisseur) ───────────────────
// A pilot corrects a run's score from the run dialog (decision Vincent
// 2026-10-12): e.g. an échec given when the roll had been bent to bill less,
// fixed since through « Ml non facturés ». The one carve-out from « scored where
// the work is done »: only agents scored per run (no `points`), never the
// Triage (its correction re-dispatches). The replaced score is kept in `avant`.
// The why is required (Vincent 2026-11-11): a score a pilot sets or changes
// always says why, kept on the score itself (read by the Retours tab).

const evaluationBody = z.object({
  note: z.enum(['reussite', 'echec']),
  commentaire: z.string().trim().min(1).max(2000),
})

routes.put('/:slug/runs/:id/evaluation', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  if (def.points || triageDe(def.slug)) { res.status(409).json({ error: 'cet agent est noté là où le travail est fait' }); return }
  const p = evaluationBody.safeParse(req.body)
  if (!p.success) {
    const sansPourquoi = p.error.issues.some((i) => i.path[0] === 'commentaire')
    res.status(400).json({ error: sansPourquoi ? 'un commentaire est obligatoire pour changer un score' : 'note invalide' })
    return
  }
  const par = await auteur(uid)
  const r = await modifierRun(def.slug, req.params.id, (x) => {
    const prec = x.evaluation ?? null
    // Correcting a correction keeps the person's original score, not ours.
    const avant = prec ? (prec.avant ?? (({ avant: _a, ...rest }) => rest)(prec)) : null
    x.evaluation = { note: p.data.note, commentaire: p.data.commentaire, par, le: new Date().toISOString(), avant }
  })
  if (!r) { res.status(404).json({ error: 'exécution introuvable' }); return }
  await envoyerRun(req, res, def, r)
})

// ── « Vérifié » ──────────────────────────────────────────
// A pilot checked an « à vérifier » / « erreur » run (handled by hand, e.g. the
// rolls received manually): statut → 'verifie', the original kept in
// `verification`. Not a score. BL: the mail moves to the « traité » label.

const verifieBody = z.object({ commentaire: z.string().trim().max(2000).default('') })

routes.post('/:slug/runs/:id/verifie', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const p = verifieBody.safeParse(req.body ?? {})
  if (!p.success) { res.status(400).json({ error: 'commentaire invalide' }); return }
  const par = await auteur(uid)
  let refus: string | null = null
  const r = await modifierRun(def.slug, req.params.id, (x) => {
    if (x.statut !== 'a_verifier' && x.statut !== 'erreur') { refus = 'seule une exécution « à vérifier » ou en erreur se marque vérifiée'; return }
    x.verification = { statutAvant: x.statut, commentaire: p.data.commentaire, par, le: new Date().toISOString() }
    x.statut = 'verifie'
  })
  if (!r) { res.status(404).json({ error: 'exécution introuvable' }); return }
  if (refus) { res.status(409).json({ error: refus }); return }
  if (def.slug === BL_ENNOBLISSEUR_SLUG && r.message?.id && r.mode === 'actif') await etiqueterVerifie(r.message.id)
  await envoyerRun(req, res, def, r)
})

// ── Triage ───────────────────────────────────────────────
// The Triage's work IS the triage, so it is corrected here (decision Vincent
// 2026-10-05) — the one agent scored from Agents IA. Correct by default: a
// correction is an échec with why (lib/agents/triage/agent.ts corrigerTriage).

/** The mailbox a run's mail is read in: the Triage's own, or for « Achats divers » the
 *  followed mailbox its run names. A 409 for any other agent. */
function boiteDuRun(def: AgentDef, r: AgentRun | undefined | null, res: Response): BoiteTriage | null {
  const t = triageDe(def.slug) ?? (def.slug === ACHATS_SLUG && r ? boiteDesAchats(resultatAchat(r).boite) : undefined)
  if (!t) res.status(409).json({ error: 'cet agent ne lit pas de mail' })
  return t ?? null
}

/** The Triage this agent is (one per mailbox), or a 409. */
function triageOu409(def: AgentDef, res: Response): BoiteTriage | null {
  const t = triageDe(def.slug)
  if (!t) res.status(409).json({ error: 'réservé à l’agent Triage' })
  return t ?? null
}

/** A 403 unless the caller may read this Triage's mails (a confidential mailbox). */
async function lecteurOu403(req: Request, res: Response, t: BoiteTriage): Promise<boolean> {
  if (await lecteurTriage(req, t)) return true
  res.status(403).json({ error: 'contenu_reserve', message: `Le contenu des mails de ${t.boite} est réservé à ${t.lecteurs?.join(' et ')}.` })
  return false
}

/** The categories, in order, with the agent THIS mailbox's Triage hands each to (the
 *  screen's picker and chips): a category whose agent another mailbox feeds has none here,
 *  so no dialog promises a hand-over that will not happen. */
routes.get('/:slug/categories', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def || !triageOu409(def, res)) return
  const t = triageDe(def.slug)
  res.json(CATEGORIES.map(({ cible, ...c }) => {
    const ici = t && transmetA(t, cible) ? cible : null
    return { ...c, ...(ici ? { cible: ici } : {}), cibleNom: ici ? DESTINATAIRES[ici]?.nom ?? agentDef(ici)?.nom ?? ici : null }
  }))
})

/** The mail of a Triage run (or of a purchase mail's run) and its thread, read live from
 *  Gmail (the run stores no body). Bodies cut at 20 000 characters. */
routes.get('/:slug/runs/:id/mail', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  // Every run read once: the run itself, and the Triage of each message of the thread.
  const siens = await lireRuns(def.slug)
  const r = siens.find((x) => x.id === req.params.id)
  if (!r?.message?.threadId) { res.status(404).json({ error: 'exécution introuvable' }); return }
  const t = boiteDuRun(def, r, res)
  if (!t || !(await lecteurOu403(req, res, t))) return
  // The categories that stand per message (latest run, after correction): the
  // same index as Charge opérationnelle. A purchase mail: its mailbox's Triage runs.
  const runs = triageDe(def.slug) ? siens : await lireRuns(t.slug)
  const triage = indexerTriage(runs)
  try {
    const fil = await lireFil(t.boite, r.message.threadId)
    res.json({
      messageId: r.message.id,
      messages: fil.map((m, i) => {
        // A sent mail without its own run borrows the categories of the latest
        // triaged received mail before it (Charge opérationnelle's rule).
        const source = triage.parMail.has(m.id) || !m.envoye
          ? null
          : sourceDuFil(fil.slice(0, i).filter((x) => !x.envoye).map((x) => x.id).reverse(), triage.parMail)
        return {
        id: m.id, de: m.de, a: m.a, cc: m.cc, sujet: m.sujet, date: m.date, envoye: m.envoye,
        categories: triage.parMail.get(source ?? m.id) ?? null,
        categoriesDe: source,
        runId: triageDe(def.slug) ? triage.runs.get(m.id)?.id ?? null : null,
        texte: m.texte.length > 20_000 ? `${m.texte.slice(0, 20_000)}…` : m.texte,
        piecesJointes: m.piecesJointes.map((p, n) => ({ n, nom: p.nom, mimeType: p.mimeType, taille: p.taille })),
        }
      }),
    })
  } catch (err) {
    console.error('[agents-ia] triage mail failed:', err)
    res.status(502).json({ error: gmailLectureErreur(err) })
  }
})

/** One attachment of a message of the run's thread, streamed from Gmail. */
routes.get('/:slug/runs/:id/mail/:messageId/pieces/:n', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const r = await lireRun(def.slug, req.params.id)
  if (!r?.message?.threadId) { res.status(404).json({ error: 'exécution introuvable' }); return }
  const t = boiteDuRun(def, r, res)
  if (!t || !(await lecteurOu403(req, res, t))) return
  try {
    // Only a message of THIS run's thread: the route never reads the mailbox at large.
    const m = (await lireFil(t.boite, r.message.threadId)).find((x) => x.id === req.params.messageId)
    const p = m?.piecesJointes[parseInt(req.params.n, 10)]
    if (!m || !p) { res.status(404).json({ error: 'pièce jointe introuvable' }); return }
    const buf = await lirePieceJointe(t.boite, m.id, p.attachmentId)
    res.setHeader('Content-Type', p.mimeType || 'application/octet-stream')
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(p.nom)}"`)
    res.removeHeader('X-Frame-Options')
    res.removeHeader('Content-Security-Policy')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.send(buf)
  } catch (err) {
    console.error('[agents-ia] triage attachment failed:', err)
    res.status(502).json({ error: gmailLectureErreur(err) })
  }
})

const categoriesBody = z.object({
  categories: z.array(z.string().min(1).max(60)).min(1).max(CATEGORIES.length),
  commentaire: z.string().trim().max(2000).default(''),
  /** Amend the run's latest correction, the caller's own (corrigerTriage). */
  remplace: z.boolean().optional(),
})

/** 401 / 403 unless the caller may correct this Triage: a pilot, or the
 *  holder of `corriger_triage` (who handles contact@ without piloting). A
 *  confidential mailbox (isabelle@): its readers, and they alone — reading the
 *  mail is what a correction needs, a right never opens it to someone else. */
async function correcteurTriage(req: Request, res: Response, t: BoiteTriage): Promise<number | null> {
  const id = session(req, res)
  if (id === null) return null
  if (t.lecteurs) return (await lecteurOu403(req, res, t)) ? id : null
  const [pilot, correcteur] = await Promise.all([aLeDroit(req, res, id, 'edit_agents_ia'), aLeDroit(req, res, id, 'corriger_triage')])
  if (!pilot && !correcteur) {
    res.status(403).json({ error: 'permission denied: corriger_triage' })
    return null
  }
  return id
}

/** Correct a run's categories (pilot or `corriger_triage`). A new
 *  category's agent gets the mail unless the mail is old
 *  (`correctionTransmet`); the answer lists what an agent already did for a
 *  category now removed (never undone). */
routes.put('/:slug/runs/:id/categories', async (req, res) => {
  const def = agentOu404(req, res)
  const t = def && triageOu409(def, res)
  if (!def || !t) return
  const uid = await correcteurTriage(req, res, t)
  if (uid === null) return
  const p = categoriesBody.safeParse(req.body)
  if (!p.success || p.data.categories.some((c) => !CATEGORIES.some((x) => x.cle === c))) { res.status(400).json({ error: 'catégories invalides' }); return }
  try {
    const r = await corrigerTriage(req.params.id, p.data.categories, p.data.commentaire, await auteur(uid), undefined, undefined, { remplace: p.data.remplace, triage: t })
    if (!r) { res.status(404).json({ error: 'exécution introuvable' }); return }
    res.json({ run: r.run, dejaTraites: r.dejaTraites })
  } catch (err) {
    if (err instanceof CorrectionInvalide) { res.status(400).json({ error: err.message }); return }
    console.error('[agents-ia] triage correction failed:', err)
    res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error' })
  }
})

// ── scores ───────────────────────────────────────────────
// Agents IA never scores (decision Vincent 2026-10-02): every score is given
// where the work is done, as « Tricobot » feedback — réussite by silence,
// échec with a why (lib/agents/retours.ts). BL Ennoblisseur: at the réception
// of the rolls (routes/tricobot.ts); Superviseur: the dashboard widget
// (below); Factures Ennoblisseur: Sous-traitants › Factures. This screen only
// shows the scores — except the Triage, corrected here (« Triage » above).

// A point is never scored here: Agents IA is the admin side. The Superviseur's
// points are handled from the dashboard widget (PUT /:slug/points/traitement),
// an invoice's lines on Sous-traitants › Factures (routes/factures-sst.ts).

const traitementBody = z.object({
  /** Omitted = the current report (an undo from the history). */
  runId: z.string().min(1).max(100).nullable().default(null),
  cle: z.string().min(1).max(500),
  /** null undoes the handling. « fausse_alerte » is what « Former Tricobot ›
   *  N'aurait pas dû remonter » writes: the widget goes through /tricobot. */
  issue: z.enum(['traite', 'fausse_alerte']).nullable(),
  /** « traite »: optional word on how it was handled. */
  commentaire: z.string().trim().max(2000).default(''),
})

/** Settle one point from the Notifications widget (« Traité »), or undo a
 *  handling from its history (lib/agents/superviseur/points.ts). The scoring
 *  right, or the widget's Superviseur sub-permission (traiteurPoints). */
routes.put('/:slug/points/traitement', async (req, res) => {
  const uid = await traiteurPoints(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  if (def.slug !== SUPERVISEUR_SLUG) { res.status(409).json({ error: 'cet agent ne produit pas de points à traiter' }); return }
  const p = traitementBody.safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: 'traitement invalide' }); return }
  const { runId, cle, issue, commentaire } = p.data
  try {
    const t = await traiterPoint(runId, cle, issue, commentaire, await auteur(uid))
    if (t === undefined) { res.status(404).json({ error: 'point introuvable dans ce rapport' }); return }
    res.json({ traitement: t })
  } catch (err) {
    if (err instanceof TraitementInvalide) { res.status(400).json({ error: err.message }); return }
    console.error('[agents-ia] traitement point failed:', err)
    res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error' })
  }
})

const formationBody = z.object({
  cle: z.string().min(1).max(500),
  /** The occurrence (`depuis` of the point): open or already closed. */
  depuis: z.string().min(1).max(40),
  type: z.enum(['pas_a_remonter', 'a_savoir']),
  commentaire: z.string().trim().min(1).max(2000),
})

/** « Former Tricobot » on one point, from the widget or its history, open or
 *  closed (LIVA #1272): « n'aurait pas dû remonter » (échec, leaves the queue)
 *  or « tu pouvais aller chercher plus loin » (a lesson, no score). Same guard as above. */
routes.post('/:slug/points/tricobot', async (req, res) => {
  const uid = await traiteurPoints(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  if (def.slug !== SUPERVISEUR_SLUG) { res.status(409).json({ error: 'cet agent ne produit pas de points à traiter' }); return }
  const p = formationBody.safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: 'Dites quelque chose à Tricobot : c’est ce qui sert à le former.' }); return }
  const { cle, depuis, type, commentaire } = p.data
  try {
    if (!(await formerTricobot(cle, depuis, type, commentaire, await auteur(uid)))) {
      res.status(404).json({ error: 'point introuvable' }); return
    }
    res.json({ ok: true })
  } catch (err) {
    if (err instanceof TraitementInvalide) { res.status(400).json({ error: err.message }); return }
    console.error('[agents-ia] former tricobot failed:', err)
    res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error' })
  }
})

/** Every point the agent raised, open or closed, and how it was handled —
 *  the widget's « Historique » and the agent's « Points » tab in Agents IA,
 *  each with the prompt version that raised it (the tab's version picker).
 *  Readable by any session, like the runs that carry the same points. */
routes.get('/:slug/points/historique', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  if (def.slug !== SUPERVISEUR_SLUG) { res.json({ points: [] }); return }
  try {
    const [points, runs] = await Promise.all([lireHistorique(), lireRuns(def.slug)])
    res.json({ points: versionDesPoints(points.slice(0, 500), runs) })
  } catch (err) {
    console.error('[agents-ia] historique points failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** Every comment given on a version — what the next prompt is written from. */
routes.get('/:slug/retours', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  try {
    const state = await lireEtat(def.slug, def.versionInitiale)
    // ?competence=bl: one skill's retours (its versions are the agent's).
    const competence = typeof req.query.competence === 'string' && req.query.competence
      ? def.competences?.find((c) => c.cle === req.query.competence) ?? null
      : null
    const versionsAgent = { activeVersion: state.activeVersion, versions: state.versions }
    const version = parseInt(String(req.query.version ?? ''), 10) || versionsAgent.activeVersion
    const retours: Array<{
      runId: string; runLe: string; source: AgentRun['source']; portee: 'execution' | 'point'
      titre: string | null; note: Note; commentaire: string; corrections?: string[]; par: Auteur; le: string; retrait: string | null
      /** BL: what the agent read and the rolls of the lot as they stand in stock, when the
       *  retour itself names no field (see below). */
      stock?: { pieces: unknown[]; enStock: RouleauEnStock[] }
    }> = []
    /** BL retours to complete with the stock (Vincent 2026-11-11): an échec, or a comment,
     *  that names no field changed at the réception (a score a pilot gave, rolls received by
     *  hand). The card then shows what the stock holds against what was read, as the run's
     *  dialog does, so the change is read without opening it. */
    const aCompleter: Array<{ retour: (typeof retours)[number]; ligneId: number; lot: string; pieces: unknown[] }> = []
    /** Points marked résolu by hand — what ETM and the mailboxes could not see. */
    const resolutions: Array<{ runId: string; runLe: string; titre: string; commentaire: string; par: Auteur; le: string }> = []
    /** « Former Tricobot › Tu pouvais aller chercher plus loin »: no score, read like the comments. */
    const lecons: Array<{ runId: string; runLe: string; titre: string; commentaire: string; par: Auteur; le: string }> = []
    /** Pilots' notes on runs, for the next version (POST /:slug/runs/:id/notes-dev). */
    const notesDev: Array<{ runId: string; runLe: string; titre: string; commentaire: string; par: Auteur; le: string }> = []
    const vu = vuPar(await lecteurAgent(req, def.slug))
    for (const r of (await runsDe(def)).map(vu)) {
      if (r.version !== version) continue
      if (competence && competenceDe(def, r) !== competence.cle) continue
      const base = { runId: r.id, runLe: r.createdAt, source: r.source }
      if (r.evaluation) {
        const retour: (typeof retours)[number] = { ...base, portee: 'execution', titre: r.resume, ...r.evaluation, retrait: r.evaluation.retrait ?? null }
        retours.push(retour)
        const e = r.evaluation
        const bl = r.resultat as { extraction?: { pieces?: unknown[] }; resolution?: { ligneId?: number | null; lot?: string } | null }
        const sansChamp = !e.corrections?.length && !e.avant?.corrections?.length
        if (def.slug === BL_ENNOBLISSEUR_SLUG && sansChamp && (noteBinaire(e.note) === 'echec' || e.commentaire)
          && bl.resolution?.ligneId && bl.resolution.lot && bl.extraction?.pieces?.length) {
          aCompleter.push({ retour, ligneId: bl.resolution.ligneId, lot: bl.resolution.lot, pieces: bl.extraction.pieces })
        }
      }
      const titres = new Map((def.points?.duRun(r) ?? []).map((p) => [p.cle, p.titre]))
      // A plain « Traité » (dashboard widget) is a réussite with no comment and
      // a résolu with no explanation: nothing to learn from, left out.
      for (const [cle, a] of Object.entries(r.avisPoints ?? {})) {
        if (!a.commentaire) continue
        retours.push({ ...base, portee: 'point', titre: titres.get(cle) ?? cle, ...a, retrait: null })
      }
      for (const [cle, x] of Object.entries(r.resolutionsPoints ?? {})) {
        if (!x.commentaire || x.commentaire === r.avisPoints?.[cle]?.commentaire) continue
        resolutions.push({ runId: r.id, runLe: r.createdAt, titre: titres.get(cle) ?? cle, ...x })
      }
      for (const [cle, xs] of Object.entries(r.leconsPoints ?? {})) {
        for (const x of xs) lecons.push({ runId: r.id, runLe: r.createdAt, titre: titres.get(cle) ?? cle, ...x })
      }
      for (const x of r.lecons ?? []) lecons.push({ runId: r.id, runLe: r.createdAt, titre: r.resume, ...x })
      for (const x of r.notesDev ?? []) notesDev.push({ runId: r.id, runLe: r.createdAt, titre: r.resume, ...x })
    }
    // Best effort, a handful of reads (the échecs of one version): a failed one leaves its card as it was.
    await Promise.all(aCompleter.map(async (x) => {
      const enStock = await rouleauxEnStock(x.ligneId, x.lot).catch((err) => {
        console.error('[agents-ia] retours: rouleaux en stock failed:', err)
        return null
      })
      if (enStock?.length) x.retour.stock = { pieces: x.pieces, enStock }
    }))
    retours.sort((a, b) => b.le.localeCompare(a.le))
    resolutions.sort((a, b) => b.le.localeCompare(a.le))
    lecons.sort((a, b) => b.le.localeCompare(a.le))
    notesDev.sort((a, b) => b.le.localeCompare(a.le))
    res.json({ version, versions: versionsAgent.versions.map((v) => v.version).reverse(), retours, resolutions, lecons, notesDev })
  } catch (err) {
    console.error('[agents-ia] retours failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ── actions ──────────────────────────────────────────────

routes.post('/:slug/sonder', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  try {
    const state = await lireEtat(def.slug, def.versionInitiale)
    if (state.mode === 'off') { res.status(409).json({ error: 'L’agent est à l’arrêt : passez-le en essai ou en service d’abord.' }); return }
    if (def.declenchement.type === 'ecran') { res.status(409).json({ error: `Cet agent se lance depuis ${def.declenchement.ecran}.` }); return }
    if (def.declenchement.type === 'triage') { res.status(409).json({ error: 'Cet agent lit les mails que le Triage lui transmet : il n’a rien à relever.' }); return }
    // Answer at once: a run can outlast the proxy timeout. The screen polls
    // GET /:slug until `sondage.dernierLancement.fin` is set.
    const lancement = lancerSondage(def.slug, await auteur(uid))
    res.status(202).json({ lancement })
  } catch (err) {
    if (err instanceof SondageEnCoursError) { res.status(409).json({ error: err.message }); return }
    console.error('[agents-ia] sonder failed:', err)
    res.status(502).json({ error: gmailLectureErreur(err) })
  }
})

/** A Triage sorts the mails its mailbox received in the `jours` days before
 *  it started (triage/reprise.ts): runs stored as « reprise »,
 *  out of the score, nothing handed over. Answers at once (two hours for
 *  three months); progress in GET /:slug, `triage.reprise`. */
routes.post('/:slug/reprise', async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const t = triageDe(def.slug)
  if (!t) { res.status(404).json({ error: 'Seul un Triage se reprend.' }); return }
  const p = z.object({ jours: z.number().int().min(1).max(REPRISE_JOURS_MAX) }).safeParse(req.body)
  if (!p.success) { res.status(400).json({ error: `jours : de 1 à ${REPRISE_JOURS_MAX}` }); return }
  try {
    const state = await lireEtat(def.slug, def.versionInitiale)
    const reprise = lancerReprise(t, state, versionActive(state), p.data.jours, await auteur(uid))
    res.status(202).json({ reprise })
  } catch (err) {
    if (err instanceof RepriseRefusee) { res.status(409).json({ error: err.message }); return }
    console.error('[agents-ia] reprise failed:', err)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/** Manual test on one PDF — uploaded, or taken from an sst order's ged
 *  (`idged`). Always a dry run: never writes, whatever the agent's mode. */
routes.post('/:slug/essai', upload.single('fichier'), async (req, res) => {
  const uid = await pilote(req, res)
  if (uid === null) return
  const def = agentOu404(req, res)
  if (!def) return
  if (!def.traiter) { res.status(409).json({ error: 'cet agent ne lit pas de PDF' }); return }
  try {
    let pdf: { nom: string; contenu: Buffer } | null = null
    if (req.file?.buffer?.length) {
      pdf = { nom: req.file.originalname || 'bl.pdf', contenu: req.file.buffer }
    } else {
      const idged = parseInt(String(req.body?.idged ?? ''), 10)
      if (!Number.isFinite(idged)) { res.status(400).json({ error: 'fichier ou idged requis' }); return }
      const rows = await queryRaw(`SELECT fichier FROM ged WHERE IDged = ${idged}`)
      const f = rows[0]?.fichier
      const buf = f instanceof ArrayBuffer ? Buffer.from(f) : Buffer.isBuffer(f) ? f : null
      if (!buf || buf.subarray(0, 4).toString() !== '%PDF') { res.status(404).json({ error: 'aucun PDF dans ce document' }); return }
      pdf = { nom: `ged-${idged}.pdf`, contenu: buf }
    }
    if (pdf.contenu.subarray(0, 4).toString() !== '%PDF') { res.status(400).json({ error: 'le fichier n’est pas un PDF' }); return }
    const state = await lireEtat(def.slug, def.versionInitiale)
    const runs = await def.traiter([pdf], {
      mode: 'essai',
      version: versionActive(state),
      source: 'essai_manuel',
      lancePar: await auteur(uid),
    })
    res.json({ runs: runs.map(allege) })
  } catch (err) {
    console.error('[agents-ia] essai failed:', err)
    res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error' })
  }
})

// ── costs ────────────────────────────────────────────────

routes.get('/:slug/couts', async (req, res) => {
  if (session(req, res) === null) return
  const def = agentOu404(req, res)
  if (!def) return
  const jours = Math.min(365, Math.max(1, parseInt(String(req.query.jours ?? '30'), 10) || 30))
  const debut = Date.now() - jours * 86_400_000
  const parJour = new Map<string, { jour: string; coutUsd: number; runs: number }>()
  for (let i = jours - 1; i >= 0; i--) {
    const jour = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)
    parJour.set(jour, { jour, coutUsd: 0, runs: 0 })
  }
  let total = 0
  let n = 0
  // ?competence=bl: one skill's costs (Flux Ennoblisseur: each skill is shown as an agent).
  const competence = typeof req.query.competence === 'string' && req.query.competence && def.competences?.length ? req.query.competence : null
  for (const r of await runsDe(def)) {
    const t = new Date(r.createdAt).getTime()
    if (t < debut) continue
    if (competence && competenceDe(def, r) !== competence) continue
    const d = parJour.get(r.createdAt.slice(0, 10))
    if (d) { d.coutUsd += r.coutUsd || 0; d.runs++ }
    total += r.coutUsd || 0
    n++
  }
  res.json({ jours, totalUsd: total, runs: n, moyenneUsd: n ? total / n : 0, parJour: [...parJour.values()] })
})
