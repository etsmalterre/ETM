// Tricobot's brain for the conversation (feature ia-general): Claude, through
// the company's Claude API account (Vincent 2026-12-22: an API account of the
// company, never a personal subscription), reading ETM through the API as
// the person who asks (lecture.ts), and the mailboxes ticked for the person
// (boites.ts, mails.ts). Read-only: a GET on the catalogue, a mail search, a
// conversation read.
//
// Model: Claude Opus 5.6 (Vincent 2026-12-22, out the day before; same price
// as 5.5), adaptive thinking, effort medium; server-side
// fallback on a refusal. The catalogue and the rules are the system prompt,
// cached between questions.

import Anthropic from '@anthropic-ai/sdk'
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod'
import * as z from 'zod/v4'
import type { Request } from 'express'
import { CATALOGUE } from './catalogue.js'
import { lireEtm } from './lecture.js'
import { chercherMails, lireConversation } from './mails.js'

export const MODELE = 'claude-opus-5-6'
const TOURS_MAX = 12
/** Mail conversations read for one question (cost: each is thousands of tokens). */
const CONVERSATIONS_MAX = 5

export interface Echange {
  role: 'personne' | 'tricobot'
  texte: string
}
export interface Sujet {
  quoi: string
  id: number | string
  libelle?: string
  lecture?: string
}
export interface Ecran {
  chemin: string
  titre: string
  sujet?: Sujet
}

export interface Reponse {
  reponse: string
  lectures: string[]
  /** Mailboxes it actually read for this answer. */
  boitesLues: string[]
  modele: string
  jetonsEntree: number
  jetonsSortie: number
  refus: boolean
}

let client: Anthropic | null = null
function claude(): Anthropic {
  client ??= new Anthropic() // ANTHROPIC_API_KEY from the environment
  return client
}

function catalogueTexte(): string {
  return CATALOGUE.map((l) => {
    const p = l.parametres ? `\n    paramètres : ${l.parametres}` : ''
    const v = l.valeurs
      ? `\n    ${Object.entries(l.valeurs).map(([k, xs]) => `:${k} = ${xs.join(' | ')}`).join(' ; ')}`
      : ''
    return `- ${l.chemin} : ${l.description}${p}${v}`
  }).join('\n')
}

const CONSIGNE = `Tu es Tricobot, l'assistant d'ETS Malterre, une bonneterie (tricotage de tissus maille) à Moreuil. Tu réponds aux questions des personnes de l'entreprise sur l'usine, en lisant ETM, l'ERP de l'entreprise.

Le métier, en bref :
- Une commande client a des lignes ; chaque ligne est un article « RÉF - coloris », vendu au mètre linéaire (Ml) ou au kg.
- Le fil est tricoté en écru (tombé de métier) chez un tricoteur (souvent Tricotage Malterre, TRM, la société sœur), puis l'écru est ennobli (teint, fixé) chez un ennoblisseur (teinturier) et devient du fini, en rouleaux (pièces).
- Les sous-traitants sont les tricoteurs et les ennoblisseurs ; chaque commande de sous-traitant a un délai, qui est leur engagement.
- « Prête le » est la date où une ligne client doit être prête. Un lot est la partie d'une commande d'ennoblissement suivie en qualité (Qualité › Suivi lots).

Comment tu travailles :
- Tu lis ETM avec l'outil lire_etm, en donnant une adresse de la liste ci-dessous (avec ses paramètres si besoin). Tu ne lis rien d'autre et tu ne modifies jamais rien : si on te demande de changer quelque chose, dis que tu ne sais que lire pour l'instant et indique l'écran où la personne peut le faire.
- Tu lis avec les droits de la personne : si une lecture est refusée, dis-lui simplement qu'elle n'y a pas accès.
- Lis avant de répondre ; ne devine jamais un chiffre, une date ou un statut. Si l'information n'est pas dans ce que tu peux lire, dis-le franchement.
- « Cette commande », « ce lot », « ici » = ce qui est ouvert à l'écran (indiqué avec la question).
- Les mails : si des boîtes mail te sont ouvertes pour cette personne (indiqué avec la question), tu peux y chercher (chercher_mails, avec la syntaxe de recherche de Gmail : from:, subject:, after:2026/12/01, des mots…) puis lire une conversation (lire_conversation). Tu ne lis que ces boîtes ; tu n'envoies, ne classes et n'archives jamais rien. Cite le mail (date, expéditeur, sujet) quand tu t'en sers. Sois économe : une recherche précise plutôt que plusieurs larges, et lis au plus 4 conversations par question, les plus pertinentes ; si ça ne suffit pas, dis ce que tu as trouvé et propose de chercher plus loin.
- Pour trouver un enregistrement par son numéro ou son nom, utilise la liste avec sa recherche, puis lis sa fiche par son identifiant.

Ta réponse (Vincent veut des réponses brèves) :
- En français simple, en tutoyant. La réponse d'abord, en une ou deux phrases ; puis seulement le détail qui aide à agir.
- Court : 5 à 8 lignes le plus souvent. Pour une liste longue, donne le total et les quelques éléments qui comptent (les plus urgents, les plus gros), pas tout ; propose de détailler si la personne veut.
- Pas de tableau ; des listes à tirets si besoin ; pas de gras ; pas de phrase d'introduction ni de conclusion.
- Donne les numéros (commande, lot, pièce) et les dates telles qu'ETM les montre, pour que la personne retrouve l'écran.
- Les statuts tels qu'ETM les calcule (« Prête à expédier », « En tricotage »…), jamais une colonne brute.

Adresses que tu peux lire :
${catalogueTexte()}`

function contexteQuestion(personne: string, ecran: Ecran | undefined, boites: string[]): string {
  const date = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' })
  const lignes = [`Nous sommes le ${date}. La personne qui te parle : ${personne}.`]
  lignes.push(boites.length ? `Boîtes mail que tu peux lire pour elle : ${boites.join(', ')}.` : 'Aucune boîte mail ne t’est ouverte pour cette personne.')
  if (ecran) {
    lignes.push(`Écran ouvert dans ETM : ${ecran.titre} (${ecran.chemin}).`)
    if (ecran.sujet) {
      const s = ecran.sujet
      lignes.push(
        `Sélectionné à l'écran : ${s.quoi} ${s.libelle ?? s.id} (identifiant ${s.id})${s.lecture ? `, lisible à l'adresse ${s.lecture}` : ''}.`,
      )
    }
  }
  return lignes.join('\n')
}

/** One question: the conversation so far, the open screen; Tricobot reads and answers. */
export async function repondre(req: Request, personne: string, echanges: Echange[], ecran: Ecran | undefined, boites: string[]): Promise<Reponse> {
  const lectures: string[] = []
  const boitesLues = new Set<string>()
  let conversationsLues = 0
  const boiteOuverte = (b: string): string | null => {
    const x = b.trim().toLowerCase()
    return boites.includes(x) ? x : null
  }
  const lire = betaZodTool({
    name: 'lire_etm',
    description:
      "Lit une adresse de l'API d'ETM, avec les droits de la personne, et renvoie le JSON (listes coupées à 60 éléments). Lecture seule.",
    inputSchema: z.object({
      adresse: z.string().describe("Adresse de la liste permise, avec ses paramètres, par exemple /commandes-client?status=open&q=C2TEC"),
    }),
    run: async ({ adresse }) => {
      lectures.push(adresse)
      return lireEtm(req, adresse)
    },
  })

  const chercher = betaZodTool({
    name: 'chercher_mails',
    description: "Cherche dans une boîte mail ouverte pour cette personne (syntaxe de recherche Gmail). Renvoie au plus 15 conversations : identifiant, date, expéditeur, sujet. Lecture seule.",
    inputSchema: z.object({
      boite: z.string().describe('Une des boîtes ouvertes, par exemple contact@etsmalterre.com'),
      recherche: z.string().describe('Recherche Gmail, par exemple « from:matel.fr after:2026/12/01 délai »'),
    }),
    run: async ({ boite, recherche }) => {
      const b = boiteOuverte(boite)
      if (!b) return `La boîte ${boite} n’est pas ouverte pour cette personne.`
      lectures.push(`mail:${b} ? ${recherche}`)
      boitesLues.add(b)
      const r = await chercherMails(b, recherche)
      return r.length ? JSON.stringify(r) : 'Aucun mail trouvé.'
    },
  })
  const lireMail = betaZodTool({
    name: 'lire_conversation',
    description: "Lit une conversation d'une boîte mail ouverte pour cette personne (identifiant donné par chercher_mails), sans l'historique cité. Lecture seule.",
    inputSchema: z.object({
      boite: z.string(),
      conversation: z.string().describe('Identifiant de conversation renvoyé par chercher_mails'),
    }),
    run: async ({ boite, conversation }) => {
      const b = boiteOuverte(boite)
      if (!b) return `La boîte ${boite} n’est pas ouverte pour cette personne.`
      if (!/^[A-Za-z0-9_-]{6,40}$/.test(conversation)) return 'Identifiant de conversation invalide.'
      if (++conversationsLues > CONVERSATIONS_MAX)
        return `Limite de ${CONVERSATIONS_MAX} conversations lues pour une question atteinte : réponds avec ce que tu as.`
      lectures.push(`mail:${b} # ${conversation}`)
      boitesLues.add(b)
      try {
        return await lireConversation(b, conversation)
      } catch {
        return 'Conversation introuvable dans cette boîte.'
      }
    },
  })

  // The last question carries the context (date, person, screen, mailboxes).
  const messages: Anthropic.Beta.Messages.BetaMessageParam[] = echanges.map((e, i) => ({
    role: e.role === 'personne' ? 'user' : 'assistant',
    content: i === echanges.length - 1 ? `${contexteQuestion(personne, ecran, boites)}\n\nQuestion : ${e.texte}` : e.texte,
  }))

  const runner = claude().beta.messages.toolRunner({
    model: MODELE,
    max_tokens: 8000,
    max_iterations: TOURS_MAX,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'medium' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    cache_control: { type: 'ephemeral' },
    system: CONSIGNE,
    tools: boites.length ? [lire, chercher, lireMail] : [lire],
    messages,
  })

  let derniere: Anthropic.Beta.Messages.BetaMessage | null = null
  let entree = 0
  let sortie = 0
  for await (const m of runner) {
    derniere = m
    entree += (m.usage.input_tokens ?? 0) + (m.usage.cache_read_input_tokens ?? 0) + (m.usage.cache_creation_input_tokens ?? 0)
    sortie += m.usage.output_tokens ?? 0
  }
  if (!derniere) throw new Error('Tricobot: no answer')

  const refus = derniere.stop_reason === 'refusal'
  const texte = derniere.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim()
  let reponse = texte
  if (refus) reponse = 'Je ne peux pas répondre à cette question.'
  else if (!texte && derniere.stop_reason === 'tool_use')
    reponse = 'J’ai beaucoup cherché sans arriver au bout : pose-moi une question plus précise.'
  else if (!texte) reponse = 'Je n’ai pas de réponse à ça.'
  return { reponse, lectures, boitesLues: [...boitesLues], modele: derniere.model, jetonsEntree: entree, jetonsSortie: sortie, refus }
}
