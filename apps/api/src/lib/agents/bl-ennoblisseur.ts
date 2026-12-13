// Agent « Flux Ennoblisseur » (ex-« BL Ennoblisseur » until 2026-11-05, slug,
// Gmail labels and notification kept) — the dyers' mail to contact@, skill by
// skill (flux-ennoblisseur/competences-flux.ts, claude_doc/agents_autonomie.md):
// BL (this file), the only one since Délais and Contrôles were removed
// (2026-11-27). A skill has its own mode, inside the agent's.
//
// The BL skill reads the delivery notes (bordereaux de livraison)
// the dyers (MATEL, Bontemps, TAD — bl-profils.ts) mail to contact@ and feeds
// the réception of Sous-traitants › Commandes. Replaces the n8n workflow « BL
// Processing (Gemini) » + the WebDev REST service localapi.malterre
// (load_bl_doc / load_bl_data), which read MATEL only.
//
// Pipeline per mail: a mail from one of the dyers' contacts → its PDF
// attachments (minus our own documents sent back) → Mistral OCR → the OCR text
// says which dyer's delivery document it is, if any (anything else — palettes,
// plans de charge, invoices — is set aside silently) → that dyer's prompt with
// a strict JSON schema → normalisation + checks (bl-extraction.ts) → order line
// and pieces resolved against HFSQL (bl-ennoblisseur-db.ts) → written when EVERY
// blocking check passes and the run's mode is « actif »; otherwise the run is
// « à vérifier » and the subscribers of notif_agent_bl are mailed.
//
// Mode « essai » runs the whole pipeline and writes nothing, not even a Gmail
// label. A dyer still being benchmarked (profil.modeMax = 'essai') runs in
// essai whatever the agent's mode.

import { ocrPdf, chatJson } from '../mistral.js'
import { notify } from '../notify.js'
import { listerMessages, lireMessage, lirePieceJointe, assurerLibelle, ajouterLibelle, retirerLibelle, type MessageInfo } from '../gmail-reader.js'
import { enregistrerPointBl, propositionDuBl, receptionnerProposition, seulPossible } from './flux-ennoblisseur/reception-bl.js'
import { TRICOBOT } from './flux-ennoblisseur/saisies.js'
import { relaisTriage, triesParTriage } from './triage/relais.js'
import { LIBELLE_RACINE } from './triage/categories.js'
import {
  BL_PROMPT_V1,
  BL_PROMPT_V6,
  DEFAUTS_SCHEMA,
  avecDefautsLus,
  partiesDuPrompt,
  piecesACompter,
  controlerExtraction,
  estBloquant,
  fusionnerPages,
  grouperPages,
  normaliserExtraction,
  type BlExtraction,
  type Controle,
} from './bl-extraction.js'
import {
  cleDocument,
  detecterProfil,
  estPieceCandidate,
  modeEffectif,
  profilDe,
  profilDuSousTraitant,
  PROMPTS_PROFILS_V6,
  promptDe,
  reglesDe,
  requeteExpediteurs,
  sousTraitantExpediteur,
  termesExpediteurs,
  type ProfilCle,
  type ProfilEnnoblisseur,
  type TypeDocument,
} from './bl-profils.js'
import { classerPdf, cleDeLigne, contactsEnnoblisseurs, ecrireBl, piecesComparees, poidsEcrit, resoudreBl, retirerPieces, type Ecriture, type Resolution } from './bl-ennoblisseur-db.js'
import {
  ajouterRun,
  enregistrerFichier as enregistrerFichierRun,
  etatCompetence,
  lireEtat,
  lireRuns,
  tirerCompetence,
  messagesTraites,
  nouvelIdRun,
  optionDe,
  modePlafonne,
  type AgentMode,
  type AgentRun,
  type AgentState,
  type AgentVersion,
  type Auteur,
  type RunSource,
  type RunStatut,
  type VersionInitiale,
} from './store.js'
import { noteCourteDe } from './notes-courtes.js'

export const BL_ENNOBLISSEUR_SLUG = 'bl-ennoblisseur'

export const BL_ENNOBLISSEUR_VERSION_INITIALE: VersionInitiale = {
  model: 'mistral-small-latest',
  prompt: BL_PROMPT_V1,
  note: 'Version initiale — benchmark du 22/09/2026 : 119/120 BL lus exactement (OCR Mistral + Mistral Small).',
}

/** v2 (2026-09-28, published): every dyer, BLs only (bl-profils.ts).
 *  v3 (2026-10-12, from the v2 feedback — bl-diagnostics.ts): the prompt is
 *  unchanged again (the reading was never at fault), the behaviour changed,
 *  so its runs are scored under a new version.
 *  v4 (2026-10-30, from the v3 feedback, bl-diagnostics.ts): prompt unchanged,
 *  two checks against the stock and the BL itself.
 *  v5 (2026-11-27, from the v4 feedback): prompt unchanged again (0 reading
 *  error on the 55 BLs v4 wrote). An order number that cannot be used is found
 *  by the pieces (bl-diagnostics.ts), the dyer's header comment is read
 *  (bl-profils.ts), and the skill may go autonomous (reception-bl.ts
 *  `seulPossible`). Replayed on every stored run before shipping
 *  (scripts/backtest-bl-v5.ts).
 *  v6 (2026-12-09, LIVA #1449 and the v5 feedback): the first prompt change
 *  since v1. Each roll's defects are read (bl-extraction.ts CONSIGNE_DEFAUTS)
 *  for its bonification, in every dyer's prompt, stored in the version itself
 *  (`promptsProfils`) so v2 to v5 keep the prompts they read with; the
 *  schema follows the prompt (`schemaDe`). Defects named without their
 *  number warn (the code's cross-check of the model, `defauts_relus`, was
 *  removed 2026-12-11: it could only contradict the model), and a TAD BL's combined rolls are checked against its mise à
 *  dispo (bl-ennoblisseur-db.ts). Replayed on every stored run before
 *  shipping (scripts/backtest-bl-v6.ts). Corrected in place on 2026-12-11
 *  (« cassures*4 », a count before a length = one zone): the stored v6
 *  prompts by scripts/bl-v6-defauts-en-place.ts, replayed by
 *  scripts/backtest-defauts-bl.ts. Never a version number in the note:
 *  the store numbers versions in publication order. */
export const BL_ENNOBLISSEUR_PROMPT_LIVRE: VersionInitiale = {
  model: 'mistral-small-latest',
  prompt: BL_PROMPT_V6,
  promptsProfils: PROMPTS_PROFILS_V6,
  note: noteCourteDe('bl-ennoblisseur', 6),
}

/** The warning of a BL whose dyer wrote a comment about the lot. Pure. */
export const messageCommentaire = (ennoblisseur: string, commentaire: string) =>
  `${ennoblisseur} a écrit un commentaire sur ce BL : « ${commentaire} ».`

/** The mailbox n8n polled. Every dyer mails its BLs there (Bontemps asked to
 *  on 2026-09-28 — they used to write to Pierre-Emmanuel only). */
export const BL_ENNOBLISSEUR_BOITE = process.env.AGENT_BL_BOITE?.trim() || 'contact@etsmalterre.com'
const LIBELLE_TRAITE = `${LIBELLE_RACINE}/BL traité`
const LIBELLE_A_VERIFIER = `${LIBELLE_RACINE}/BL à vérifier`

// ── One PDF batch → runs ─────────────────────────────────

interface Lecture {
  nom: string
  contenu: Buffer
  ocr?: string
  /** The dyer and document the OCR text was recognised as; absent = not a delivery document. */
  profil?: ProfilEnnoblisseur
  type?: TypeDocument
  extraction?: BlExtraction
  erreur?: string
  coutUsd: number
}

/** What a BL Ennoblisseur run stores in `resultat` (read by the web screen). */
export interface ResultatBl {
  /** Absent on runs before 2026-09-28 (MATEL only). */
  profil?: ProfilCle | null
  typeDocument?: TypeDocument | null
  pages: Array<{ nom: string; ocr: string | null; erreur: string | null }>
  extraction: BlExtraction | null
  resolution: Omit<Resolution, 'controles'> | null
  controles: Controle[]
  ecriture: Ecriture | null
}

const jourParisYmd = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date()).replace(/-/g, '')

/** The defects of a document's rolls (v6, bl-extraction.ts SEPARATEUR_DEFAUTS):
 *  one small call on the observations alone, never on the BL. No observation,
 *  no call. Exported for the backtest. */
export async function lireDefautsDesPieces(e: BlExtraction, consigne: string, model: string): Promise<{ extraction: BlExtraction; usd: number }> {
  const pieces = piecesACompter(e)
  if (pieces.length === 0) return { extraction: avecDefautsLus(e, { pieces: [] }), usd: 0 }
  const r = await chatJson({
    model,
    system: consigne,
    user: `Pièces et observations :\n\n${JSON.stringify(pieces, null, 1)}`,
    schemaName: 'defauts_pieces',
    schema: DEFAUTS_SCHEMA,
  })
  return { extraction: avecDefautsLus(e, r.data), usd: r.usd }
}

/** OCR, recognise, extract. A PDF that is no dyer's delivery document costs
 *  the OCR page only — no model call. */
async function lire(pdf: { nom: string; contenu: Buffer }, v: AgentVersion): Promise<Lecture> {
  const l: Lecture = { ...pdf, coutUsd: 0 }
  try {
    const o = await ocrPdf(pdf.contenu)
    l.ocr = o.text
    l.coutUsd += o.usd
    const d = detecterProfil(o.text)
    if (!d) return l
    l.profil = d.profil
    l.type = d.type
    const { lecture, defauts } = partiesDuPrompt(promptDe(d.profil, v))
    const r = await chatJson({
      model: v.model,
      system: lecture,
      user: `Texte OCR du ${d.type === 'mise_a_dispo' ? 'document' : 'BL'} :\n\n${o.text}`,
      schemaName: 'bordereau_livraison',
      schema: d.profil.schema,
    })
    l.coutUsd += r.usd
    l.extraction = normaliserExtraction(r.data)
    // v6 onwards: the defects, counted apart on the observations just read.
    // A failed count loses the defects, never the BL: the réception reads the observation.
    if (defauts != null) {
      try {
        const c = await lireDefautsDesPieces(l.extraction, defauts, v.model)
        l.coutUsd += c.usd
        l.extraction = c.extraction
      } catch (err) {
        console.error('[bl-ennoblisseur] defects not counted, the réception reads the observations:', err instanceof Error ? err.message : err)
      }
    }
  } catch (err) {
    l.erreur = err instanceof Error ? err.message : String(err)
  }
  return l
}

export interface Contexte {
  mode: AgentMode
  version: AgentVersion
  source: RunSource
  message?: AgentRun['message']
  lancePar?: Auteur | null
  retraiteDe?: string
  /** The dyer the mail came from, by its contacts — a document recognised as
   *  another dyer's only warns (a forward, a shared scanner…). */
  profilAttendu?: ProfilCle | null
  /** Benchmark: runs are returned but neither stored nor their files kept (mode must be essai). */
  simulation?: boolean
  /** The BL skill in autonomie: draws whether this BL is done alone (store.ts
   *  tirerCompetence). Only a mail of the flux gives one: a retraitement or a
   *  PDF test never receives alone. */
  tirerSeul?: () => Promise<boolean>
}

const LIBELLE_TYPE: Record<TypeDocument, string> = { bl: 'BL', mise_a_dispo: 'Mise à dispo' }

/** Run a set of PDFs (the attachments of one mail) through the pipeline.
 *  One run per delivery document (pages of the same one are merged first);
 *  when there is none, one « ignoré » run records the mail as handled. */
export async function traiterPdfs(pdfs: Array<{ nom: string; contenu: Buffer }>, ctx: Contexte): Promise<AgentRun[]> {
  if (ctx.simulation && ctx.mode === 'actif') throw new Error('simulation en mode actif')
  const t0 = Date.now()
  const enregistrerFichier = ctx.simulation ? async () => '' : enregistrerFichierRun
  const lectures = await Promise.all(pdfs.map((p) => lire(p, ctx.version)))
  const runs: AgentRun[] = []

  const base = (mode: AgentMode = ctx.mode): Omit<AgentRun, 'statut' | 'resultat' | 'resume' | 'fichiers' | 'coutUsd'> => ({
    id: nouvelIdRun(),
    slug: BL_ENNOBLISSEUR_SLUG,
    createdAt: new Date().toISOString(),
    source: ctx.source,
    mode,
    retraiteDe: ctx.retraiteDe,
    lancePar: ctx.lancePar ?? null,
    message: ctx.message ?? null,
    version: ctx.version.version,
    model: ctx.version.model,
    dureeMs: 0,
  })

  // A PDF that could not be read at all is a run of its own.
  for (const l of lectures.filter((x) => x.erreur)) {
    const b = base()
    const resultat: ResultatBl = { profil: l.profil?.cle ?? null, typeDocument: l.type ?? null, pages: [{ nom: l.nom, ocr: l.ocr ?? null, erreur: l.erreur ?? null }], extraction: null, resolution: null, controles: [], ecriture: null }
    runs.push({
      ...b,
      fichiers: [{ nom: l.nom, fichier: await enregistrerFichier(b.id, 0, l.contenu), taille: l.contenu.length }],
      statut: 'erreur',
      erreur: l.erreur,
      resultat: resultat as unknown as Record<string, unknown>,
      resume: `Lecture impossible : ${l.nom}`,
      coutUsd: l.coutUsd,
      dureeMs: Date.now() - t0,
    })
  }

  const lues = lectures.filter((l) => l.extraction)
  // Nothing but documents that are no delivery note (palettes, our own avis
  // sent back, a plan de charge…): one quiet run, the files kept so a
  // misrecognised BL can still be looked at and « Retraiter ».
  const autres = lectures.filter((l) => !l.erreur && !l.extraction)
  if (lues.length === 0 && autres.length > 0) {
    const b = base()
    const fichiers = []
    for (let i = 0; i < autres.length; i++) {
      fichiers.push({ nom: autres[i].nom, fichier: await enregistrerFichier(b.id, i, autres[i].contenu), taille: autres[i].contenu.length })
    }
    const resultat: ResultatBl = {
      profil: null, typeDocument: null,
      pages: autres.map((l) => ({ nom: l.nom, ocr: l.ocr ?? null, erreur: null })),
      extraction: null, resolution: null, controles: [], ecriture: null,
    }
    runs.push({
      ...b, fichiers, statut: 'ignore', resultat: resultat as unknown as Record<string, unknown>,
      resume: `Pas un BL d’ennoblisseur : ${autres.map((l) => l.nom).join(', ')}`,
      coutUsd: autres.reduce((s, l) => s + l.coutUsd, 0), dureeMs: Date.now() - t0,
    })
  }

  // Pages of one document (cleDocument(): same dyer, kind, lot and bordereau).
  const cle = (e: BlExtraction, i: number) => cleDocument(lues[i].profil!, lues[i].type!, e)
  const extractions = lues.map((l) => l.extraction!)
  const groupes = grouperPages(extractions, cle)
  const fusions = fusionnerPages(extractions, cle)
  for (let g = 0; g < groupes.length; g++) {
    const pages = groupes[g].map((i) => lues[i])
    const profil = pages[0].profil!
    const type = pages[0].type!
    const mode = modeEffectif(ctx.mode, profil)
    const e = fusions[g]
    const b = base(mode)
    const controles = controlerExtraction(e, reglesDe(profil, type))
    const texte = pages.map((p) => p.ocr ?? '').join('\n')
    for (const c of profil.controlesTexte?.(texte) ?? []) controles.push({ ...c, gravite: 'bloquant' })
    // What the dyer wrote about the whole lot (v5): said to the person who
    // receives, and enough for the BL never to be received alone.
    const commentaire = profil.commentaire?.(texte) ?? null
    if (commentaire) controles.push({ code: 'commentaire_entete', gravite: 'avertissement', message: messageCommentaire(profil.nom, commentaire) })
    if (ctx.profilAttendu && ctx.profilAttendu !== profil.cle) {
      controles.push({ code: 'expediteur', gravite: 'avertissement', message: `Document ${profil.nom} reçu d’un contact ${profilDe(ctx.profilAttendu)?.nom ?? ctx.profilAttendu}.` })
    }
    let resolution: Resolution | null = null
    let ecriture: ResultatBl['ecriture'] = null
    let statut: RunStatut
    let erreur: string | undefined
    try {
      // An unreadable order number is not looked up: the pieces say where the BL belongs (v5).
      resolution = await resoudreBl(e, profil, type, { commandeIllisible: controles.some((c) => c.code === 'commande_format') })
      controles.push(...resolution.controles)
      const deja = new Set(resolution?.dejaImportees ?? [])
      if (estBloquant(controles)) statut = 'a_verifier'
      // A TAD combined roll is compared piece by piece (v6, resolution.roules).
      else if (piecesComparees(e.pieces, resolution.roules).every((p) => deja.has(cleDeLigne(p.numero_piece, poidsEcrit(profil, p.poids), p.metrage)))) {
        statut = 'deja_importe'
        // Nothing to import, but the document itself goes on the order when it
        // is not there yet: TAD's BL after its mise à dispo is the shipment to
        // the client — our request carried out (v3, 2026-10-12).
        if (mode === 'actif' && resolution && resolution.gedExistant == null) {
          const gedId = await classerPdf(resolution, pages.map((p) => p.contenu))
          if (gedId != null) ecriture = { gedId, lignesEcrites: 0, ids: [] }
        }
      }
      else if (mode === 'actif') {
        ecriture = await ecrireBl(e, resolution!, pages.map((p) => p.contenu), jourParisYmd(), profil)
        statut = 'ecrit'
        // Autonomie (v5, doctrine §2): every written BL takes its turn in the
        // draw; drawn « alone », it is received by Tricobot only when it raised
        // not a single check. Anything else, or a réception refused, leaves it
        // to a person exactly as in supervisé.
        if (ctx.tirerSeul && !ctx.simulation && await ctx.tirerSeul()) {
          if (!seulPossible(controles, resolution)) ecriture.seulRefuse = 'Un contrôle a été levé sur ce BL : il attend une personne.'
          else {
            try {
              const rouleaux = await receptionnerProposition(resolution.commandeId!, resolution.ligneId!, propositionDuBl(e, profil, resolution.lot), TRICOBOT)
              if (rouleaux > 0) ecriture.seul = { le: new Date().toISOString(), rouleaux }
              else ecriture.seulRefuse = 'Aucun rouleau à réceptionner : ils le sont déjà.'
            } catch (err) {
              ecriture.seulRefuse = err instanceof Error ? err.message : String(err)
              console.error('[bl-ennoblisseur] réception seule refusée, BL laissé à une personne :', ecriture.seulRefuse)
            }
          }
        }
      } else statut = 'simule'
    } catch (err) {
      statut = 'erreur'
      erreur = err instanceof Error ? err.message : String(err)
    }
    const fichiers = []
    for (let i = 0; i < pages.length; i++) {
      fichiers.push({ nom: pages[i].nom, fichier: await enregistrerFichier(b.id, i, pages[i].contenu), taille: pages[i].contenu.length })
    }
    const { controles: _c, ...resolutionSansControles } = resolution ?? ({ controles: [] } as unknown as Resolution)
    const resultat: ResultatBl = {
      profil: profil.cle,
      typeDocument: type,
      pages: pages.map((p) => ({ nom: p.nom, ocr: p.ocr ?? null, erreur: null })),
      extraction: e,
      resolution: resolution ? resolutionSansControles : null,
      controles,
      ecriture,
    }
    runs.push({
      ...b,
      fichiers,
      statut,
      erreur,
      resultat: resultat as unknown as Record<string, unknown>,
      resume: resumer(e, profil, type, statut, ecriture, controles, resolution?.commandeProbable),
      coutUsd: pages.reduce((s, p) => s + p.coutUsd, 0),
      dureeMs: Date.now() - t0,
    })
  }
  if (!ctx.simulation) {
    for (const r of runs) {
      await ajouterRun(r)
      // A BL written or left to a person is a point on its order: the card
      // turns red and Tricobot takes the order over (reception-bl.ts). A lost
      // point must not lose the run: the réception still finds the pre-fill.
      await enregistrerPointBl(r).catch((err) => console.error('[bl-ennoblisseur] point not recorded for run', r.id, err))
    }
  }
  return runs
}

function resumer(e: BlExtraction, profil: ProfilEnnoblisseur, type: TypeDocument, statut: RunStatut, ecriture: ResultatBl['ecriture'], controles: Controle[], commandeProbable?: number): string {
  const num = type === 'mise_a_dispo' ? (e.numero_of ? `OF ${e.numero_of}` : '') : e.numero_bordereau
  const bl = `${profil.nom} · ${LIBELLE_TYPE[type]}${num ? ` ${num}` : ' illisible'}`
  const cmd = e.numero_commande ? ` · commande ${e.numero_commande}` : ''
  const n = `${e.pieces.length} pièce${e.pieces.length > 1 ? 's' : ''}`
  switch (statut) {
    case 'ecrit': {
      const seul = ecriture?.seul ? ` · ${ecriture.seul.rouleaux} rouleau${ecriture.seul.rouleaux > 1 ? 'x' : ''} réceptionné${ecriture.seul.rouleaux > 1 ? 's' : ''} seul` : ''
      return `${bl}${cmd} · ${ecriture?.lignesEcrites ?? 0} pièce(s) enregistrée(s)${seul}`
    }
    case 'simule': return `${bl}${cmd} · ${n} prête(s) à enregistrer (mode essai)`
    case 'deja_importe':
      // TAD's BL after the mise à dispo: the shipment, not a duplicate.
      if (profil.cle === 'tad' && type === 'bl') {
        return `${profil.nom} · Expédition BL ${num}${e.destinataire ? ` vers ${e.destinataire}` : ''}${cmd} · ${n} déjà importée(s) à la mise à dispo${ecriture?.gedId ? ' · BL classé' : ''}`
      }
      return `${bl}${cmd} · déjà importé${ecriture?.gedId ? ' · document classé' : ''}`
    case 'a_verifier': {
      const bloquants = controles.filter((c) => c.gravite === 'bloquant')
      const c = bloquants.find((x) => x.code === 'plusieurs_commandes') ?? bloquants[0]
      // The order its pieces name (v5), said with the reason it was not written.
      return `${bl}${cmd} · ${c?.message ?? 'à vérifier'}${commandeProbable && c?.code !== 'commande_probable' ? ` Commande probable d’après les pièces : ${commandeProbable}.` : ''}`
    }
    default: return `${bl}${cmd} · ${n}`
  }
}

// ── « Échec » ────────────────────────────────────────────

/** What an « échec » does to this run: removes the pieces it wrote for the
 *  réception (the PDF stays). Returns the French line stored on the evaluation
 *  and mutates the run's `resultat.ecriture.retire`, or null when there is
 *  nothing to remove (essai, blocked, already removed). */
export async function retirerEcritures(run: AgentRun): Promise<string | null> {
  const res = run.resultat as unknown as ResultatBl
  const ec = res.ecriture
  if (run.statut !== 'ecrit' || !ec || !res.extraction || !res.resolution || ec.retire) return null
  const n = await retirerPieces(res.extraction, res.resolution, ec)
  ec.retire = { le: new Date().toISOString(), lignes: n }
  return n > 0
    ? `${n} pièce${n > 1 ? 's' : ''} retirée${n > 1 ? 's' : ''} du pré-remplissage de la réception (le PDF reste dans les documents de la commande).`
    : 'Aucune pièce à retirer : elles n’étaient plus dans les données de réception.'
}

// ── Mailbox polling ──────────────────────────────────────

/** The dyers' contacts, re-read at most hourly (a contact added in
 *  Sous-traitants › Gestion is picked up without a restart). */
let contactsCache: { le: number; contacts: Array<{ mail: string; idSousTraitant: number }> } | null = null
async function contacts(): Promise<Array<{ mail: string; idSousTraitant: number }>> {
  if (!contactsCache || Date.now() - contactsCache.le > 3_600_000) contactsCache = { le: Date.now(), contacts: await contactsEnnoblisseurs() }
  return contactsCache.contacts
}

/** Read the new mails of the dyers since the agent started. Returns the runs
 *  made. Nothing while the Triage is in service and hands this agent its mail
 *  (triage/relais.ts); never a mail the Triage already sorted. */
export async function sonderBoite(state: AgentState, version: AgentVersion, lancePar: Auteur | null = null): Promise<AgentRun[]> {
  if (state.mode === 'off' || !state.startedAt) return []
  if ((await relaisTriage()).source === 'triage') return []
  const cs = await contacts()
  const termes = termesExpediteurs(cs.map((c) => c.mail))
  if (termes.length === 0) return []
  const apres = Math.floor(new Date(state.startedAt).getTime() / 1000)
  // Every mail of the dyers: one without a PDF still leaves its run (never read twice).
  const q = `${requeteExpediteurs(termes)} after:${apres}`
  const ids = await listerMessages(BL_ENNOBLISSEUR_BOITE, q, 50)
  const deja = await messagesTraites(BL_ENNOBLISSEUR_SLUG)
  const tries = await triesParTriage()
  const nouveaux = ids.filter((id) => !deja.has(id) && !tries.has(id)).reverse() // oldest first
  const tous: AgentRun[] = []
  for (const id of nouveaux) {
    const m = await lireMessage(BL_ENNOBLISSEUR_BOITE, id)
    tous.push(...(await traiterMessage(m, { mode: state.mode, version, source: 'gmail', lancePar })))
  }
  return tous
}

/** One mail of contact@ through the pipeline: its candidate PDFs, the Gmail
 *  label, the « à vérifier » email. Every mail leaves at least one run (an
 *  « ignoré » one when there is no PDF to read), so it is never read twice.
 *  Called by this agent's own poll and by the Triage (source « triage »). */
export async function traiterMessage(
  m: MessageInfo,
  ctx: { mode: AgentMode; version: AgentVersion; source: RunSource; lancePar: Auteur | null },
): Promise<AgentRun[]> {
  const { mode, version, source, lancePar } = ctx
  const message = { id: m.id, threadId: m.threadId, de: m.de, sujet: m.sujet, date: m.date }
  const state = await lireEtat(BL_ENNOBLISSEUR_SLUG, BL_ENNOBLISSEUR_VERSION_INITIALE)
  const sst = sousTraitantExpediteur(m.de, await contacts())

  // BL: the PDF attachments.
  const bl = effectif(mode, etatCompetence(state, 'bl', 'supervise').mode)
  const pjs = bl === 'off' ? [] : m.piecesJointes.filter(estPieceCandidate)
  if (pjs.length === 0) {
    const run: AgentRun = {
      id: nouvelIdRun(), slug: BL_ENNOBLISSEUR_SLUG, createdAt: new Date().toISOString(), source, mode,
      lancePar, message, fichiers: [], version: version.version, model: version.model, statut: 'ignore',
      // No skill had this mail (competences-flux.ts SANS_COMPETENCE): it is listed with the
      // agent's mails (mails.ts).
      resultat: {},
      resume: `Aucun PDF à lire dans « ${m.sujet} »`,
      coutUsd: 0, dureeMs: 0,
    }
    await ajouterRun(run)
    return [run]
  }
  const pdfs = await Promise.all(pjs.map(async (p) => ({ nom: p.nom, contenu: await lirePieceJointe(BL_ENNOBLISSEUR_BOITE, m.id, p.attachmentId) })))
  const blRuns = await traiterPdfs(pdfs, {
    mode: bl === 'essai' ? 'essai' : mode, version, source, message, lancePar,
    profilAttendu: sst != null ? profilDuSousTraitant(sst)?.cle ?? null : null,
    ...(bl === 'autonomie' ? { tirerSeul: () => tirerCompetence(BL_ENNOBLISSEUR_SLUG, BL_ENNOBLISSEUR_VERSION_INITIALE, 'bl', 'supervise') } : {}),
  })
  await etiqueter(m.id, blRuns)
  await prevenir(blRuns)
  return blRuns
}

/** A skill's mode under the agent's: an agent in essai runs every skill in
 *  essai at most, an agent off runs nothing. */
const effectif = modePlafonne

/** Label the mail, from its « actif » runs only: « traité » when every
 *  document was written or already there, « à vérifier » otherwise. A mail
 *  with no delivery document, or read in essai, keeps no label. Best effort. */
async function etiqueter(messageId: string, runs: AgentRun[]): Promise<void> {
  const actifs = runs.filter((r) => r.mode === 'actif' && r.statut !== 'ignore')
  if (actifs.length === 0) return
  try {
    const ok = actifs.every((r) => r.statut === 'ecrit' || r.statut === 'deja_importe')
    const label = await assurerLibelle(BL_ENNOBLISSEUR_BOITE, ok ? LIBELLE_TRAITE : LIBELLE_A_VERIFIER)
    await ajouterLibelle(BL_ENNOBLISSEUR_BOITE, messageId, label)
  } catch (err) {
    console.error(`[agents] ${BL_ENNOBLISSEUR_SLUG}: label failed for ${messageId}:`, err)
  }
}

/** A pilot checked an « à vérifier » run: the mail moves to « traité ». Best effort. */
export async function etiqueterVerifie(messageId: string): Promise<void> {
  try {
    await ajouterLibelle(BL_ENNOBLISSEUR_BOITE, messageId, await assurerLibelle(BL_ENNOBLISSEUR_BOITE, LIBELLE_TRAITE))
    await retirerLibelle(BL_ENNOBLISSEUR_BOITE, messageId, await assurerLibelle(BL_ENNOBLISSEUR_BOITE, LIBELLE_A_VERIFIER))
  } catch (err) {
    console.error(`[agents] ${BL_ENNOBLISSEUR_SLUG}: relabel failed for ${messageId}:`, err)
  }
}

/** A written run that still asks for a gesture: rolls received with other
 *  figures than the BL (v4), which only a person can correct in the stock. */
const aCorrigerEnStock = (r: AgentRun) =>
  ((r.resultat as unknown as Partial<ResultatBl>).controles ?? []).some((c) => c.code === 'recu_autres_valeurs')

/** Mail the subscribers of notif_agent_bl about the runs a human must look at. */
export async function prevenir(runs: AgentRun[]): Promise<void> {
  const aVoir = runs.filter((r) => r.statut === 'a_verifier' || r.statut === 'erreur' || aCorrigerEnStock(r))
  if (!aVoir.length) return
  // Agents IA lives in the Console Administration since 2026-10-27.
  const base = process.env.ADMIN_BASE_URL?.trim() || 'https://admin.intra.etsmalterre.com'
  for (const r of aVoir) {
    const res = r.resultat as unknown as ResultatBl
    const profil = profilDe(res.profil)
    const bloque = r.statut === 'a_verifier' || r.statut === 'erreur'
    await notify('notif_agent_bl', {
      subject: `Flux Ennoblisseur — BL à vérifier${profil ? ` — ${profil.nom}` : ''}${res.extraction?.numero_bordereau ? ` ${res.extraction.numero_bordereau}` : ''}`,
      content: {
        title: r.statut === 'erreur' ? 'Flux Ennoblisseur : BL en erreur de lecture' : 'Flux Ennoblisseur : BL à vérifier',
        tone: 'alert',
        intro: bloque
          ? 'L’agent « Flux Ennoblisseur » n’a rien enregistré pour ce bordereau : une vérification est nécessaire avant la réception.'
          : 'Ce bordereau change des pièces déjà réceptionnées : le stock est à corriger.',
        rows: [
          { label: 'Ennoblisseur', value: profil?.nom ?? '—' },
          { label: 'Bordereau', value: res.extraction?.numero_bordereau || '—' },
          { label: 'Commande', value: res.extraction?.numero_commande || '—' },
          { label: 'Mail', value: r.message ? `${r.message.sujet} (${r.message.de})` : '—' },
          { label: 'Motif', value: r.erreur ?? res.controles?.filter((c) => (bloque ? c.gravite === 'bloquant' : c.code === 'recu_autres_valeurs')).map((c) => c.message).join(' ') ?? '—' },
        ],
        callout: `Voir l’exécution dans la console Administration : ${base}/agents/etm?agent=${BL_ENNOBLISSEUR_SLUG}&run=${r.id}`,
      },
    })
  }
}

// ── Tricobot feedback at réception ───────────────────────

const lotNormal = (l: string) => l.toUpperCase().replace(/\s+/g, '')

/** The run that wrote the pre-filled pieces of this lot on this order line —
 *  the latest written one (a corrected BL re-read writes again). Its
 *  feedback is given when the rolls are received (routes/tricobot.ts). */
export async function runDuLot(ligneId: number, lot: string): Promise<AgentRun | null> {
  const cible = lotNormal(lot)
  const runs = await lireRuns(BL_ENNOBLISSEUR_SLUG)
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i]
    const res = r.resultat as unknown as Partial<ResultatBl>
    if (r.statut === 'ecrit' && res.resolution?.ligneId === ligneId && lotNormal(res.resolution.lot ?? '') === cible) return r
  }
  return null
}
