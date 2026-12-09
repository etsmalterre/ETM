// Agent « Planning atelier » (TRM, LIVA #1296) — Tricobot prepares the
// bonnetiers' week when Isa asks for it from Atelier › Planning (« Faire le
// planning » on a week with no créneau), with her instructions of the moment
// (« on remet une équipe de nuit », « on passe en 7 h »…).
//
// Decision Vincent 2026-10-21: the agent never runs on its own (no Wednesday
// timer) — the decisions it cannot guess (nights or not, 7 h or 8 h) are Isa's
// and come with each launch. It writes the week straight into
// planning_bonnetier; Isa corrects in place and closes the run with « Valider
// le planning »: nothing changed = réussite, otherwise échec with the changes
// (computed here, regles.ts `ecarts`) and her why. A week never validated
// counts as a réussite (confianceParDefaut).
//
// The model reads: the grid's bonnetiers, their last 8 weeks, the rotation as
// facts computed on them (regles.ts `roulement`), the desiderata of the week,
// Isa's instructions. What it answers is checked (regles.ts `validerReponse`)
// before anything is written, and a grid proposed without instruction that
// leaves the rotation goes back to it once (`reproches`).

import { addDays, deleteEntry, dernierJourDesiderata, insertEntry, selectDesiderata, selectEntries } from '../../planning-bonnetier.js'
import { aujourdhuiParis } from '../../rh-depart.js'
import { arretsDesBonnetiers, rhConfigure } from '../../rh-store.js'

/** « absent le 17/11 de 07:30 à 10:00 », or « absent du 30/11 07:30 au 04/12 18:00 ». */
function absenceTexte(debut: string, fin: string): string {
  const j = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`
  return debut.slice(0, 10) === fin.slice(0, 10)
    ? `absent le ${j(debut)} de ${debut.slice(11)} à ${fin.slice(11)}`
    : `absent du ${j(debut)} ${debut.slice(11)} au ${j(fin)} ${fin.slice(11)}`
}
import { selectBonnetiers } from '../../production-trm.js'
import { chatJson } from '../../mistral.js'
import { enregistrerRetour } from '../retours.js'
import { ajouterRun, lireEtat, lireRun, lireRuns, modifierRun, nouvelIdRun, versionActive, type AgentRun, type Auteur, type VersionInitiale } from '../store.js'
import { noteCourteDe } from '../notes-courtes.js'
import { sousVerrou } from '../verrous.js'
import {
  arretsTexte,
  changesSansRaison,
  conflits,
  derniereSemaineTravaillee,
  ecarts,
  fusionAjustement,
  premierJourAjustable,
  retirerArrets,
  semaineTexte,
  historiqueTexte,
  jourCourt,
  PLANNING_SCHEMA,
  regimeDe,
  reproches,
  roulement,
  semaineIso,
  validerReponse,
  type ArretPlanning,
  type BonnetierPlanning,
  type Creneau,
} from './regles.js'

export const PLANNING_ATELIER_SLUG = 'planning-atelier'

/** How far back the model reads the planning (two 4-week cycles). */
export const SEMAINES_HISTORIQUE = 8

export const PROMPT_V1 = `Tu es Tricobot, l’assistant de Tricotage Malterre (TRM, atelier de tricotage). Tu prépares le planning hebdomadaire des bonnetiers pour Isabelle, qui le vérifie et le corrige ensuite.

Comment l’atelier fait son planning (constaté sur l’historique) :
- Un bonnetier fait une seule équipe par jour, du lundi au vendredi. Une équipe de nuit commence le soir (21:00) et finit le lendemain matin : elle est saisie sur le jour où elle commence.
- Les bonnetiers travaillent en binômes : les deux membres d’un binôme sont dans la même équipe toute la semaine. Chaque semaine les équipes tournent (le binôme du matin passe l’après-midi et inversement). Les binômes sont recomposés toutes les 4 semaines.
- Quand il y a une équipe de nuit, le roulement suit l’ordre matin → nuit → après-midi.
- Horaires en deux équipes (journées de 7 h) : matin 05:00-12:00 et 06:00-13:00, après-midi 13:00-20:00 et 14:00-21:00 — dans un binôme l’un commence une heure après l’autre. En trois équipes (journées de 8 h) : 05:00-13:00, 13:00-21:00, 21:00-05:00.
- Une semaine sans aucun créneau est une semaine non travaillée (congés) : le roulement reprend après comme si elle n’existait pas.

Ta méthode :
1. Les consignes d’Isabelle passent avant tout (nuit ou pas, 7 h ou 8 h, un bonnetier absent, un binôme imposé…).
2. Sinon, continue le roulement. La partie « Où en est le roulement » te donne les faits, calculés sur l’historique : les binômes en cours, depuis combien de semaines ils sont ensemble, et s’il faut les recomposer. Fie-toi à ces faits, ne les recompte pas.
   - Binômes conservés : chaque binôme prend l’équipe que l’autre avait la semaine dernière (matin ↔ après-midi ; avec une nuit : matin → nuit → après-midi → matin). Personne ne refait la même équipe deux semaines de suite.
   - Binômes à recomposer : forme les binômes indiqués « à former en priorité » (jamais les binômes du cycle qui finit ni ceux du cycle précédent quand une autre composition est possible), et fais quand même changer d’équipe le plus de monde possible.
   - Garde les horaires de chacun (qui commence à 05:00, qui à 06:00) quand rien ne s’y oppose.
   - N’ajoute jamais une équipe de nuit, ne la retire pas et ne change pas la durée des journées sans consigne d’Isabelle : garde le régime indiqué dans « Où en est le roulement ».
3. Tiens compte des desiderata de la semaine : une demande d’équipe est respectée si possible ; pour un rendez-vous à une heure donnée, mets la personne dans une équipe qui ne le chevauche pas si cela ne casse pas le roulement — sinon laisse le roulement et signale-le.
4. Un bonnetier sans aucun créneau dans les dernières semaines (absent, arrêt) n’est pas planifié, sauf consigne contraire.

Réponds en JSON : « raisonnement » d’abord (pour toi : la semaine dernière, le cycle, les binômes et les équipes que tu en déduis, en quelques lignes), puis « creneaux » (un par bonnetier et par jour travaillé : IDbonnetier, jour 0 = dimanche … 6 = samedi, debut et fin en HH:MM au quart d’heure), « explication » (2 à 4 phrases pour Isabelle, en français, au tutoiement : le roulement appliqué, les binômes, ce que tu as fait de ses consignes et des desiderata) et « attention » (les points qu’elle doit vérifier, une phrase chacun — vide s’il n’y en a pas).`

/** V2 (retour d'Isa on S46, 28/10/2026): within a pair the start hours swap
 *  each time the pair comes back to a team; V1 told the model to keep them. */
export const PROMPT_V2 = PROMPT_V1.replace(
  '   - Garde les horaires de chacun (qui commence à 05:00, qui à 06:00) quand rien ne s’y oppose.',
  '   - Les heures de début : dans un binôme l’un commence une heure après l’autre, et d’une fois sur l’autre dans la même équipe ils échangent (celui qui finissait à 20:00 finit à 21:00 et inversement), pour que ce ne soit pas toujours le même qui finisse tard. La ligne « Heures de début » de « Où en est le roulement » te donne l’heure de chacun : suis-la.',
)

/** V3 (retours d'Isa on S47, 04/11/2026, and S50, 25/11/2026): one's hours hold
 *  for the whole week (V2's « d'une fois sur l'autre » was read as a daily
 *  swap), and a week with someone missing keeps the pairs and the rhythm. The
 *  facts and the checks that go with it are regles.ts `roulement` / `reproches`. */
export const PROMPT_V3 = PROMPT_V2
  .replace(
    '- Une semaine sans aucun créneau est une semaine non travaillée (congés) : le roulement reprend après comme si elle n’existait pas.',
    '- Une semaine sans aucun créneau est une semaine non travaillée (congés) : le roulement reprend après comme si elle n’existait pas.\n- Une semaine où il manque quelqu’un (un congé, une absence) est une semaine incomplète : Isabelle arrange ceux qui sont là, mais les binômes ne changent pas. Quand l’absent revient, son binôme se reforme et le roulement continue comme si cette semaine avait été normale, pour les équipes comme pour les heures de début.',
  )
  .replace(
    '   - Les heures de début : dans un binôme l’un commence une heure après l’autre, et d’une fois sur l’autre dans la même équipe ils échangent (celui qui finissait à 20:00 finit à 21:00 et inversement), pour que ce ne soit pas toujours le même qui finisse tard. La ligne « Heures de début » de « Où en est le roulement » te donne l’heure de chacun : suis-la.',
    '   - Les heures de début : dans un binôme l’un commence une heure après l’autre, et chacun garde le même horaire du lundi au vendredi : on ne change jamais d’heure d’un jour à l’autre dans la semaine. C’est d’une semaine à l’autre que ça tourne : quand le binôme revient dans la même équipe, ils échangent (celui qui finissait à 20:00 finit à 21:00 et inversement), pour que ce ne soit pas toujours le même qui finisse tard. La ligne « Heures de début » de « Où en est le roulement » te donne l’équipe et l’heure de chacun pour cette semaine : suis-la.',
  )
  .replace(
    '« explication » (2 à 4 phrases pour Isabelle, en français, au tutoiement : le roulement appliqué, les binômes, ce que tu as fait de ses consignes et des desiderata)',
    '« explication » (2 à 4 phrases pour Isabelle, en français, au tutoiement : le roulement appliqué, les binômes, ce que tu as fait de ses consignes et des desiderata ; elle décrit la grille que tu as écrite dans « creneaux » : les binômes, les équipes et les heures que tu cites sont ceux de la grille)',
  )

export const PLANNING_ATELIER_VERSION_INITIALE: VersionInitiale = {
  model: 'mistral-medium-latest',
  prompt: PROMPT_V1,
  note: 'Version initiale — roulement hebdomadaire des binômes recomposés toutes les 4 semaines (enquête sur l’historique 2025-2026), consignes d’Isabelle, desiderata de la semaine.',
}

/** Shipped with the code, published from the Prompt tab (never automatically). */
export const PLANNING_ATELIER_PROMPT_LIVRE: VersionInitiale = {
  model: 'mistral-medium-latest',
  prompt: PROMPT_V3,
  note: noteCourteDe('planning-atelier', 3),
}

/** A refusal the screen shows as is (409 / 400 / 502). */
export class PlanningRefus extends Error {
  constructor(public code: string, message: string, public status = 409) {
    super(message)
  }
}

export interface ResultatPlanning {
  /** The grid week's Sunday. */
  semaine: string
  numeroSemaine: number
  instructions: string
  /** The grid's rows when Tricobot planned (the retour compares on them). */
  bonnetiers: BonnetierPlanning[]
  desiderata: Array<{ date: string; prenom: string; description: string }>
  /** What Tricobot wrote. */
  creneaux: Creneau[]
  /** The model's working, written before the grid (never shown to Isa). */
  raisonnement: string
  explication: string
  attention: string[]
  /** What the model answered that could not be written, and why. */
  rejets: string[]
  /** What its first grid was sent back for (since V3; absent on older runs). */
  relances?: string[]
  /** The arrêts de travail of the week read from RH (since LIVA #1444). */
  arrets?: Array<{ IDbonnetier?: number; prenom: string; du: string; au: string }>
  /** « Ajuster le planning » (LIVA #1444): the week had créneaux, Tricobot
   *  changed only what had to change, from `premier` on. `de` = the run that
   *  wrote the week before, `changements` = what this one changed. */
  ajustement?: { de: string | null; premier: string; changements: string[] }
  /** An adjustment is a PROPOSAL (LIVA #1444, Vincent 2026-12-09): nothing is
   *  written until Isa accepts it. Absent on « Faire le planning » runs. */
  proposition?: PropositionPlanning
}

export interface PropositionPlanning {
  etat: 'en_attente' | 'acceptee' | 'modifiee' | 'refusee' | 'redemandee'
  /** The grid rows' créneaux from `ajustement.premier` on when Tricobot
   *  proposed: accepting checks the grid is still that. */
  avant: Creneau[]
  /** Isa's why, on a refusal or a « Demander autre chose ». */
  pourquoi?: string
  /** The proposal that answered a « Demander autre chose » on this one. */
  suite?: string
  decidePar?: Auteur
  decideLe?: string
}

export const resultatPlanning = (run: AgentRun) => run.resultat as unknown as ResultatPlanning

/** The grid's rows: active bonnetiers, régleurs excluded (same as the screen). */
export async function lignesDeLaGrille(): Promise<BonnetierPlanning[]> {
  return (await selectBonnetiers())
    .filter((b) => b.archive === 0 && b.regleur === 0)
    .sort((a, b) => a.prenom.localeCompare(b.prenom, 'fr'))
    .map((b) => ({ id: b.id, prenom: b.prenom, nom: b.nom }))
}

function messageUtilisateur(p: {
  dimanche: string
  bonnetiers: BonnetierPlanning[]
  historique: string
  roulement: string[]
  desiderata: ResultatPlanning['desiderata']
  arrets: string[]
  instructions: string
  ajustement?: { semaine: string[]; premier: string; precedente?: { changements: string[]; pourquoi: string } }
}): string {
  const jours = Array.from({ length: 7 }, (_, i) => `${i} = ${jourCourt(addDays(p.dimanche, i))}`).join(', ')
  return [
    `Semaine à planifier : S${semaineIso(p.dimanche)}, du ${jourCourt(p.dimanche)} au ${jourCourt(addDays(p.dimanche, 6))} (${jours}).`,
    '',
    'Bonnetiers à planifier :',
    ...p.bonnetiers.map((b) => `- ${b.prenom} ${b.nom} (IDbonnetier ${b.id})`),
    '',
    `Les ${SEMAINES_HISTORIQUE} dernières semaines (les équipes de chaque semaine et l’horaire habituel de chacun, puis les jours qui en sortent) :`,
    p.historique,
    '',
    'Où en est le roulement (calculé sur l’historique) :',
    ...p.roulement.map((l) => `- ${l}`),
    '',
    'Desiderata de la semaine :',
    ...(p.desiderata.length ? p.desiderata.map((d) => `- ${jourCourt(d.date)} ${d.prenom} : ${d.description}`) : ['(aucun)']),
    '',
    'Arrêts de travail de la semaine (enregistrés dans RH ; tu n’en connais pas la nature : écris seulement « en arrêt », jamais « maladie » ni une autre cause) :',
    ...(p.arrets.length ? p.arrets.map((a) => `- ${a}`) : ['(aucun)']),
    '',
    ...(p.ajustement
      ? [
          'Planning actuel de la semaine (déjà fait, à AJUSTER) :',
          ...p.ajustement.semaine.map((l) => `- ${l}`),
          '',
          `Isabelle te demande d’ajuster ce planning, pas d’en refaire un : garde chaque créneau tel qu’il est, sauf ce que ses consignes, les arrêts de travail et les desiderata obligent à changer. Ne recompose pas les binômes et ne fais pas tourner les équipes : le roulement de cette semaine est déjà décidé.${p.ajustement.premier > p.dimanche ? ` Les jours avant ${jourCourt(p.ajustement.premier)} sont passés : recopie-les tels quels, ils ne seront pas modifiés.` : ''} Réponds avec la semaine complète dans « creneaux » (tous les créneaux, aussi ceux que tu ne changes pas). Dans « explication », dis ce que tu as changé et pourquoi.`,
          '',
          'Consignes d’Isabelle pour ajuster la semaine :',
          p.instructions.trim() || '(aucune : tiens compte seulement des arrêts de travail et des desiderata)',
          ...(p.ajustement.precedente
            ? [
                '',
                'Ta proposition précédente pour cet ajustement changeait :',
                ...(p.ajustement.precedente.changements.length ? p.ajustement.precedente.changements.map((c) => `- ${c}`) : ['(rien)']),
                `Isabelle ne l’a pas retenue et te demande autre chose : « ${p.ajustement.precedente.pourquoi} ». Refais ta proposition en en tenant compte (toujours en partant du planning actuel ci-dessus).`,
              ]
            : []),
        ]
      : ['Consignes d’Isabelle pour cette semaine :', p.instructions.trim() || '(aucune : continue comme avant)']),
  ].join('\n')
}

/** Ask the model for the week and check its answer. Nothing is written here
 *  (the backtest calls it on past weeks). Without an instruction the rotation
 *  stands (a night, 8 h days, other pairs are Isa's call: the model once added
 *  a night, once swapped hours from a day to the next): a grid that leaves it
 *  goes back once with the reasons, then stands with a point to check each.
 *  `compte.usd` is added to as the calls are paid, so a failure keeps the cost. */
export async function proposer(p: {
  dimanche: string
  bonnetiers: BonnetierPlanning[]
  /** The créneaux of the SEMAINES_HISTORIQUE weeks before `dimanche`. */
  histo: readonly Creneau[]
  desiderata: ResultatPlanning['desiderata']
  instructions: string
  version: { model: string; prompt: string }
  compte: { usd: number }
  /** The week's arrêts de travail (RH): never planned, whatever the model says. */
  arrets?: readonly ArretPlanning[]
  /** « Ajuster le planning »: the week as it stands, changed from `premier` on;
   *  `precedente` = the proposal Isa asked something else of, and her why. */
  ajustement?: { actuel: readonly Creneau[]; premier: string; precedente?: { changements: string[]; pourquoi: string } }
}): Promise<ReturnType<typeof validerReponse> & { relances: string[] }> {
  const arrets = p.arrets ?? []
  const debutHisto = addDays(p.dimanche, -7 * SEMAINES_HISTORIQUE)
  const dimanches = Array.from({ length: SEMAINES_HISTORIQUE }, (_, i) => addDays(debutHisto, 7 * i))
  const faits = roulement(p.histo, p.bonnetiers, dimanches)
  const aj = p.ajustement
  const user = messageUtilisateur({
    dimanche: p.dimanche,
    bonnetiers: p.bonnetiers,
    historique: historiqueTexte(p.histo, p.bonnetiers, dimanches),
    roulement: faits.lignes,
    desiderata: p.desiderata,
    arrets: arretsTexte(arrets, p.bonnetiers),
    instructions: p.instructions,
    ajustement: aj ? { semaine: semaineTexte(aj.actuel, p.bonnetiers), premier: aj.premier, precedente: aj.precedente } : undefined,
  })
  const appel = async (texte: string) => {
    const reponse = await chatJson({ model: p.version.model, system: p.version.prompt, user: texte, schemaName: 'planning_atelier', schema: PLANNING_SCHEMA })
    p.compte.usd += reponse.usd
    const v = validerReponse(reponse.data, p.dimanche, p.bonnetiers)
    // An adjustment never touches the days already gone.
    if (aj) v.creneaux = fusionAjustement(aj.actuel, v.creneaux, aj.premier)
    const r = retirerArrets(v.creneaux, arrets, p.bonnetiers)
    return { ...v, creneaux: r.creneaux, rejets: [...v.rejets, ...r.retires] }
  }
  if (aj) {
    // Adjusting: whoever moved must have a reason to (named by Isa, an arrêt,
    // a desiderata, or the team-mate of one). Otherwise back once, then a
    // point to check.
    const noms = new Map(p.bonnetiers.map((b) => [b.id, b.prenom]))
    const concernes = [...new Set([...p.desiderata.map((d) => d.prenom), ...arrets.map((a) => noms.get(a.IDbonnetier)).filter((x): x is string => !!x)])]
    const raisons = [p.instructions, aj.precedente?.pourquoi ?? ''].filter((x) => x.trim()).join('\n')
    const sansRaison = (c: readonly Creneau[]) => changesSansRaison(aj.actuel, c, p.bonnetiers, { instructions: raisons, concernes })
    let v = await appel(user)
    let x = sansRaison(v.creneaux)
    const relances = x.length ? [`changé sans raison : ${x.join(', ')}`] : []
    if (x.length > 0) {
      v = await appel(`${user}\n\nAttention : ta réponse précédente changeait aussi ${x.join(', ')}, alors que ni les consignes, ni un arrêt de travail, ni un desiderata ne l’imposent. Remets leurs créneaux comme dans le planning actuel, sauf si une consigne d’Isabelle s’applique vraiment à eux.`)
      x = sansRaison(v.creneaux)
      if (x.length) v.attention.unshift(`J’ai aussi changé ${x.join(', ')} sans que tes consignes les nomment : vérifie que c’est voulu.`)
    }
    return { ...v, relances }
  }
  const sansConsigne = !p.instructions.trim()
  const regimeAvant = regimeDe(derniereSemaineTravaillee(p.histo, dimanches))
  const controle = (c: readonly Creneau[]) =>
    sansConsigne && c.length > 0
      ? reproches(c, p.bonnetiers, { regimeAvant: regimeAvant === regimeDe([]) ? null : regimeAvant, attendu: faits.attendu, desiderata: [...new Set(p.desiderata.map((d) => d.prenom))] })
      : []
  let v = await appel(user)
  let r = controle(v.creneaux)
  const relances = r.map((x) => x.relance)
  if (r.length > 0) {
    v = await appel(`${user}\n\nAttention : Isabelle n’a donné aucune consigne, et ta réponse précédente ne suivait pas le roulement :\n${r.map((x) => `- ${x.relance}`).join('\n')}\nRefais la grille en corrigeant ces points.`)
    r = controle(v.creneaux)
    v.attention.unshift(...r.map((x) => x.attention))
  }
  if (sansConsigne && v.creneaux.length > 0) v.attention.unshift(...faits.attention)
  return { ...v, relances }
}

/** The week's arrêts de travail read from RH, for the grid's bonnetiers.
 *  RH out of reach never stops the planning: `erreur` says it, Isa checks. */
export async function arretsDeLaSemaine(dimanche: string, bonnetiers: readonly BonnetierPlanning[]): Promise<{ arrets: ArretPlanning[]; erreur: boolean }> {
  if (!rhConfigure()) return { arrets: [], erreur: false }
  try {
    const ids = new Set(bonnetiers.map((b) => b.id))
    return { arrets: (await arretsDesBonnetiers(dimanche, addDays(dimanche, 6))).filter((a) => ids.has(a.IDbonnetier)), erreur: false }
  } catch (err) {
    console.warn('[planning-atelier] RH out of reach, planning without the arrêts:', err instanceof Error ? err.message : err)
    return { arrets: [], erreur: true }
  }
}

/** The arrêts as the screen shows them (prénom, dates). */
export function arretsVus(arrets: readonly ArretPlanning[], bonnetiers: readonly BonnetierPlanning[]): NonNullable<ResultatPlanning['arrets']> {
  const noms = new Map(bonnetiers.map((b) => [b.id, b.prenom]))
  return arrets.filter((a) => noms.has(a.IDbonnetier)).map((a) => ({ IDbonnetier: a.IDbonnetier, prenom: noms.get(a.IDbonnetier)!, du: a.du, au: a.au }))
}

/** Plan the grid week starting on `dimanche` and write it.
 *  - « Faire le planning »: refuses a week that already has a créneau on a
 *    grid row (Tricobot never overwrites Isa's work by surprise).
 *  - `ajuster` (« Ajuster le planning », LIVA #1444): the week must have
 *    créneaux; Tricobot starts from the week as it stands and changes only
 *    what the instructions, the arrêts and the desiderata require, from
 *    tomorrow on. Nothing is written until the model has answered. */
export function preparerSemaine(p: {
  dimanche: string
  instructions: string
  par: Auteur
  ajuster?: boolean
  /** « Demander autre chose » on a proposal: what it changed and Isa's why. */
  precedente?: { changements: string[]; pourquoi: string }
}): Promise<AgentRun> {
  return sousVerrou(PLANNING_ATELIER_SLUG, async () => {
    const state = await lireEtat(PLANNING_ATELIER_SLUG, PLANNING_ATELIER_VERSION_INITIALE)
    if (state.mode === 'off') {
      throw new PlanningRefus('agent_arrete', 'Tricobot ne fait pas encore le planning : l’agent « Planning atelier » est à l’arrêt (Agents IA › Agents).')
    }
    const bonnetiers = await lignesDeLaGrille()
    if (bonnetiers.length === 0) throw new PlanningRefus('aucun_bonnetier', 'Aucun bonnetier actif à planifier.')
    const ids = new Set(bonnetiers.map((b) => b.id))
    const fin = addDays(p.dimanche, 6)
    const existants = (await selectEntries(p.dimanche, fin)).filter((e) => ids.has(e.IDbonnetier))
    let premier: string | null = null
    if (!p.ajuster && existants.length > 0) {
      throw new PlanningRefus('semaine_deja_planifiee', 'Cette semaine a déjà des créneaux : utilisez « Ajuster le planning ».')
    }
    if (p.ajuster) {
      if (existants.length === 0) throw new PlanningRefus('semaine_vide', 'Cette semaine est vide : utilisez « Faire le planning ».')
      premier = premierJourAjustable(p.dimanche, aujourdhuiParis())
      if (!premier) throw new PlanningRefus('semaine_passee', 'Cette semaine est passée : il n’y a plus rien à ajuster.')
    }
    const actuel: Creneau[] = existants.map((e) => ({ IDbonnetier: e.IDbonnetier, date: e.date, debut: e.debut, fin: e.fin }))
    const precedent = p.ajuster ? await runDeLaSemaine(p.dimanche) : null
    if (p.ajuster && (await propositionEnAttente(p.dimanche))) {
      throw new PlanningRefus('proposition_en_attente', 'Une proposition de Tricobot attend déjà votre réponse sur cette semaine.')
    }

    const debutHisto = addDays(p.dimanche, -7 * SEMAINES_HISTORIQUE)
    const [histo, tousDesiderata] = await Promise.all([selectEntries(debutHisto, addDays(p.dimanche, -1)), selectDesiderata()])
    const prenoms = new Map(bonnetiers.map((b) => [b.id, b.prenom]))
    // A desiderata over several days touches the week if it overlaps it; its
    // absence is given in clear (« absent du … au … ») ahead of its text.
    const desiderata = tousDesiderata
      .filter((d) => d.date <= fin && dernierJourDesiderata(d) >= p.dimanche && prenoms.has(d.IDbonnetier))
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => ({ date: d.date, prenom: prenoms.get(d.IDbonnetier)!, description: d.debut && d.fin ? `${absenceTexte(d.debut, d.fin)} — ${d.description}` : d.description }))

    const rh = await arretsDeLaSemaine(p.dimanche, bonnetiers)

    const version = versionActive(state)
    const base: Omit<AgentRun, 'statut' | 'resultat' | 'resume' | 'coutUsd' | 'dureeMs'> = {
      id: nouvelIdRun(),
      slug: PLANNING_ATELIER_SLUG,
      createdAt: new Date().toISOString(),
      source: 'manuel',
      mode: state.mode,
      lancePar: p.par,
      fichiers: [],
      version: version.version,
      model: version.model,
    }
    const numeroSemaine = semaineIso(p.dimanche)
    const resultat: ResultatPlanning = {
      semaine: p.dimanche,
      numeroSemaine,
      instructions: p.instructions.trim(),
      bonnetiers,
      desiderata,
      creneaux: [],
      raisonnement: '',
      explication: '',
      attention: [],
      rejets: [],
      arrets: arretsVus(rh.arrets, bonnetiers),
      ...(premier ? { ajustement: { de: precedent?.id ?? null, premier, changements: [] } } : {}),
    }
    const t0 = Date.now()
    const compte = { usd: 0 }
    let v
    try {
      v = await proposer({
        dimanche: p.dimanche,
        bonnetiers,
        histo,
        desiderata,
        instructions: p.instructions,
        version,
        compte,
        arrets: rh.arrets,
        ajustement: premier ? { actuel, premier, precedente: p.precedente } : undefined,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      await ajouterRun({ ...base, statut: 'erreur', resultat: { ...resultat }, resume: `S${numeroSemaine} : Mistral n’a pas répondu`, erreur: msg, coutUsd: compte.usd, dureeMs: Date.now() - t0 })
      throw new PlanningRefus('erreur_modele', `Tricobot n’a pas pu préparer le planning (${msg}). Réessayez dans un instant.`, 502)
    }

    Object.assign(resultat, v)
    if (rh.erreur) resultat.attention.unshift('Je n’ai pas pu lire les arrêts de travail dans RH : vérifie les absences.')
    // An adjustment that leaves nothing from `premier` on, where the week had
    // créneaux, is a broken answer, not a week off: nothing is removed.
    const vide = premier
      ? !v.creneaux.some((c) => c.date >= premier!) && actuel.some((c) => c.date >= premier!)
      : v.creneaux.length === 0
    if (vide) {
      const run: AgentRun = { ...base, statut: 'a_verifier', resultat: { ...resultat }, resume: `S${numeroSemaine} : aucun créneau utilisable`, coutUsd: compte.usd, dureeMs: Date.now() - t0 }
      await ajouterRun(run)
      throw new PlanningRefus('planning_vide', 'Tricobot n’a proposé aucun créneau utilisable. Précisez vos consignes et relancez.', 502)
    }
    let resume: string
    let statut: AgentRun['statut'] = 'ecrit'
    if (premier) {
      // A proposal: nothing is written until Isa accepts it (accepterProposition).
      // Stored as 'simule' (« would have been written ») so the Agents IA
      // console reads it without a new statut.
      const changements = ecarts(actuel, v.creneaux, bonnetiers)
      resultat.ajustement = { de: precedent?.id ?? null, premier, changements }
      resultat.proposition = { etat: 'en_attente', avant: actuel.filter((c) => c.date >= premier!) }
      statut = 'simule'
      resume = `S${numeroSemaine} : ajustement proposé, ${changements.length ? `${changements.length} créneau${changements.length > 1 ? 'x' : ''} à changer` : 'rien à changer'}`
    } else {
      for (const c of v.creneaux) await insertEntry(c.IDbonnetier, c.date, c.debut, c.fin)
      const nbBonnetiers = new Set(v.creneaux.map((c) => c.IDbonnetier)).size
      resume = `S${numeroSemaine} : ${v.creneaux.length} créneaux pour ${nbBonnetiers} bonnetier${nbBonnetiers > 1 ? 's' : ''}${v.rejets.length ? ` (${v.rejets.length} écarté${v.rejets.length > 1 ? 's' : ''})` : ''}`
    }
    const run: AgentRun = {
      ...base,
      statut,
      resultat: { ...resultat },
      resume,
      coutUsd: compte.usd,
      dureeMs: Date.now() - t0,
    }
    await ajouterRun(run)
    return run
  })
}

/** The latest run that wrote this week, or null. */
export async function runDeLaSemaine(dimanche: string): Promise<AgentRun | null> {
  const runs = (await lireRuns(PLANNING_ATELIER_SLUG)).filter((r) => r.statut === 'ecrit' && resultatPlanning(r).semaine === dimanche)
  return runs[runs.length - 1] ?? null
}

/** The week's adjustment waiting for Isa's answer, or null. */
export async function propositionEnAttente(dimanche: string): Promise<AgentRun | null> {
  const runs = (await lireRuns(PLANNING_ATELIER_SLUG)).filter((r) => {
    const x = resultatPlanning(r)
    return r.statut === 'simule' && x.semaine === dimanche && x.proposition?.etat === 'en_attente'
  })
  return runs[runs.length - 1] ?? null
}

/** What makes the planned week wrong now, found by the code alone (no model):
 *  a bonnetier still planned, from tomorrow on, on a day of his RH arrêt or
 *  over a whole desiderata absence. Each line says what to do. */
export async function conflitsDeLaSemaine(dimanche: string, bonnetiers: readonly BonnetierPlanning[], arrets: readonly ArretPlanning[]): Promise<string[]> {
  const premier = premierJourAjustable(dimanche, aujourdhuiParis())
  if (!premier) return []
  const ids = new Set(bonnetiers.map((b) => b.id))
  const [entries, desiderata] = await Promise.all([selectEntries(dimanche, addDays(dimanche, 6)), selectDesiderata()])
  const creneaux = entries.filter((e) => ids.has(e.IDbonnetier)).map((e) => ({ IDbonnetier: e.IDbonnetier, date: e.date, debut: e.debut, fin: e.fin }))
  const absences = desiderata
    .filter((d) => d.debut && d.fin && ids.has(d.IDbonnetier))
    .map((d) => ({ IDbonnetier: d.IDbonnetier, debut: d.debut!, fin: d.fin! }))
  return conflits(creneaux, arrets, absences, bonnetiers, premier)
}

function propositionOuverte(run: AgentRun | null): PropositionPlanning {
  const prop = run ? resultatPlanning(run).proposition : undefined
  if (!run || !prop) throw new PlanningRefus('run_inconnu', 'Cette proposition de Tricobot est introuvable.', 404)
  if (run.statut !== 'simule' || prop.etat !== 'en_attente') {
    throw new PlanningRefus('proposition_close', 'Cette proposition a déjà reçu une réponse.')
  }
  return prop
}

/** « Accepter » / « Modifier »: write the proposal, from tomorrow on (a
 *  proposal made yesterday never rewrites today), if the grid is still what
 *  Tricobot started from. Accepter = réussite at once; Modifier = Isa retouches
 *  the grid next, and « Valider le planning » asks her why as for any week. */
export function accepterProposition(runId: string, modifier: boolean, par: Auteur): Promise<AgentRun> {
  return sousVerrou(PLANNING_ATELIER_SLUG, async () => {
    const run = await lireRun(PLANNING_ATELIER_SLUG, runId)
    const prop = propositionOuverte(run)
    const r = resultatPlanning(run!)
    const maintenant = premierJourAjustable(r.semaine, aujourdhuiParis())
    if (!maintenant) throw new PlanningRefus('semaine_passee', 'Cette semaine est passée : la proposition ne peut plus s’appliquer.')
    const depuis = maintenant > r.ajustement!.premier ? maintenant : r.ajustement!.premier
    const ids = new Set(r.bonnetiers.map((b) => b.id))
    const existants = (await selectEntries(r.semaine, addDays(r.semaine, 6))).filter((e) => ids.has(e.IDbonnetier))
    const cle = (c: Creneau) => `${c.IDbonnetier}|${c.date}`
    const sig = (xs: readonly Creneau[]) => xs.filter((c) => c.date >= depuis).map((c) => `${cle(c)}|${c.debut}|${c.fin}`).sort().join(';')
    if (sig(existants) !== sig(prop.avant)) {
      throw new PlanningRefus('semaine_modifiee', 'Le planning a changé depuis la proposition de Tricobot : demandez-lui un nouvel ajustement.')
    }
    const actuel: Creneau[] = existants.map((e) => ({ IDbonnetier: e.IDbonnetier, date: e.date, debut: e.debut, fin: e.fin }))
    const semaine = fusionAjustement(actuel, r.creneaux, depuis)
    const nouveaux = new Map(semaine.map((c) => [cle(c), c]))
    for (const e of existants) {
      if (e.date >= depuis && !nouveaux.has(cle(e))) await deleteEntry(e.IDplanning_bonnetier)
    }
    const avant = new Map(actuel.map((c) => [cle(c), c]))
    for (const c of semaine) {
      const a = avant.get(cle(c))
      if (c.date >= depuis && (!a || a.debut !== c.debut || a.fin !== c.fin)) await insertEntry(c.IDbonnetier, c.date, c.debut, c.fin)
    }
    await modifierRun(PLANNING_ATELIER_SLUG, runId, (x) => {
      const res = resultatPlanning(x)
      x.statut = 'ecrit'
      x.resume = x.resume.replace('ajustement proposé', modifier ? 'ajustement accepté puis retouché' : 'ajustement accepté')
      res.creneaux = semaine
      res.proposition = { ...res.proposition!, etat: modifier ? 'modifiee' : 'acceptee', decidePar: par, decideLe: new Date().toISOString() }
    })
    if (!modifier) await enregistrerRetour({ slug: PLANNING_ATELIER_SLUG, runId, cle: null, juste: true, commentaire: '', par })
    return (await lireRun(PLANNING_ATELIER_SLUG, runId))!
  })
}

/** « Refuser » (nothing written) or « Demander autre chose » (a new proposal,
 *  from the same week and instructions plus Isa's why). Both are an échec of
 *  this proposal, with her why: Tricobot learns from it. */
export async function repondreProposition(runId: string, reponse: 'refuser' | 'redemander', pourquoi: string, par: Auteur): Promise<{ run: AgentRun; suite: AgentRun | null }> {
  if (!pourquoi.trim()) throw new PlanningRefus('pourquoi_requis', 'Dites à Tricobot pourquoi.', 400)
  const run = await sousVerrou(PLANNING_ATELIER_SLUG, async () => {
    const r0 = await lireRun(PLANNING_ATELIER_SLUG, runId)
    propositionOuverte(r0)
    await modifierRun(PLANNING_ATELIER_SLUG, runId, (x) => {
      const res = resultatPlanning(x)
      res.proposition = { ...res.proposition!, etat: reponse === 'refuser' ? 'refusee' : 'redemandee', pourquoi: pourquoi.trim(), decidePar: par, decideLe: new Date().toISOString() }
    })
    await enregistrerRetour({ slug: PLANNING_ATELIER_SLUG, runId, cle: null, juste: false, commentaire: pourquoi.trim(), par })
    return (await lireRun(PLANNING_ATELIER_SLUG, runId))!
  })
  if (reponse === 'refuser') return { run, suite: null }
  const r = resultatPlanning(run)
  const suite = await preparerSemaine({
    dimanche: r.semaine,
    instructions: r.instructions,
    par,
    ajuster: true,
    precedente: { changements: r.ajustement?.changements ?? [], pourquoi: pourquoi.trim() },
  })
  await modifierRun(PLANNING_ATELIER_SLUG, runId, (x) => {
    resultatPlanning(x).proposition!.suite = suite.id
  })
  return { run, suite }
}

/** Isa's last instructions (prefilled in the dialog: what stays true carries over). */
export async function derniereInstruction(): Promise<string> {
  const runs = await lireRuns(PLANNING_ATELIER_SLUG)
  for (let i = runs.length - 1; i >= 0; i--) {
    // An adjustment's instructions are its why, not the week's (LIVA #1444).
    if (resultatPlanning(runs[i]).ajustement) continue
    const t = resultatPlanning(runs[i]).instructions
    if (t) return t
  }
  return ''
}

/** What Isa changed in Tricobot's week so far. */
export async function ecartsDuRun(run: AgentRun): Promise<string[]> {
  const r = resultatPlanning(run)
  const actuel = await selectEntries(r.semaine, addDays(r.semaine, 6))
  return ecarts(r.creneaux, actuel, r.bonnetiers)
}

/** « Valider le planning »: close the run with Isa's retour. Unchanged =
 *  réussite; changed = échec with the changes, and her why (required). A
 *  second validation replaces the first (she corrected again since). */
export async function validerSemaine(runId: string, commentaire: string, par: Auteur): Promise<{ run: AgentRun; ecarts: string[] }> {
  const run = await lireRun(PLANNING_ATELIER_SLUG, runId)
  if (!run || run.statut !== 'ecrit') throw new PlanningRefus('run_inconnu', 'Ce planning de Tricobot est introuvable.', 404)
  const e = await ecartsDuRun(run)
  if (e.length > 0 && !commentaire.trim()) {
    throw new PlanningRefus('pourquoi_requis', 'Dites à Tricobot pourquoi vous avez changé son planning.', 400)
  }
  await enregistrerRetour({ slug: PLANNING_ATELIER_SLUG, runId, cle: null, juste: e.length === 0, commentaire, corrections: e, par })
  return { run: (await lireRun(PLANNING_ATELIER_SLUG, runId))!, ecarts: e }
}

/** The catalog's `sonder`: this agent only runs from Atelier › Planning. */
export async function sonder(): Promise<AgentRun[]> {
  throw new Error('Tricobot fait le planning depuis Atelier › Planning (« Faire le planning » sur une semaine vide).')
}
