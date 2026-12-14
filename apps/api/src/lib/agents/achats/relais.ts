// Agent « Achats › Divers » — where its mails come from right now, said on its
// own card in Agents IA (the console's « relais » line, as for the agents
// behind contact@'s Triage: triage/relais.ts).
//
// He reads only what the Triage of a followed mailbox hands him (no poll, no
// fallback). So he receives NOTHING, silently, when that Triage is off, in
// essai, or runs a prompt that does not describe the category « Achat » — what
// happened on 2026-12-14: the skill was put in supervisé while isabelle@'s
// Triage still ran its first prompt, every Amazon mail went « Indésirable »
// and nothing said why he stayed idle. While he is in service that is
// something to do NOW at Malterre (`bloque`, shown red, with the action);
// while he is off it is only said.
//
// Imports the store and constants only (the catalog and the routes import it).

import { lireEtat, versionActive, type AgentMode } from '../store.js'
import { promptDecrit } from '../triage/categories.js'
import type { Relais } from '../triage/relais.js'
import { modeSuivi, ACHATS_VERSION_INITIALE } from './agent.js'
import { ACHATS_SLUG, ACHATS_TRIAGES, CATEGORIE_ACHAT } from './constantes.js'

/** Only used if a Triage has no state yet (then it is « off »). */
const ETAT_INITIAL = { model: '', prompt: '', note: '' }

export interface EtatTriageAchats {
  boite: string
  mode: AgentMode
  /** The Triage's prompt version in service. */
  version: number
  /** Whether that prompt describes the category « Achat ». */
  decritAchat: boolean
}

/** Why this Triage hands him nothing, with what to do; null when it does. Pure. */
export function blocage(t: EtatTriageAchats): string | null {
  const ou = `Agents IA › Triage › ${t.boite}`
  if (t.mode === 'off') return `Le Triage de ${t.boite} est à l’arrêt : aucun mail n’arrive à l’agent. À faire : le mettre en service (${ou}).`
  if (t.mode === 'essai') return `Le Triage de ${t.boite} est en essai : il ne transmet rien. À faire : le passer en service (${ou}).`
  if (!t.decritAchat) return `Le Triage de ${t.boite} ne classe aucun mail « Achat » : son prompt en service (v${t.version}) ne décrit pas cette catégorie, les mails d’achat partent ailleurs (Indésirable…). À faire : publier la version livrée de son prompt (${ou} › Prompt).`
  return null
}

/** Pure (tests). `enService`: his skill is not off. */
export function evaluerRelaisAchats(triages: readonly EtatTriageAchats[], enService: boolean): Relais {
  const blocages = triages.map(blocage).filter((x): x is string => x !== null)
  const boites = triages.map((t) => t.boite).join(', ')
  if (!blocages.length) {
    return { source: 'triage', raison: `Le Triage de ${boites} lui transmet chaque mail qu’il classe « Achat », aussitôt trié${enService ? '' : ' (quand l’agent est en service)'}.` }
  }
  // Off: nothing is waited from him, so nothing is asked now — it is said for the day he starts.
  if (!enService) return { source: 'triage', raison: `À l’arrêt. À régler avant de le mettre en service. ${blocages.join(' ')}` }
  return { source: 'bloque', raison: blocages.join(' ') }
}

export async function relaisAchats(): Promise<Relais> {
  const triages: EtatTriageAchats[] = []
  for (const t of ACHATS_TRIAGES) {
    const etat = await lireEtat(t.slug, ETAT_INITIAL)
    const v = versionActive(etat)
    triages.push({ boite: t.boite, mode: etat.mode, version: v.version, decritAchat: promptDecrit(v.prompt, CATEGORIE_ACHAT) })
  }
  return evaluerRelaisAchats(triages, modeSuivi(await lireEtat(ACHATS_SLUG, ACHATS_VERSION_INITIALE)) !== 'off')
}
