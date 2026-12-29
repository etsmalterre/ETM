// Console › Automates and Tâches planifiées — the catalog. Every entry is a
// DETERMINISTIC script run by the MPS API (no LLM, unlike lib/agents/): code + a
// stored state (mode, feedback, runs — store.ts). It runs on the agents' engine
// (lib/agents/scheduler.ts, one lock per tâche, production-only tick) through
// execution.ts. Adding one = one entry here + its module.
//
// Two natures (Vincent 2026-12-09), same engine, same store:
// - an AUTOMATE is a deterministic agent: it runs on tasks, asks users for their
//   opinion (retours), and improves version after version (essai, then actif);
// - a TÂCHE PLANIFIÉE is a background job nobody gives feedback on: actif or off,
//   no essai, no retours (its `versions` stay here to document the changes).
// A new entry is a tâche unless people will judge what it does. No automate today:
// Vidéosurveillance became a tâche too (Vincent 2026-12-09, same day).

import type { Declenchement } from '../agents/catalog.js'
import { declarerEtatInitial, type AutomateMode, type AutomateState, type AutomateStatut } from './store.js'
import * as videosurveillance from './videosurveillance/videosurveillance.js'
import * as rapportsPointage from './rapports-pointage/rapports-pointage.js'
import * as tachesRouges from './taches-rouges/taches-rouges.js'
import * as chargeOps from './charge-ops/charge-ops.js'
import * as notifAFairePartir from './notif-a-faire-partir/notif-a-faire-partir.js'
import * as departsAtelier from './departs-atelier/departs-atelier.js'
import { deLApp, type AppIa } from '../agents/app-scope.js'
import { abonnementRapport } from '../rapports-pointage-envoi.js'
import type { AbonnementAutomate } from './abonnement.js'

/** What one run produced. `resultat` is filled as the run goes, so a run that
 *  throws half-way still keeps what it read (and the snapshot it took). */
export interface Issue {
  statut: AutomateStatut
  resume: string
  /** Essai: the same proposal every hour is kept once (execution.ts). */
  empreinte?: string
}

/** automate = judged by people, essai + retours; tache = background job, actif / off only. */
export type NatureAutomate = 'automate' | 'tache'

export interface AutomateDef {
  slug: string
  /** The app whose console section shows it (lib/agents/app-scope.ts). Absent = ETM. */
  app?: AppIa
  /** Absent = « automate ». A « tache » has no essai and no retours (routes/automates.ts). */
  nature?: NatureAutomate
  nom: string
  description: string
  /** The code version — bump it (and add a `versions` line) with every behaviour change. */
  version: number
  /** What each version changed, newest last (the « Retours » tab lists them). */
  versions: ReadonlyArray<{ version: number; date: string; note: string }>
  declenchement: Declenchement
  /** « Fonctionnement » tab. */
  declencheur: string
  lit: string[]
  ecritures: string[]
  abstention: string
  modes: Partial<Record<AutomateMode, string>>
  /** One run. `mode` is what it may do: essai never writes. */
  executer(mode: 'essai' | 'actif', resultat: Record<string, unknown>): Promise<Issue>
  /** Called once when the automate leaves « actif » (under the same lock). */
  quitterActif?(resultat: Record<string, unknown>): Promise<Issue>
  /** Live view of what the automate drives (« État » tab). Read-only. */
  etat?(): Promise<unknown>
  /** It mails subscribers: the « Destinataires » tab edits them (abonnement.ts). */
  abonnement?: AbonnementAutomate
  /** State before the first one is stored (default: « off »), store.ts. */
  etatInitial?: () => Partial<AutomateState>
}

export const AUTOMATES: readonly AutomateDef[] = [
  {
    slug: videosurveillance.SLUG,
    nature: 'tache',
    nom: 'Vidéosurveillance',
    description:
      'Active les notifications des caméras (les détections choisies dans l’application Reolink) quand l’usine est fermée, d’après le planning de l’atelier TRM : aucune équipe planifiée = usine fermée = alertes sur les téléphones liés au NVR Reolink.',
    version: videosurveillance.VERSION,
    versions: videosurveillance.VERSIONS,
    declenchement: { type: 'releve', intervalleMs: 60 * 60_000 },
    declencheur: 'Toutes les heures : recalcule les 7 prochains jours et met le NVR à jour s’il diffère.',
    lit: [
      'Le planning de l’atelier TRM (Planning atelier, toutes les équipes planifiées, régleurs compris) de la semaine en cours et des deux suivantes.',
      'Les fermetures de l’usine déclarées dans la console (Usine).',
      'Le réglage des notifications de chaque caméra en ligne sur le NVR Reolink (10.10.40.10).',
    ],
    ecritures: [
      'Sur le NVR : les horaires des notifications de chaque caméra (planning activé), sur chaque détection laissée cochée (mouvement, personne, véhicule, animal).',
      'Jamais le choix des détections : une détection décochée dans l’application Reolink (par exemple « mouvement » pour ne garder que personnes et véhicules) reste décochée.',
      'Jamais l’interrupteur des notifications d’une caméra : une caméra coupée à la main dans l’application Reolink reste coupée, l’automate la signale sans y toucher.',
      'Avant chaque écriture, le réglage complet de chaque caméra est gardé dans l’exécution.',
    ],
    abstention:
      'Un jour où l’usine est déclarée fermée (console, Usine) est en alerte toute la journée ; une équipe planifiée ce jour-là garde ses heures. Hors fermeture déclarée, une semaine sans aucune équipe planifiée (planning pas encore saisi) reprend le planning fixe d’avant : du vendredi 18 h au lundi 5 h. Une heure est considérée occupée dès qu’une équipe y travaille, avec une heure de marge avant et après. En passant de « actif » à un autre mode, l’automate remet une fois le planning fixe sur le NVR.',
    modes: {
      off: 'Ne fait rien. Le NVR garde le planning fixe.',
      essai: 'Calcule chaque heure ce qu’il changerait sur le NVR, n’écrit rien.',
      actif: 'Met à jour le NVR chaque heure d’après le planning.',
    },
    executer: videosurveillance.executer,
    quitterActif: videosurveillance.remettreFixe,
    etat: videosurveillance.etat,
  },
  {
    slug: rapportsPointage.SLUG_RAPPORT,
    nature: 'tache',
    // TRM's pointage, TRM's subscribers: piloted from TRM's tab of the console (2026-10-01).
    app: 'trm',
    nom: 'Rapport de pointage',
    description:
      'Envoie chaque matin de semaine les pointages à vérifier de la veille (le lundi : vendredi, samedi et dimanche) aux abonnés : seulement les salariés concernés, avec leur début, leurs pauses et leur fin. Aucun e-mail quand tout est conforme.',
    version: rapportsPointage.VERSION_RAPPORT,
    versions: rapportsPointage.VERSIONS_RAPPORT,
    declenchement: { type: 'quotidien', heure: 9, jours: [1, 2, 3, 4, 5] },
    declencheur: 'Du lundi au vendredi à 9 h (heure de Paris). Si l’API était arrêtée à 9 h, il part dès son retour le même jour ; jamais deux fois le même jour, jamais le lendemain.',
    lit: [
      'Les pointages de la veille (base Pointage), le planning de l’atelier TRM (Planning atelier) et l’horaire de chaque salarié.',
      'Les abonnés : l’onglet « Destinataires » de cet automate.',
    ],
    ecritures: [
      'Un e-mail par abonné, envoyé par tricotbot@etsmalterre.com (« TRM - Pointage »).',
      'Seulement aux abonnés qui ont accès au menu Pointage de TRM et une adresse e-mail ; les autres sont nommés dans l’exécution.',
      'L’exécution garde le sujet, le résumé chiffré et les adresses, jamais le contenu du rapport (les heures des salariés).',
    ],
    abstention: 'Aucun pointage à vérifier sur la période (tout est conforme, ou personne n’a pointé) : aucun e-mail, l’exécution dit « Rien à signaler ». Aucun abonné autorisé : aucun e-mail, l’exécution le dit.',
    modes: {
      off: 'N’envoie rien.',
      essai: 'Prépare le rapport à l’heure prévue et dit à qui il l’enverrait, n’envoie rien.',
      actif: 'Envoie le rapport aux abonnés. « Lancer maintenant » le renvoie à tous les abonnés.',
    },
    executer: rapportsPointage.executeur('notif_rapport_pointage'),
    abonnement: abonnementRapport('notif_rapport_pointage'),
    etatInitial: rapportsPointage.etatInitial('notif_rapport_pointage'),
  },
  {
    slug: rapportsPointage.SLUG_BILAN,
    nature: 'tache',
    app: 'trm',
    nom: 'Bilan des heures annualisées',
    description:
      'Envoie chaque mardi aux abonnés le solde annuel de chaque salarié (heures lissées − heures prévues − variables), arrêté à la semaine précédente.',
    version: rapportsPointage.VERSION,
    versions: rapportsPointage.versions('Le bilan des heures annualisées'),
    declenchement: { type: 'quotidien', heure: 9, jours: [2] },
    declencheur: 'Le mardi à 9 h (heure de Paris). Si l’API était arrêtée à 9 h, il part dès son retour le même jour ; jamais deux fois le même jour.',
    lit: [
      'Le lissage des heures de chaque salarié (base Pointage) pour la semaine précédente.',
      'Les abonnés : l’onglet « Destinataires » de cet automate.',
    ],
    ecritures: [
      'Un e-mail par abonné, envoyé par tricotbot@etsmalterre.com (« TRM - Pointage »).',
      'Seulement aux abonnés qui ont accès au menu Pointage de TRM et une adresse e-mail ; les autres sont nommés dans l’exécution.',
      'L’exécution garde le sujet, le résumé chiffré et les adresses, jamais les soldes des salariés.',
    ],
    abstention: 'Aucun salarié avec un lissage pour la semaine précédente : aucun e-mail. Aucun abonné autorisé : aucun e-mail, l’exécution le dit.',
    modes: {
      off: 'N’envoie rien.',
      essai: 'Prépare le bilan à l’heure prévue et dit à qui il l’enverrait, n’envoie rien.',
      actif: 'Envoie le bilan aux abonnés. « Lancer maintenant » le renvoie à tous les abonnés.',
    },
    executer: rapportsPointage.executeur('notif_bilan_heures'),
    abonnement: abonnementRapport('notif_bilan_heures'),
    etatInitial: rapportsPointage.etatInitial('notif_bilan_heures'),
  },
  {
    slug: departsAtelier.SLUG,
    nature: 'tache',
    // TRM's workshop: piloted from Tricotage Malterre in the console.
    app: 'trm',
    nom: 'Départs de l’atelier',
    description:
      'Chaque matin, sort de l’atelier les personnes dont la date de départ, saisie à l’avance sur leur fiche RH, est arrivée : leur bonnetier est archivé (téléphones, TRS, Planning, Bilan) et leur salarié est retiré de la pointeuse. Une date déjà passée au moment où elle est saisie s’applique tout de suite, sans attendre cette tâche.',
    version: departsAtelier.VERSION,
    versions: departsAtelier.VERSIONS,
    declenchement: { type: 'quotidien', heure: 5, jours: [1, 2, 3, 4, 5, 6, 7] },
    declencheur: 'Tous les jours à 5 h (heure de Paris). Si l’API était arrêtée à 5 h, elle passe dès son retour le même jour.',
    lit: [
      'Les fiches RH de Tricotage Malterre dont la date de départ est arrivée et qui sont liées à un bonnetier.',
      'Les bonnetiers de l’atelier et les salariés de la pointeuse, pour savoir lesquels sont encore actifs.',
    ],
    ecritures: [
      'Archive le bonnetier (avec sa date de sortie) et marque son salarié comme supprimé dans la pointeuse. Rien n’est effacé : la Prime, le Visitage et les pointages gardent leur historique.',
      'Une ligne dans le journal RH par personne sortie.',
    ],
    abstention: 'Personne dont la date de départ est arrivée et qui soit encore actif dans l’atelier : rien n’est écrit. Une fiche sans bonnetier n’est jamais touchée.',
    modes: {
      off: 'N’applique rien : une personne partie reste dans l’atelier jusqu’à ce que sa fiche soit enregistrée.',
      essai: 'Compte les départs à appliquer, n’écrit rien.',
      actif: 'Applique les départs arrivés.',
    },
    executer: departsAtelier.executer,
    // Writes the workshop: live in production from the deploy; never on a dev or worktree API.
    etatInitial: () => ({ mode: process.env.NODE_ENV === 'production' ? 'actif' : 'essai' }),
  },
  {
    slug: tachesRouges.SLUG,
    nature: 'tache',
    nom: 'Tâches rouges',
    description:
      'Relève toutes les 10 minutes ce qui est rouge dans les listes d’ETM (commandes clients, ennoblissement, tricotage, suivi des lots, commandes de fil, points du Superviseur, factures sous-traitants) et note depuis quand. C’est ce qui permet d’envoyer une tâche restée rouge plus de 2 jours ouvrés à la personne abonnée aux « Tâches en retard ».',
    version: tachesRouges.VERSION,
    versions: tachesRouges.VERSIONS,
    declenchement: { type: 'releve', intervalleMs: 10 * 60_000 },
    declencheur: 'Toutes les 10 minutes : relit chaque liste avec sa propre règle de couleur et met le registre à jour.',
    lit: [
      'Les commandes clients, les commandes d’ennoblissement et de tricotage, les lots en cours et les commandes de fil : seulement ce que leur liste affiche en rouge.',
      'Les points du Superviseur à traiter et les factures des ennoblisseurs à contrôler.',
    ],
    ecritures: [
      'Son propre registre (une ligne par élément rouge, avec le jour où il l’est devenu). Jamais une commande, un lot ni un stock.',
    ],
    abstention:
      'Une liste qui ne peut pas être lue garde ce que le registre contenait : rien n’est effacé sur une erreur. Un élément qui n’est plus rouge sort du registre ; s’il le redevient, son délai repart de zéro.',
    modes: {
      off: 'Ne relève rien. Le centre de notifications relève quand même une liste au moment où un abonné l’ouvre, mais une liste que personne ne regarde n’est plus datée.',
      essai: 'Relit les listes et compte ce qui est rouge, sans écrire le registre.',
      actif: 'Relève et écrit le registre.',
    },
    executer: tachesRouges.executer,
    // Writes only its own register: live in production from the deploy; never on a dev or worktree
    // API (its scheduler is off anyway, the feed keeps the register fresh there).
    etatInitial: () => ({ mode: process.env.NODE_ENV === 'production' ? 'actif' : 'essai' }),
  },
  {
    slug: chargeOps.SLUG,
    nature: 'tache',
    nom: 'Charge opérationnelle',
    description:
      'Relève chaque heure le flux de mails de quatre boîtes (contact@, Isabelle, Laetitia, Nico) et chaque nuit les écritures faites dans les applications, par compte et par écran. C’est ce qui alimente la section « Charge opérationnelle » de la console, pour voir sur le long terme si les agents font bouger les courbes.',
    version: chargeOps.VERSION,
    versions: chargeOps.VERSIONS,
    declenchement: { type: 'releve', intervalleMs: 60 * 60_000 },
    declencheur:
      'Toutes les heures : les nouveaux mails de chaque boîte, puis ce qui est sorti de la boîte de réception. Une fois par jour, au premier passage après minuit : les écritures de la veille, puis la purge du journal d’activité.',
    lit: [
      'Les en-têtes des mails reçus et envoyés de chaque boîte, en lecture seule : la date, le sens, si une machine l’a écrit, si l’autre partie est de la maison. Jamais le texte d’un mail.',
      'La liste des mails encore en boîte de réception : un mail traité est archivé, donc un mail qui en est sorti est compté comme traité, à l’heure du passage.',
      'Le journal d’activité des applications (les écritures de chaque compte) et les points de Tricobot.',
    ],
    ecritures: [
      'Son propre relevé : une ligne par mail, sans objet, sans adresse et sans texte ; et les totaux d’écritures par jour, par compte, par application et par écran.',
      'Efface du journal d’activité les lignes de plus d’un an, une fois leurs totaux gardés.',
      'Efface les conversations avec Tricobot un an après leur dernier message.',
      'Jamais une boîte mail : rien n’y est modifié, libellé ni archivé.',
    ],
    abstention:
      'Une boîte qui ne peut pas être lue garde ce qui était relevé, les autres sont relevées quand même. Après un arrêt, chaque boîte reprend à son dernier mail relevé ; un mail archivé pendant l’arrêt est compté comme traité sans heure. La purge du journal n’a lieu que si les totaux de la nuit ont été écrits.',
    modes: {
      off: 'Ne relève rien. Les mails restent dans Gmail et seront relevés à la reprise, mais les heures d’archivage de la période sont perdues.',
      essai: 'Lit les boîtes et compte ce qu’il relèverait, n’écrit rien et ne purge rien.',
      actif: 'Relève chaque heure et écrit son relevé.',
    },
    executer: chargeOps.executer,
    // Writes only its own tables: live in production from the deploy; never on a dev or worktree
    // API (its scheduler is off, and a dev API has no access to the mailboxes).
    etatInitial: () => ({ mode: process.env.NODE_ENV === 'production' ? 'actif' : 'essai' }),
  },
  {
    slug: notifAFairePartir.SLUG,
    nature: 'tache',
    app: 'expe',
    nom: 'Notifications À faire partir',
    description:
      'Envoie une notification Windows aux membres d’Expéditions qui l’ont activée (menu du compte › Notifications Windows) quand un avis, un avis divers ou un bon de transfert arrive dans « À faire partir ». Les documents d’un même destinataire arrivés le même jour font une seule notification, qui se met à jour.',
    version: notifAFairePartir.VERSION,
    versions: notifAFairePartir.VERSIONS,
    declenchement: { type: 'releve', intervalleMs: 60_000 },
    declencheur: 'Toutes les minutes : relit « À faire partir » et notifie ce qui n’a jamais été notifié.',
    lit: [
      'La liste « À faire partir » d’Expe (les avis, avis divers et bons de transfert faits dans ETM qu’aucun transport ne porte).',
      'Les navigateurs où chaque personne a activé les notifications, et ses droits sur les onglets Expéditions et Transferts.',
    ],
    ecritures: [
      'Son propre registre : une ligne datée par document notifié, pour ne jamais le notifier deux fois. Jamais un avis, un bon ni un transport.',
      'Retire un navigateur que le service de notification ne connaît plus (notifications désactivées dans le navigateur, profil effacé).',
    ],
    abstention:
      'Au premier passage, les documents déjà là sont notés sans notification. Un document notifié une fois ne l’est plus jamais, même s’il revient dans la liste après « Défaire ». Un document arrivé quand personne n’avait activé les notifications est noté sans notification.',
    modes: {
      off: 'N’envoie rien. Les documents arrivés pendant l’arrêt seront notifiés à la reprise.',
      essai: 'Calcule les notifications qu’il enverrait, n’envoie rien et ne note rien.',
      actif: 'Notifie chaque nouveau document.',
    },
    executer: notifAFairePartir.executer,
    // Live from the deploy. A dev or worktree API has no tick: « Lancer maintenant » (or
    // Expe's dev item « Vérifier maintenant ») sends to the dev database's subscriptions only.
    etatInitial: () => ({ mode: 'actif' }),
  },
]

for (const a of AUTOMATES) if (a.etatInitial) declarerEtatInitial(a.slug, a.etatInitial)

/** `app` given: only that app's automate (the routers); absent: any. */
export function automateDef(slug: string, app?: AppIa): AutomateDef | undefined {
  return AUTOMATES.find((a) => a.slug === slug && (!app || deLApp(a, app)))
}

export function automatesDe(app: AppIa, nature?: NatureAutomate): AutomateDef[] {
  return AUTOMATES.filter((a) => deLApp(a, app) && (!nature || natureDe(a) === nature))
}

export function natureDe(def: AutomateDef): NatureAutomate {
  return def.nature ?? 'automate'
}
