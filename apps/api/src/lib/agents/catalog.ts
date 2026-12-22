// « Agents IA » — the catalog. An agent is code (what it reads, how it
// decides, what it writes) plus a stored state (mode, prompt versions — see
// store.ts). Adding an agent = one entry here + its pipeline module.

import { isChatModel } from '../mistral.js'
import { PROFILS, PROMPTS_PAR_ENNOBLISSEUR } from './bl-profils.js'
import {
  BL_ENNOBLISSEUR_BOITE,
  BL_ENNOBLISSEUR_SLUG,
  BL_ENNOBLISSEUR_VERSION_INITIALE,
  BL_ENNOBLISSEUR_PROMPT_LIVRE,
  retirerEcritures as retirerBlEnnoblisseur,
  sonderBoite as sonderBlEnnoblisseur,
  traiterPdfs as traiterBlEnnoblisseur,
} from './bl-ennoblisseur.js'
import {
  SUPERVISEUR_BOITES,
  SUPERVISEUR_HEURE,
  SUPERVISEUR_JOURS,
  SUPERVISEUR_SLUG,
  SUPERVISEUR_VERSION_INITIALE,
  SUPERVISEUR_PROMPT_LIVRE,
  executer as executerSuperviseur,
} from './superviseur/superviseur.js'
import { CONTROLES } from './superviseur/controles/index.js'
import { resultatTriage, sonderBoite as sonderTriage, TRIAGE_PROMPT_LIVRE, TRIAGE_VERSION_INITIALE, versionInitialeBoite, versionLivreeBoite } from './triage/agent.js'
import {
  ACHATS_NOM, ACHATS_SLUG, ACHATS_VERSION_INITIALE, COMPETENCE_SUIVI, pointsAchats, pointsDuRun as pointsDuRunAchat, referenceAchat, resultatAchat,
  sonder as sonderAchats, bilanObservationAchats } from './achats/agent.js'
import { ACHATS_TRIAGES, COMPETENCE_SUIVI_NOM, boiteSuivie } from './achats/constantes.js'
import { TRIAGES, TRIAGE_SLUG, transmet, transmetA, type BoiteTriage } from './triage/constantes.js'
import { CATEGORIES, triageCorrige } from './triage/categories.js'
import { DESTINATAIRES } from './triage/transmission.js'
import {
  FACTURES_SST_BOITE,
  FACTURES_SST_SLUG,
  FACTURES_SST_VERSION_INITIALE,
  sonderBoite as sonderFacturesSst,
  titreRunFacture,
  traiterPdfs as traiterFacturesSst,
  OPTION_CONFIRMATION,
} from './factures-sst/agent.js'
import { FOURNISSEURS } from './factures-sst/extraction.js'
import { bilanFacture, pointsFacture, scoreFactures } from './factures-sst/points.js'
import { bilanRun, scorePoints, type BilanPoints, type ScorePoints } from './superviseur/score.js'
import type { ResultatSuperviseur } from './superviseur/superviseur.js'
import type { AgentMode, AgentRun, AgentState, AgentVersion, Auteur, VersionInitiale } from './store.js'
import type { Contexte } from './bl-ennoblisseur.js'
import { deLApp, type AppIa } from './app-scope.js'
import { COMPETENCES_FLUX, type CompetenceDef } from './flux-ennoblisseur/competences-flux.js'
import {
  COMPETENCE_VERIFICATION,
  FACTURES_TRANSPORT_NOM,
  FACTURES_TRANSPORT_SLUG,
  FACTURES_TRANSPORT_PROMPT_LIVRE,
  FACTURES_TRANSPORT_VERSION_INITIALE,
  PROMPTS_FACTURES_TRANSPORT,
  resultatFactureTransport,
  sonder as sonderFacturesTransport,
} from './factures-transport/agent.js'
import { pointsFactures } from './factures-transport/points.js'
import {
  LECTURE_FACTURES_NOM, LECTURE_FACTURES_SLUG, LECTURE_FACTURES_VERSION_INITIALE, relireSansEcrire, resultatLectureFacture,
  sonder as sonderLectureFactures,
} from './lecture-factures/agent.js'
import { nouvelIdRun } from './store.js'
import {
  PLANNING_ATELIER_SLUG,
  PLANNING_ATELIER_VERSION_INITIALE,
  PLANNING_ATELIER_PROMPT_LIVRE,
  resultatPlanning,
  sonder as sonderPlanningAtelier,
} from './planning-atelier/agent.js'

/** What starts an agent: a mailbox poll every N ms, or on given days at an
 *  hour (Paris) — or at several hours, one run per hour listed. */
export type Declenchement =
  | { type: 'releve'; intervalleMs: number }
  | { type: 'quotidien'; heure: number | readonly number[]; /** ISO weekdays, 1 = Monday. */ jours: readonly number[] }
  /** Started by a person from a screen (Planning atelier: « Faire le planning »),
   *  never by the timer nor « Lancer maintenant ». `ecran` names the screen. */
  | { type: 'ecran'; ecran: string }
  /** Handed its mails by the Triage of a mailbox (triage/transmission.ts), one by one as
   *  they are sorted: never the timer nor « Relever maintenant » (Achats › Divers). */
  | { type: 'triage' }

export interface AgentDef {
  slug: string
  /** The app whose « Agents IA » menu shows it (lib/agents/app-scope.ts), or several: one shared agent. Absent = ETM. */
  app?: AppIa | readonly AppIa[]
  nom: string
  /** The agent whose group shows this one, as one more of its agents (Vincent 2026-11-11:
   *  « Factures » under « Flux Ennoblisseur », beside its skills), or a FOLDER
   *  (`DOSSIERS`, Vincent 2026-12-11: « Triage », its agents equal, one per
   *  mailbox). Presentation only: its state, runs, prompt, mode and score stay
   *  its own. Its `nom` is then read under the group's (« Flux Ennoblisseur ›
   *  Factures », « Triage › isabelle@etsmalterre.com »). */
  groupe?: string
  /** What one of its runs read, in a few words (« Facture FA2865 »), for the group's mails list. */
  titreRun?(run: AgentRun): string
  description: string
  declenchement: Declenchement
  /** What triggers it, shown in the « Fonctionnement » tab. */
  declencheur: string
  /** What it writes, shown in the « Fonctionnement » tab. */
  ecritures: string[]
  /** When it holds back, shown in the « Fonctionnement » tab. */
  abstention: string
  /** What each score means for this agent, shown beside the three buttons —
   *  of the run dialog, or of each point when `pointsEvaluables`. Every score
   *  is the same (store.ts `Note`, binary since 2026-10-02): réussite = nobody
   *  had anything to say, échec = a person corrected it, with why. Formerly
   *  échec need one. */
  evaluation: {
    reussite: string
    echec: string
    /** The scoring guide opened beside the buttons: the one question that
     *  decides, then per score a concrete example from this agent's work. */
    guide: {
      question: string
      exemples: Record<'reussite' | 'echec', string>
      /** Edge cases people get wrong, one line each. */
      remarques: string[]
    }
    /** An échec removes what the run wrote (kept for the user
     *  to correct). Returns the French line stored on the evaluation, or null
     *  when there was nothing to remove. Absent = an échec removes nothing. */
    retirer?(run: AgentRun): Promise<string | null>
  }
  /** What is scored is each point of a run, never the run (Superviseur: the
   *  points of its report; Factures: the lines of the invoice) — PUT
   *  /runs/:id/evaluation answers 409. Requires `points`. */
  pointsEvaluables: boolean
  /** The points of a run, how one run's points stand, and a version's score. */
  points?: {
    duRun(run: AgentRun): Array<{ cle: string; titre: string }>
    bilan(run: AgentRun): BilanPoints | null
    score(runs: AgentRun[]): ScorePoints
  }
  /** One line per mode the agent offers, for the status footer menu. An agent
   *  whose « essai » would change nothing (Superviseur: it writes nothing)
   *  leaves it out. */
  modes: Partial<Record<AgentMode, string>>
  versionInitiale: VersionInitiale
  /** A version shipped with the code (the result of reading the « Retours »,
   *  or a behaviour change in the code). Offered in the Prompt tab until a
   *  stored version carries it — same prompt AND note, `estPublie()`: a new
   *  version may keep the prompt — publishing stays a person's decision: a
   *  version's score starts at 0. */
  promptLivre?: VersionInitiale
  /** Chat models a version may use. */
  modeles: readonly string[]
  /** The prompts of one version when the agent reads with several, routed by code (the BL: one
   *  per dyer). The Prompt tab shows one sub-tab each; they share the version number, and
   *  changing one publishes a new version of them all (Vincent 2026-11-11). `defaut`: the
   *  prompt shipped with the code, for a version that stores none under that key; null = the
   *  version's own `prompt` (one entry only, the first). Absent = one prompt. */
  promptsSpecialises?: ReadonlyArray<{ cle: string; nom: string; defaut: string | null }>
  /** One run now (scheduler tick, or « Relever / Lancer maintenant » when `par` is set). */
  sonder(state: AgentState, version: AgentVersion, par: Auteur | null): Promise<AgentRun[]>
  /** Run PDFs through the pipeline outside the mailbox (manual test, retraitement) — agents that read PDFs only. */
  traiter?(pdfs: Array<{ nom: string; contenu: Buffer }>, ctx: Contexte): Promise<AgentRun[]>
  /** Switches a pilot sets in Agents IA (configuration, never a score). */
  options?: ReadonlyArray<{ cle: string; libelle: string; description: string; defaut: boolean }>
  /** The checks it runs, listed in the « Fonctionnement » tab (Superviseur). */
  controles?: ReadonlyArray<{ id: string; libelle: string; description: string }>
  /** Correct by default (Triage): a run nobody corrected counts as a réussite
   *  in the stats — nobody confirms a triage, a person only corrects one. */
  confianceParDefaut?: boolean
  /** Extra fields of a run for the Exécutions list (routes/agents-ia.ts `allege`). */
  ligne?(run: AgentRun): Record<string, unknown>
  /** Its skills, each with its own mode and measures (competences.ts,
   *  claude_doc/agents_autonomie.md). Absent = one skill, the agent itself. */
  competences?: readonly CompetenceDef[]
}

const MODELES_MISTRAL = ['mistral-small-latest', 'mistral-medium-latest', 'mistral-large-latest', 'ministral-8b-latest'].filter(isChatModel)

/** Agents IA's folders: a group that is no agent (Vincent 2026-12-11) — no
 *  prompt, mode nor score, only a name over its agents (`groupe` = its `cle`).
 *  A `cle` never collides with an agent's slug. */
export interface DossierDef {
  cle: string
  nom: string
  description: string
  /** Absent = ETM. */
  app?: AppIa
}

export const DOSSIER_TRIAGE = 'dossier-triage'

export const DOSSIERS: readonly DossierDef[] = [
  {
    cle: DOSSIER_TRIAGE,
    nom: 'Triage',
    description: 'Un agent par boîte mail, chacun avec ses exécutions, ses versions, son prompt, son mode et son score ; les mêmes catégories au départ.',
  },
]

export function dossierDef(cle: string, app?: AppIa): DossierDef | undefined {
  return DOSSIERS.find((d) => d.cle === cle && (!app || (d.app ?? 'etm') === app))
}

export function dossiersDe(app: AppIa): DossierDef[] {
  return DOSSIERS.filter((d) => (d.app ?? 'etm') === app)
}

/** « Le contenu … est réservé à … » of a confidential mailbox, '' otherwise. */
function lecteursTexte(t: BoiteTriage): string {
  return t.lecteurs ? ` Le contenu des mails (fil, pièces jointes, extrait, raison du modèle) et la correction du tri sont réservés à ${t.lecteurs.join(' et ')} ; les autres voient la date, l’expéditeur, l’objet et les catégories.` : ''
}

/** One Triage per mailbox (constantes.ts `TRIAGES`): the same agent, its texts
 *  saying what this mailbox's does. contact@ is the head (`tete`): it feeds the
 *  dyers' agents and Transport, who wait for it. Another mailbox hands to the
 *  agents of its own `cibles` (isabelle@: Achats › Divers), or only sorts. */
function agentTriage(t: BoiteTriage): AgentDef {
  const tete = t.slug === TRIAGE_SLUG
  /** « Achat → Achats › Divers »: what this mailbox hands, and to whom. */
  const transmis = CATEGORIES.filter((c) => transmetA(t, c.cible)).map((c) => `${c.libelle} → ${DESTINATAIRES[c.cible!]?.nom ?? c.cible}`)
  const versAgents = [...new Set(CATEGORIES.filter((c) => transmetA(t, c.cible)).map((c) => DESTINATAIRES[c.cible!]?.nom ?? c.cible!))].join(', ')
  return {
    slug: t.slug,
    // Named by its mailbox, in the folder « Triage » (Vincent 2026-12-11).
    nom: t.boite,
    groupe: DOSSIER_TRIAGE,
    description: tete
      ? `L’agent de tête de la boîte ${t.boite} : chaque mail reçu prend une ou plusieurs catégories (BL ennoblisseur, facture sous-traitant, commande client, qualité, transport…) et part vers l’agent qui le traite — les BL, les échanges et les factures des ennoblisseurs vers Flux Ennoblisseur (les factures à son agent Factures). Son tri est tenu pour juste tant que personne ne le corrige.`
      : `Trie les mails reçus dans la boîte ${t.boite} : chaque mail prend une ou plusieurs catégories (les mêmes que le Triage de ${TRIAGES[0].boite}). ${transmet(t) ? `Il transmet à leur agent les mails de ${transmis.length > 1 ? 'ces catégories' : 'cette catégorie'} : ${transmis.join(', ')}. Rien d’autre ne part vers un agent : un BL ou une facture reçus ici sont seulement triés.` : 'Il ne transmet rien aux autres agents.'} Son tri est tenu pour juste tant que personne ne le corrige.${lecteursTexte(t)}`,
    declenchement: { type: 'releve', intervalleMs: 60_000 },
    declencheur: `Relève chaque minute la boîte ${t.boite} : tous les mails reçus (jamais ceux qu’elle envoie), depuis sa mise en route et au plus les 7 derniers jours, du plus ancien au plus récent. L’expéditeur est reconnu dans les contacts d’ETM (clients, sous-traitants, fournisseurs, transporteurs, prospects) ; le modèle lit l’objet, le corps, les noms des pièces jointes et les deux messages précédents du fil.`,
    ecritures: tete ? [
      `Les catégories du mail (et l’ennoblisseur, le client ou le transporteur reconnu), gardées dans l’exécution. Rien dans Gmail : seul un agent qui a réellement traité un mail y pose un libellé « Tricobot/… ».`,
      `Le mail transmis à l’agent de sa catégorie (${transmis.join(', ')}), quand cet agent est en service. Cet agent lit et enregistre selon son propre mode. Tant que le Triage est en service, ces agents ne relèvent plus la boîte eux-mêmes ; ils la relèvent de nouveau s’il est à l’arrêt, en essai ou en panne (aucun relevé réussi depuis 15 min, ou ses 3 derniers tris en échec). Sauf ${FACTURES_TRANSPORT_NOM} (Expe), qui ne relève jamais de boîte : sans le Triage, les factures des transporteurs restent dans contact@. Il ne reçoit que les mails d’un transporteur d’Expe.`,
    ] : [
      `Les catégories du mail (et l’ennoblisseur, le client ou le transporteur reconnu), gardées dans l’exécution. Rien dans Gmail : seul un agent qui a réellement traité un mail y pose un libellé « Tricobot/… ».`,
      transmet(t)
        ? `Le mail transmis à l’agent de sa catégorie (${transmis.join(', ')}), aussitôt trié, quand cet agent est en service : il le lit selon son propre mode${boiteSuivie(t.boite) ? ' (la catégorie Achat existe à partir de la v4 du prompt)' : ''}. Les autres catégories ne partent vers aucun agent (BL, factures, transport : ces agents lisent ${TRIAGES[0].boite}). Le Triage n’archive aucun mail.`
        : `Rien d’autre : aucun mail n’est transmis aux agents (BL, factures, transport), aucun n’est archivé.`,
    ],
    abstention: !transmet(t)
      ? `En essai, il trie et garde l’exécution. Un mail dont le tri échoue (Gmail ou Mistral indisponible) est retenté aux relevés suivants, 3 fois au plus. Corriger les catégories d’un mail ne change que son tri.`
      : !tete
      ? `En essai, il trie et garde l’exécution, sans transmission. Un mail dont le tri échoue (Gmail ou Mistral indisponible) est retenté aux relevés suivants, 3 fois au plus ; une transmission en erreur aussi, pendant 3 jours. Corriger les catégories d’un mail le transmet à l’agent d’une nouvelle catégorie parmi celles qu’il transmet (${transmis.join(', ')}), sauf un mail de plus de 7 jours. Ce que l’agent a déjà fait pour une catégorie retirée n’est pas défait.`
      : 'En essai, il trie et garde l’exécution, sans transmission. Un mail dont le tri échoue (Gmail ou Mistral indisponible) est retenté aux relevés suivants, 3 fois au plus ; une transmission en erreur aussi, pendant 3 jours. Corriger les catégories d’un mail (Exécutions) le transmet à l’agent d’une nouvelle catégorie (un mail de plus de 7 jours n’est plus transmis : seules ses catégories changent) — ce qu’un agent a déjà fait pour une catégorie retirée n’est pas défait.',
    evaluation: {
      reussite: 'Juste par défaut : personne n’a corrigé ses catégories.',
      echec: 'Corrigé : une personne a changé les catégories du mail dans Exécutions, en disant pourquoi.',
      guide: {
        question: tete ? 'Est-ce que ce mail serait arrivé au bon service, au bon agent ? Oui → rien à faire (réussite). Non → « Corriger le tri », en disant pourquoi (échec).' : 'Est-ce que ce mail a la bonne catégorie ? Oui → rien à faire (réussite). Non → « Corriger le tri », en disant pourquoi (échec).',
        exemples: {
          reussite: tete ? '« BL métrages 109235 » de MATEL → BL ennoblisseur (MATEL), transmis à Flux Ennoblisseur.' : '« Commande 4512 » du Slip Français → Commande client.',
          echec: 'Une demande de certificat Oeko-Tex classée « Suivi client » au lieu de « Qualité ».',
        },
        remarques: [
          'Le tri se corrige ici, dans Exécutions — c’est là que se fait son travail.',
          'Revenir aux catégories qu’il avait choisies retire la correction.',
          'La sous-catégorie (l’ennoblisseur, le client) ne se corrige pas : elle vient de l’expéditeur et du PDF — corrigez la fiche contact si elle est fausse.',
        ],
      },
    },
    pointsEvaluables: false,
    confianceParDefaut: true,
    modes: {
      off: 'Ne lit pas la boîte mail.',
      essai: 'Trie les mails, sans rien transmettre.',
      actif: tete ? 'Trie et transmet aux agents.' : transmet(t) ? `Trie et transmet à ${versAgents}.` : 'Trie, sans rien transmettre.',
    },
    // contact@ keeps its history; another mailbox starts from contact@'s v3.
    versionInitiale: tete ? TRIAGE_VERSION_INITIALE : versionInitialeBoite(t.boite),
    // A mailbox whose purchases are followed gets v4 (the category « Achat ») to publish.
    promptLivre: tete ? TRIAGE_PROMPT_LIVRE : boiteSuivie(t.boite) ? versionLivreeBoite(t.boite) : undefined,
    modeles: MODELES_MISTRAL,
    sonder: (state, version, par) => sonderTriage(state, version, par, t),
    ligne: (run) => {
      const res = resultatTriage(run)
      return {
        categories: res.categories ?? [],
        sousCategories: res.sousCategories ?? {},
        expediteur: res.expediteur ?? null,
        // A correction stands (a withdrawn one leaves the history, not the score).
        corrige: triageCorrige(run),
        transmissions: (res.transmissions ?? []).map((t) => ({ agent: t.agent, nom: t.nom, statut: t.statut, runs: t.runs.map((r) => r.id) })),
        extrait: res.extrait ?? '',
      }
    },
}
}

export const AGENTS: readonly AgentDef[] = [
  ...TRIAGES.map(agentTriage),
  {
    slug: BL_ENNOBLISSEUR_SLUG,
    nom: 'Flux Ennoblisseur',
    description:
      `Traite les mails des ennoblisseurs (${PROFILS.map((p) => p.nom).join(', ')}), compétence par compétence, chacune avec son mode (supervisé, autonomie X %) et ses mesures (fiabilité, autonomie, discernement). BL : lit les bordereaux de livraison et prépare la réception : chaque pièce (métrage, observations, et le poids pour MATEL) est enregistrée pour pré-remplir le dialogue de réception de Sous-traitants › Commandes, et le PDF est classé dans les documents de la commande. Les autres pièces jointes de ces expéditeurs (palettes, plans de charge, factures, nos propres documents renvoyés) sont écartées sans alerte.`,
    declenchement: { type: 'releve', intervalleMs: 2 * 60_000 },
    declencheur: `Relève toutes les 2 minutes la boîte ${BL_ENNOBLISSEUR_BOITE} : mails venant des contacts de ${PROFILS.map((p) => p.nom).join(', ')} (Sous-traitants › Gestion › Contacts — une nouvelle adresse du même domaine est prise d’office). C’est le texte du PDF qui décide s’il s’agit d’un BL. Tant que le Triage est en service, il ne relève pas la boîte : il traite les mails que le Triage lui transmet (relevé de secours si le Triage est en panne).${((essai) => (essai.length ? ` ${essai.join(' et ')} : en essai quel que soit le mode de l’agent, le temps de valider leur lecture.` : ''))(PROFILS.filter((p) => p.modeMax === 'essai').map((p) => p.nom))}`,
    ecritures: [
      'Le PDF dans les documents de la commande sous-traitant (type « BL retour ennoblisseur »), nommé comme le lot (un 2e bordereau du même lot MATEL prend sa lettre : MA109269B). Un document dont toutes les pièces sont déjà importées est seulement classé — c’est le cas du BL TAD qui suit la mise à dispo : la preuve de l’expédition au client.',
      'Une ligne par pièce dans les données de réception (table data_bl_tricotbot). Lot : « MA » + n° de BL (MATEL), « BON » + n° de BL (Bontemps), « TA » + n° d’OF (TAD, mise à dispo comme BL). Poids : celui du BL pour MATEL, aucun pour les autres (Malterre pèse).',
      'Un libellé Gmail « Tricobot/BL traité » ou « Tricobot/BL à vérifier » sur le mail (mode actif seulement).',
    ],
    abstention:
      'Rien n’est enregistré si un contrôle bloque : numéro de commande, de bordereau ou d’OF illisible, commande inconnue ou chez un autre ennoblisseur, pièce introuvable (avec le numéro probable quand un seul écru de la commande est à un caractère près), affectée à aucune commande ou à une autre commande (nommée — « BL probablement mal numéroté » quand toutes les pièces y sont), BL commun à plusieurs commandes (« 9040+9045 » : quelle pièce va sur quelle commande, réception à la main), somme des poids ou des métrages différente des totaux imprimés. L’exécution passe alors « à vérifier » et les abonnés à la notification « Flux Ennoblisseur — BL à vérifier » reçoivent un email (Paramètres › Utilisateurs › Notifications).',
    evaluation: {
      reussite: 'Gardé tel quel : les pièces pré-remplies sont bonnes, rien n’a été retouché à la réception.',
      echec: 'Tout jeté : inutilisable (mauvaise commande, pièces inventées ou manquantes en nombre). Les pièces pré-remplies sont retirées de la réception ; le PDF reste dans les documents de la commande.',
      guide: {
        question: 'Est-ce que je garde ce qu’il a écrit tel quel ? Oui → réussite. J’ai dû corriger quoi que ce soit → échec, en disant quoi.',
        exemples: {
          reussite: '12 pièces lues, poids et métrages identiques au BL papier.',
          echec: 'Le BL a été rattaché à la mauvaise commande.',
        },
        remarques: ['Une seule valeur corrigée suffit pour un échec : dites laquelle dans le commentaire.'],
      },
      retirer: retirerBlEnnoblisseur,
    },
    pointsEvaluables: false,
    modes: { off: 'Ne lit pas la boîte mail.', essai: 'Lit et analyse, n’enregistre rien.', actif: 'Lit, analyse et enregistre.' },
    versionInitiale: BL_ENNOBLISSEUR_VERSION_INITIALE,
    promptLivre: BL_ENNOBLISSEUR_PROMPT_LIVRE,
    modeles: MODELES_MISTRAL,
    promptsSpecialises: PROMPTS_PAR_ENNOBLISSEUR,
    sonder: sonderBlEnnoblisseur,
    traiter: traiterBlEnnoblisseur,
    competences: COMPETENCES_FLUX,
  },
  {
    slug: FACTURES_SST_SLUG,
    // One of the agents of « Flux Ennoblisseur » (Vincent 2026-11-11, ex « Factures Ennoblisseur », slug kept).
    nom: 'Factures',
    groupe: BL_ENNOBLISSEUR_SLUG,
    titreRun: titreRunFacture,
    description:
      'Contrôle les factures des ennoblisseurs comme le faisait Pierre-Emmanuel avec « Lire facture » dans l’ancien Suivi lots : pour chaque lot facturé, le poids envoyé, le rendement et les traitements qui donnent le prix, comparés au tarif ETM du sous-traitant. La facture est enregistrée une seule fois dans Sous-traitants › Factures et rattachée à chaque commande qu’elle facture. Seules les factures avec un écart demandent une intervention.',
    declenchement: { type: 'releve', intervalleMs: 5 * 60_000 },
    declencheur: `Relève toutes les 5 minutes la boîte ${FACTURES_SST_BOITE} : mails des contacts des ennoblisseurs (les mêmes que pour les BL) dont une pièce jointe ressemble à une facture. C’est le texte du PDF qui décide s’il s’agit d’une facture de ${FOURNISSEURS.map((f) => f.nom).join(', ')}. Tant que le Triage est en service, il ne relève pas la boîte : il traite les mails que le Triage lui transmet (relevé de secours si le Triage est en panne).`,
    ecritures: [
      'La facture et son PDF dans Sous-traitants › Factures, une ligne par ligne imprimée, chaque lot rattaché à sa ligne de commande sous-traitant (avec le poids ETM, le prix attendu et le verdict).',
      'Le n° de facture sur les lignes de commande facturées, là où il est vide (comme dans l’ancien Suivi lots) — seulement si la lecture est fiable.',
      'Une carte « Factures sous-traitants — écarts » dans le widget Notifications du tableau de bord pour chaque facture à traiter (toutes tant que l’option « Confirmation » est active, sinon celles avec un écart).',
    ],
    abstention:
      'Deux verdicts par ligne. « Conforme » : l’agent avait tout (lot, commande, tarif ETM de la référence, coloris, traitements, rendement, poids des pièces) et c’est juste — ou facturé en dessous. « Écart » sinon : réel (facturé au-dessus du tarif au-delà de 1 % / 2 centimes, poids supérieur aux pièces dans ETM, lot déjà facturé) ou non vérifié (lot introuvable, tarif ETM absent ou incomplet, pièces pas toutes dans ETM). Chaque écart passe par une personne ; un écart non vérifié doit être confirmé ou levé avant de clore. Une lecture incohérente (lignes ≠ total) met toute la facture en écart et ne pointe pas les commandes. Les avoirs envoyés à part ne sont pas traités.',
    // Each LINE of the invoice is scored, never the invoice (points.ts).
    evaluation: {
      reussite: 'Juste : le verdict sur cette ligne est le bon — l’écart est réel, ou la ligne est bien correcte.',
      echec: 'Faux : écart signalé à tort, lot qui existe bien dans ETM, ou écart manqué sur une ligne dite conforme. Dites pourquoi.',
      guide: {
        question: 'Sur cette ligne, est-ce que j’aurais dit la même chose que Tricobot ? Oui → rien à faire (réussite). Non, même en partie → je le corrige ou je clique sur Tricobot, en disant pourquoi (échec).',
        exemples: {
          reussite: 'FA2865, lot 108406 : facturé 5,64 au lieu de 5,00 — MATEL a fait la remise.',
          echec: '« Lot introuvable » alors que le lot est bien dans Suivi lots sous un autre nom.',
        },
        remarques: [
          'La note se donne dans Sous-traitants › Factures en traitant la facture, jamais ici : valider confirme les lignes non touchées (réussite), « C’est conforme » / « Signaler un écart » contredit l’agent (échec), l’icône Tricobot signale une explication fausse (échec).',
          'Un écart « non vérifié » levé (c’est conforme) ne note pas l’agent : il ne pouvait pas savoir ; confirmé, c’est une réussite.',
          'Un écart vrai mais accepté (geste, prix négocié) reste une réussite : l’agent avait raison de le montrer.',
          'Un tarif ETM faux se corrige dans le tarif du sous-traitant ; notez la ligne en échec en le disant, pour qu’on le sache.',
        ],
      },
    },
    pointsEvaluables: true,
    points: { duRun: pointsFacture, bilan: bilanFacture, score: scoreFactures },
    options: [{
      cle: OPTION_CONFIRMATION,
      libelle: 'Confirmation de toutes les factures',
      description: 'Activé : chaque facture, même conforme, arrive « à traiter » dans Sous-traitants › Factures pour qu’une personne la valide — c’est ainsi que l’agent est noté pendant la période de confiance. Désactivé : seules les factures avec un écart, un lot introuvable ou des prix non contrôlés demandent une intervention.',
      defaut: true,
    }],
    modes: { off: 'Ne lit pas la boîte mail.', essai: 'Lit et contrôle, n’enregistre rien.', actif: 'Lit, contrôle, enregistre la facture et signale les écarts.' },
    versionInitiale: FACTURES_SST_VERSION_INITIALE,
    modeles: MODELES_MISTRAL,
    sonder: sonderFacturesSst,
    traiter: traiterFacturesSst,
  },
  {
    slug: SUPERVISEUR_SLUG,
    nom: 'Superviseur',
    description:
      'Contrôle l’activité d’ETS Malterre chaque nuit et après le déjeuner, et met à jour les points à traiter du tableau de bord : les clients ont-ils tous une réponse, les commandes reçues par mail sont-elles saisies dans ETM et justes, un client proche du palier de rouleaux suivant s’est-il vu proposer d’arrondir, chaque commande a-t-elle sa confirmation, reste-t-il des actions en attente (pièces à affecter, ligne en retard à expédier, fil à commander, ennoblissement non lancé, pièces écru faites pour un client restées sans emploi…). Les points se traitent dans le widget Notifications du tableau de bord.',
    declenchement: { type: 'quotidien', heure: SUPERVISEUR_HEURE, jours: SUPERVISEUR_JOURS },
    declencheur: `Chaque jour ouvré à ${SUPERVISEUR_HEURE.map((h) => `${h} h`).join(' et ')}. Lit la base ETM (ETS Malterre uniquement) et les boîtes ${SUPERVISEUR_BOITES.join(', ')}.`,
    ecritures: ['Rien dans la base ni dans les boîtes mail : il lit seulement. Le rapport est l’exécution elle-même.'],
    abstention:
      'Un point déjà signalé reste dans le rapport, marqué « toujours ouvert », jusqu’à ce qu’il soit résolu. Un point jugé en échec (fausse alerte) est écarté des rapports suivants tant qu’il reste identique. Un lancement manuel ne met jamais à jour sa mémoire : le rapport du lendemain reste juste.',
    // Each POINT is scored, never the report (the report is the morning's batch).
    evaluation: {
      reussite: 'Vrai et utile : il fallait bien le traiter (j’ai agi, ou j’aurais dû agir).',
      echec: 'Rien à faire : c’est faux, ou c’est normal. Le point est écarté des prochains rapports tant qu’il reste identique.',
      guide: {
        question: 'Si j’avais ignoré ce point, est-ce que ça aurait posé un problème ? Oui, et il était bien dit → Traité (réussite). Mal dit, ou rien à faire → Fausse alerte ou « pouvait être mieux » (échec).',
        exemples: {
          reussite: '« Commande sans délai » : c’était vrai, je l’ai corrigée.',
          echec: 'Un avis signalé « non facturé » qui est en fait une donation.',
        },
        remarques: [
          'Vrai mais inutile (« je le sais, c’est normal ») = échec, pas réussite : sinon le rapport se remplit de bruit bien noté.',
          'Ce que l’agent a raté ne se note pas sur un point : signalez-le à l’administrateur des agents.',
        ],
      },
    },
    pointsEvaluables: true,
    points: {
      duRun: (run) => {
        const sup = run.resultat as Partial<ResultatSuperviseur>
        return [...(sup.constats ?? []), ...(sup.ecartes ?? []), ...(sup.resolus ?? [])].map((c) => ({ cle: c.cle, titre: c.titre }))
      },
      bilan: bilanRun,
      score: scorePoints,
    },
    modes: {
      off: 'Ne fait aucun contrôle.',
      actif: 'Contrôle chaque nuit et à 13 h, et met à jour les points à traiter.',
    },
    versionInitiale: SUPERVISEUR_VERSION_INITIALE,
    promptLivre: SUPERVISEUR_PROMPT_LIVRE,
    modeles: MODELES_MISTRAL,
    sonder: executerSuperviseur,
    controles: CONTROLES.map((c) => ({ id: c.id, libelle: c.libelle, description: c.description })),
  },
  {
    slug: PLANNING_ATELIER_SLUG,
    app: 'trm',
    nom: 'Planning atelier',
    description:
      'Prépare le planning des bonnetiers d’une semaine quand Isabelle le lui demande depuis Atelier › Planning : il continue le roulement (binômes qui tournent chaque semaine, recomposés toutes les 4 semaines, matin → nuit → après-midi quand il y a une nuit), tient compte des desiderata de la semaine et des consignes données au lancement (équipe de nuit ou pas, journées de 7 h ou de 8 h…). Isabelle corrige la grille puis valide : ce qu’elle a changé, et pourquoi, sert à améliorer ses consignes.',
    declenchement: { type: 'ecran', ecran: 'Atelier › Planning' },
    declencheur:
      'Jamais tout seul : bouton « Faire le planning » d’Atelier › Planning, sur une semaine sans aucun créneau, avec les consignes de la personne. Il lit les bonnetiers de la grille, leurs 8 dernières semaines de planning et les desiderata de la semaine.',
    ecritures: [
      'Les créneaux de la semaine dans le planning des bonnetiers (un par bonnetier et par jour travaillé), visibles et modifiables aussitôt dans la grille.',
      'Son explication et ses points d’attention, affichés au-dessus de la grille jusqu’à la validation.',
    ],
    abstention:
      'Il refuse une semaine qui a déjà un créneau : il ne remplace jamais un planning existant. Un créneau qu’il propose mal (bonnetier inconnu, heure hors du quart d’heure, durée hors 4–10 h, deux créneaux le même jour) est écarté et listé dans l’exécution ; s’il ne reste rien, rien n’est écrit.',
    evaluation: {
      reussite: 'Gardé tel quel : la semaine validée est celle qu’il avait écrite (ou elle n’a jamais été validée).',
      echec: 'Corrigé : Isabelle a changé des créneaux avant de valider, en disant pourquoi. Les changements sont relevés automatiquement.',
      guide: {
        question: 'Est-ce que j’ai dû changer quelque chose à son planning ? Non → « Valider le planning » (réussite). Oui → je corrige dans la grille puis je valide, en disant pourquoi (échec).',
        exemples: {
          reussite: 'S47 : les deux binômes ont bien tourné, le rendez-vous d’Anaïs mardi tombe sur son après-midi libre.',
          echec: 'Il a recomposé les binômes alors qu’ils n’étaient ensemble que depuis 2 semaines.',
        },
        remarques: [
          'La note se donne dans Atelier › Planning en validant la semaine, jamais ici.',
          'Une consigne qu’il ne pouvait pas deviner (une nuit qui reprend) se donne au lancement : si elle manquait, ce n’est pas son erreur, dites-le dans le pourquoi.',
        ],
      },
    },
    pointsEvaluables: false,
    confianceParDefaut: true,
    modes: {
      off: 'Le bouton « Faire le planning » est refusé.',
      actif: 'Prépare et écrit la semaine demandée depuis Atelier › Planning.',
    },
    versionInitiale: PLANNING_ATELIER_VERSION_INITIALE,
    promptLivre: PLANNING_ATELIER_PROMPT_LIVRE,
    modeles: MODELES_MISTRAL,
    sonder: sonderPlanningAtelier,
    ligne: (run) => {
      const r = resultatPlanning(run)
      // The Exécutions table's three columns: week, who launched it, créneaux written.
      return { bordereau: r.numeroSemaine ? `S${r.numeroSemaine}` : null, commande: run.lancePar?.nom ?? null, nbPieces: r.creneaux?.length ?? null }
    },
  },
  {
    slug: FACTURES_TRANSPORT_SLUG,
    app: 'expe',
    nom: FACTURES_TRANSPORT_NOM,
    titreRun: (run) => {
      const r = resultatFactureTransport(run)
      if (r.lue?.numero) return `Facture ${r.lue.numero}`
      return run.statut === 'ignore' ? 'Rien à enregistrer' : 'Facture illisible'
    },
    description:
      'Lit la facture d’un transporteur, reçue sur contact@ (transmise par le Triage) ou ajoutée par Laetitia dans Expe › Transporteurs › Factures, quel que soit le transporteur et la présentation de sa facture : l’en-tête, une ligne par envoi (récépissé, jour, destinataire, département, poids, montant), le gasoil, les contributions et les totaux, et ce qu’il a remarqué en lisant. Depuis la v2, il lit aussi le tarif du transporteur valable au jour de chaque ligne (Expe › Transporteurs › Tarif) : le prix unitaire et la case d’où il le tire. Les contrôles (multiplication, prix attendu, totaux recalculés) sont faits par le code, jamais par le modèle.',
    declenchement: { type: 'ecran', ecran: 'Expe › Transporteurs › Factures' },
    declencheur:
      'Le Triage lui transmet les mails de contact@ qu’il a classés « Facture transport », quand l’expéditeur est un transporteur d’Expe (l’adresse de sa fiche ou d’un de ses contacts) : chaque PDF joint est déposé dans Expe › Transporteurs › Factures comme par « Ajouter une facture ». On peut toujours en ajouter à la main (« Ajouter une facture » ou un PDF déposé). Il ne relève aucune boîte lui-même. Il lit le PDF par OCR puis le modèle en recopie les données.',
    ecritures: [
      'La facture lue dans Expe › Transporteurs › Factures : son en-tête, ses lignes, son pied, et ses remarques dans la carte Tricobot. Reçue par le Triage, le mail d’origine reste dans son exécution.',
      'v2 : sur chaque ligne, le prix unitaire lu dans le tarif et sa case, et au journal de la facture ce qu’il a lu.',
    ],
    abstention:
      'Il recopie ce qui est imprimé, sans rien calculer ni deviner. Une facture qu’il n’a pas pu lire (OCR ou modèle indisponible), ou lue quand l’agent est à l’arrêt, est enregistrée sans lignes : Tricobot le dit et elle se saisit à la main. Une facture sans numéro, sans ligne ou un avoir reste « à vérifier ». Reçu par le Triage, un PDF où il ne lit ni numéro ni ligne (relance, relevé, CGV, ou lecture impossible) ne crée rien dans Expe, une facture déjà là (déposée à la main) non plus, un mail sans PDF n’a rien à lire : son exécution le dit. Un expéditeur qui n’est pas un transporteur d’Expe ne lui est pas transmis.',
    evaluation: {
      reussite: 'Lue juste : la facture a été marquée vérifiée sans que rien de sa lecture soit corrigé.',
      echec: 'Lue faux : avant de la marquer vérifiée, une personne a corrigé l’en-tête, une ligne ou le pied (« Corriger »). Les changements sont relevés automatiquement.',
      guide: {
        question: 'Ai-je dû corriger ce que Tricobot a lu avant de marquer la facture vérifiée ? Non → réussite. Oui → échec, les changements sont relevés.',
        exemples: {
          reussite: 'Mazet 61118041 : 5 envois, gasoil et totaux lus au centime, rien à corriger.',
          echec: 'Il a pris le poids taxé pour le poids réel sur toutes les lignes.',
        },
        remarques: [
          'La note se donne dans Expe en marquant la facture vérifiée, jamais ici.',
          'Rapprocher une ligne d’un transport n’est pas de la lecture : cela ne compte pas.',
          'Un écart de prix avec le tarif n’est pas une erreur de lecture : c’est ce que la facture dit.',
        ],
      },
    },
    pointsEvaluables: false,
    modes: {
      off: 'Les factures ajoutées ne sont pas lues : elles se saisissent à la main. Le Triage ne lui transmet rien : les factures reçues sur contact@ restent dans la boîte.',
      actif: 'Lit chaque facture ajoutée dans Expe › Transporteurs › Factures ou transmise par le Triage depuis contact@.',
    },
    versionInitiale: FACTURES_TRANSPORT_VERSION_INITIALE,
    // v2 (2026-12-10): the tariff read too, its prompt a second one of the version.
    promptLivre: FACTURES_TRANSPORT_PROMPT_LIVRE,
    promptsSpecialises: PROMPTS_FACTURES_TRANSPORT,
    modeles: MODELES_MISTRAL,
    sonder: sonderFacturesTransport,
    // One skill (Vincent 2026-12-11, claude_doc/agents_autonomie.md): what he
    // does after reading, match and check, supervised then autonomous. Its
    // switch is the agent's: « off » = invoices stored unread, to type.
    competences: [{
      cle: COMPETENCE_VERIFICATION,
      // Named « Facturation » on 2026-12-11 (Vincent: carrier billing in general,
      // the tariffs will come here); its key stays `verification`.
      nom: 'Facturation',
      description: 'Rapproche chaque ligne d’une facture lue de son transport et la vérifie au tarif. En supervisé, chaque facture attend « Valider la vérification de Tricobot » dans Expe › Transporteurs › Factures ; quand il ne l’aurait pas validée seul, il dit pourquoi et demande s’il a bien fait. En autonome, une facture tirée au sort dont il est sûr (tout rapproché par le récépissé, tout conforme, le pied juste, aucune remarque) passe conforme seule.',
      modes: ['off', 'supervise', 'autonomie'],
      defaut: 'supervise',
      points: (runs, _slug, v) => pointsFactures(runs, v),
    }],
    ligne: (run) => {
      const r = resultatFactureTransport(run)
      // The Exécutions table's three columns: invoice, who added it, lines read.
      return { bordereau: r.lue?.numero || null, commande: run.lancePar?.nom ?? null, nbPieces: r.lue?.lignes.length ?? null }
    },
  },
  {
    slug: LECTURE_FACTURES_SLUG,
    // One agent for the two companies (Vincent 2026-12-22): a correction made in one serves both.
    app: ['etm', 'trm'],
    nom: LECTURE_FACTURES_NOM,
    titreRun: (run) => resultatLectureFacture(run).lue?.fournisseur_nom || 'Facture illisible',
    description:
      'Lit les factures, avoirs et reçus que reçoivent ETS Malterre et Tricotage Malterre, quel que soit le fournisseur, dès qu’on les dépose dans Comptabilité › Factures reçues, et remplit la fiche. C’est le même agent pour les deux sociétés : ce qu’on lui apprend dans l’une sert à l’autre.',
    declenchement: { type: 'ecran', ecran: 'Comptabilité › Factures reçues' },
    declencheur:
      'Un PDF ou une photo déposé dans Comptabilité › Factures reçues est lu aussitôt. « Lire avec Tricobot » relit une facture déjà là. L’OCR sort le texte du document, puis le modèle en recopie les données.',
    ecritures: [
      'La fiche de la facture : type, numéro, dates, fournisseur, lignes, TVA, totaux et règlement. Elle reste « à vérifier » tant qu’une personne ne l’a pas validée.',
      'Le compte fournisseur Sage et le compte de charge, repris de la dernière facture du même fournisseur, ou du nom du compte dans la balance Sage. C’est le code qui les cherche, pas le modèle.',
    ],
    abstention:
      'Il recopie ce qui est imprimé, sans rien calculer ni deviner : ce qui manque reste vide. Dans le doute sur le compte Sage, il n’en met pas. Une facture qu’il n’a pas pu lire se saisit à la main. Il signale une facture adressée à l’autre société.',
    evaluation: {
      reussite: 'Lue juste : la facture a été validée sans rien changer à ce qu’il avait lu.',
      echec: 'Lue faux : une personne a corrigé ou complété la fiche avant de la valider. Les changements sont relevés automatiquement.',
      guide: {
        question: 'Ai-je dû changer ce que Tricobot a lu avant de valider ? Non → réussite. Oui → échec, les changements sont relevés.',
        exemples: {
          reussite: 'Numéro, dates, trois lignes et totaux lus au centime, rien à corriger.',
          echec: 'Il a pris le numéro de client pour le numéro de facture.',
        },
        remarques: [
          'La note se donne en validant la facture dans Comptabilité › Factures reçues.',
          'Changer un compte Sage ou une note n’est pas une erreur de lecture : cela ne compte pas.',
          'Un champ laissé vide alors qu’il est imprimé sur le document est une erreur.',
        ],
      },
    },
    pointsEvaluables: false,
    modes: {
      off: 'Ne lit rien : les factures déposées se saisissent à la main.',
      actif: 'Lit chaque facture déposée ; une personne la vérifie et la valide.',
    },
    versionInitiale: LECTURE_FACTURES_VERSION_INITIALE,
    modeles: MODELES_MISTRAL,
    sonder: sonderLectureFactures,
    // « Retraiter » and the manual test read again and write nothing.
    traiter: (pdfs, ctx) => relireSansEcrire(pdfs, ctx, nouvelIdRun()),
    ligne: (run) => {
      const r = resultatLectureFacture(run)
      // `reference`: what the row is about, as a skill's run; `commande`: its company.
      return { reference: [r.lue?.fournisseur_nom, r.lue?.numero].filter(Boolean).join(' · ') || null, bordereau: r.lue?.fournisseur_nom || null, commande: r.societe === 1 ? 'ETM' : r.societe === 2 ? 'TRM' : null, nbPieces: r.lue?.lignes.length ?? null }
    },
  },
  {
    slug: ACHATS_SLUG,
    nom: ACHATS_NOM,
    titreRun: (run) => referenceAchat(run) ?? (run.statut === 'ignore' ? 'Pas un achat' : 'Achat'),
    description:
      `Suit les achats en ligne (Amazon, Manutan, LDLC, un site marchand…) à partir des mails reçus dans la boîte ${ACHATS_TRIAGES.map((t) => t.boite).join(', ')} : commande confirmée, expédiée, en cours de livraison, livrée, retardée ou annulée. Il prend l’information (l’achat et son avancement dans ETM, widget « Suivi des achats » du tableau de bord) et archive le mail. En supervisé, Tricobot se pose par-dessus le mail dans Gmail (extension Tricobot), dit l’information qu’il a prise dans le mail et demande « Est-ce correct ? » : Oui enregistre et archive, Non ne fait rien et garde ce qui n’était pas correct pour la version suivante. Quand il a un doute, il dit « En autonomie, je n’aurais pas traité ce mail sans toi. J’aurais bien fait ? », puis demande quoi faire du mail. Le contenu des mails et ce qu’il y a lu sont réservés aux lecteurs de la boîte.`,
    // Vincent 2026-12-14: started by the Triage, as the BL agent is, « plutôt que là, il se
    // déclenche tous les 2 minutes ». No poll, no « Relever maintenant ».
    declenchement: { type: 'triage' },
    declencheur:
      `Le Triage de la boîte suivie (${ACHATS_TRIAGES.map((t) => t.boite).join(', ')}) lui transmet chaque mail qu’il classe « Achat », aussitôt trié (le Triage relève la boîte chaque minute) : il le lit dans la foulée. Il ne relève aucune boîte lui-même et ne lit jamais la boîte entière. Le Triage de cette boîte doit être en service, avec un prompt qui décrit la catégorie Achat (sa v4). Un mail classé « Achat » pendant que l’agent est à l’arrêt ne lui est pas transmis. Le modèle lit l’objet et le texte du mail ; le code vérifie que la phrase et les numéros cités sont bien dans le mail, que les dates tiennent, et retrouve l’achat par le numéro de commande.`,
    ecritures: [
      'L’achat dans ETM (marchand, numéro de commande, ce qui a été acheté, montant) et son avancement, recalculé à chaque mail : commandé, expédié, en cours de livraison, livré, annulé, avec la livraison prévue, le transporteur et le numéro de suivi. Supervisé : seulement après le « Oui » ; autonome : seul.',
      'Le mail archivé dans Gmail (il quitte la boîte de réception, avec le libellé « Tricobot/Achat »), une fois l’information prise. Jamais en observation, jamais après un « Non ».',
      'La réponse de la personne sur chaque mail : Oui, ou Non avec son pourquoi, lu ici dans Retours.',
    ],
    abstention:
      'Un mail qui n’annonce aucune étape d’un achat (publicité, demande d’avis, facture seule) est ignoré : rien d’enregistré, le mail reste. Au moindre doute, il demande au lieu d’enregistrer : le modèle n’est pas sûr, la phrase ou un numéro cité n’est pas dans le mail, une date ne tient pas, ou le mail ne dit pas de quelle commande il s’agit. En observation il n’écrit rien, ni dans ETM ni dans Gmail, et personne ne le voit. Une lecture qui échoue (Gmail ou Mistral indisponible) reste une transmission en erreur du Triage, qu’il retente à ses relevés suivants, 3 fois au plus.',
    evaluation: {
      reussite: 'Juste : à « Est-ce correct ? », la personne a répondu « Oui » dans Gmail (ou, en observation, un pilote a jugé la lecture juste).',
      echec: 'Faux : la personne a répondu « Non » en disant ce qui n’est pas correct, ou a corrigé ce qu’il avait enregistré.',
      guide: {
        question: 'L’information qu’il a prise dans ce mail est-elle correcte ? Oui → réussite. Non → échec, en disant ce qui n’est pas correct.',
        exemples: {
          reussite: '« Switch PoE : expédié le 13/12/2026 », le bon achat, la bonne étape, la bonne date.',
          echec: 'Il a pris une demande d’avis Amazon pour une livraison.',
        },
        remarques: [
          'En supervisé et en autonomie, la réponse se donne dans Gmail, sur le mail, jamais ici.',
          'En observation personne ne lui répond : c’est ici qu’un pilote juge ses lectures.',
          'Quand il a demandé (un doute), la note dit s’il a eu raison de demander.',
        ],
      },
    },
    pointsEvaluables: false,
    modes: {
      off: 'Ne lit aucun mail : le Triage ne lui transmet rien.',
      actif: 'Lit chaque mail « Achat » que le Triage lui transmet, selon le mode de sa compétence.',
    },
    versionInitiale: ACHATS_VERSION_INITIALE,
    modeles: MODELES_MISTRAL,
    sonder: sonderAchats,
    competences: [{
      cle: COMPETENCE_SUIVI,
      nom: COMPETENCE_SUIVI_NOM,
      description: 'Les achats du quotidien faits en ligne (fournitures, matériel), hors fil et hors sous-traitance. Un point par mail d’achat lu. Observation : il lit et note ce qu’il ferait, sans rien écrire ni rien montrer. Supervisé : par-dessus le mail dans Gmail, il dit l’information prise et demande « Est-ce correct ? » (sa fiabilité) ; avec un doute, « je n’aurais pas traité ce mail sans toi. J’aurais bien fait ? » (son discernement). Autonomie : la part tirée au sort des mails sans doute est enregistrée et archivée seule.',
      modes: ['off', 'essai', 'supervise', 'autonomie'],
      defaut: 'off',
      points: (runs, _slug, v) => pointsAchats(runs, v),
      pointsDuRun: pointsDuRunAchat,
      reference: referenceAchat,
      observation: bilanObservationAchats,
    }],
    ligne: (run) => {
      const r = resultatAchat(run)
      // The Exécutions table's three columns: merchant, order number, articles read.
      return { bordereau: r.lecture?.marchand || null, commande: r.lecture?.numeroCommande || null, nbPieces: r.lecture?.articles.length ?? null }
    },
  },
]

/** `app` given: only that app's agent (the routers); absent: any (the engine). */
export function agentDef(slug: string, app?: AppIa): AgentDef | undefined {
  return AGENTS.find((a) => a.slug === slug && (!app || deLApp(a, app)))
}

export function agentsDe(app: AppIa): AgentDef[] {
  return AGENTS.filter((a) => deLApp(a, app))
}

