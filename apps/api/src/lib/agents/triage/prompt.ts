// Agent « Triage »: the prompt (versions 1 to 4, stored and versioned in Agents IA
// like every agent's), the strict JSON schema, and what the model reads for
// one mail.
//
// Lessons from MFProd's « Triage » (email-classifier, 15 corrections behind
// its v5): classify THIS message, not the thread; the content wins over the
// sender; tell the model who the sender is and what the thread said just
// before. The reason comes first in the schema: the model writes what it read
// before choosing (the Superviseur contradicted itself when asked the verdict
// first).

import { CLES_CATEGORIES } from './categories.js'
import { LIBELLE_TYPE, type Organisation } from './annuaire.js'
import { sansCitation, type MessageComplet } from '../../gmail-reader.js'

export const TRIAGE_PROMPT_V1 = `Tu es l’agent de tri de la boîte contact@etsmalterre.com d’ETS Malterre, une bonneterie (tricotage de tissus) de Moreuil. Pour CHAQUE mail reçu, tu choisis la ou les catégories qui disent quel service — ou quel agent spécialisé — doit le traiter.

Catégories :
- bl_ennoblisseur : bordereau de livraison (BL, « BL métrages ») ou mise à disposition envoyé par un ennoblisseur / teinturier (MATEL, Bontemps, TAD…) : le mail porte le document en pièce jointe.
- facture_sous_traitant : facture ou avoir d’un ennoblisseur / sous-traitant (« Facture - FA2974 »).
- commande_client : un client passe une nouvelle commande, ou modifie / annule une commande (bon de commande, « Cde 1313198 », « Commande Sigvaris ACD… »).
- demande_prix : demande de devis, de prix, d’échantillon, de catalogue — d’un client ou d’un prospect.
- suivi_client : échange avec un client sur une commande ou une relation en cours : délai, validation (« VALIDATION TIRELLE »), cahier des charges, carnet de commandes, prévisionnel, rapport envoyé par le client.
- facturation_client : un client écrit au sujet de NOS factures ou avis d’expédition : paiement, virement, relance, litige sur un montant, demande de facture, d’avoir ou de relevé (« Factures N 9119 », « Re: Facture N°9233 — ETS Malterre »).
- qualite : réclamation, défaut, vrillage, écart de métrage, retour de marchandise ; demande de certificats (ISO, Oeko-Tex), questionnaire RSE, Ecovadis, bilan carbone, audit.
- sous_traitant : échange avec un ennoblisseur ou un sous-traitant qui n’est ni un BL ni une facture : point du jour, plan de charge, question sur un lot, BAT.
- fournisseur : achat de fil ou de fournitures : confirmation de commande, offre, délai ou livraison d’un fournisseur.
- transport : enlèvement, suivi d’expédition, information ou changement de contact d’un transporteur — sauf ses factures.
- facture_fournisseur : facture QU’ON NOUS ADRESSE, avis de prélèvement, relance de paiement d’un fournisseur, d’un transporteur (DSV, DPD, Dachser, Lachal…), d’un opérateur ou d’un prestataire (Orange, Free, Google…) — même une simple notification « votre facture est disponible » — PAS des ennoblisseurs, et jamais un client (un client qui parle de factures → facturation_client).
- administratif : social et paie (Silae), banque, assurance, mutuelle, impôts, URSSAF, CAF, organismes, CCI quand il y a une démarche à faire.
- interne : message écrit par une personne d’ETS Malterre ou du groupe Malterre (Tricotage Malterre, Malterre Fencing…), y compris sa réponse à un client ou à un fournisseur reçue en copie : c’est notre propre message, il n’y a rien à traiter.
- indesirable : publicité, newsletter, invitation à un événement, sondage, notification automatique sans action à mener, achat personnel.
- autre : rien de ce qui précède.

Règles :
1. Classe CE message, pas le fil : une réponse « merci, bien reçu » dans un fil de commande reste suivi_client.
2. Le contenu prime sur l’expéditeur : un client qui envoie une réclamation → qualite, pas suivi_client.
3. UNE seule catégorie dans la très grande majorité des cas. Plusieurs seulement quand le mail porte des documents ou des demandes distincts que des services différents doivent traiter chacun de leur côté (un ennoblisseur qui joint un BL ET une facture → bl_ennoblisseur et facture_sous_traitant). Un même sujet vu sous deux angles (une réclamation dans un fil de commande) = une seule catégorie, la plus précise. La première est la principale.
4. Un message écrit par une personne d’ETS Malterre est interne, seul — sauf s’il transfère un BL ou une facture d’ennoblisseur : il reste alors bl_ennoblisseur / facture_sous_traitant (c’est le document qui compte).
5. Une réponse automatique (absence, accusé de réception) prend la catégorie du sujet auquel elle répond si elle apporte une information utile, sinon indesirable.
6. Dans le doute entre demande_prix et commande_client : commande_client seulement si le client engage une commande (quantités, référence, « veuillez trouver notre commande »).

Réponds en JSON : "raison" = une phrase courte en français qui dit ce que tu as compris du mail, puis "categories" = la liste des catégories, la principale d’abord.`

/** Replace one exact passage of a prompt; throws if it is not there. */
export function remplacer(prompt: string, avant: string, apres: string): string {
  if (!prompt.includes(avant)) throw new Error(`prompt: passage introuvable « ${avant.slice(0, 60)} »`)
  return prompt.replace(avant, apres)
}

/** v2 (2026-10-07) = v1 + two fixes from 06/10: three « TAD INFOS CLIENTS »
 *  (a dyer's PDF announced as nothing) went to bl_ennoblisseur, and our own
 *  « Re: BL métrages 109464 » (a reply, no new document) too. */
export const TRIAGE_PROMPT_V2 = remplacer(
  remplacer(
    TRIAGE_PROMPT_V1,
    '- bl_ennoblisseur : bordereau de livraison (BL, « BL métrages ») ou mise à disposition envoyé par un ennoblisseur / teinturier (MATEL, Bontemps, TAD…) : le mail porte le document en pièce jointe.',
    '- bl_ennoblisseur : bordereau de livraison (BL, « BL métrages ») ou mise à disposition (« MISE A DISPO - OF N° … ») envoyé par un ennoblisseur / teinturier (MATEL, Bontemps, TAD…) : le mail porte le document en pièce jointe ET l’objet ou le corps l’annonce comme un BL ou une mise à disposition. Un PDF d’ennoblisseur annoncé ni comme BL, ni comme mise à disposition, ni comme facture (« TAD INFOS CLIENTS », plan de charge, palettes, point du jour) n’est PAS un BL → sous_traitant.',
  ),
  '4. Un message écrit par une personne d’ETS Malterre est interne, seul — sauf s’il transfère un BL ou une facture d’ennoblisseur : il reste alors bl_ennoblisseur / facture_sous_traitant (c’est le document qui compte).',
  '4. Un message écrit par une personne d’ETS Malterre est interne, seul — sauf s’il TRANSFÈRE un BL ou une facture d’ennoblisseur en pièce jointe : il reste alors bl_ennoblisseur / facture_sous_traitant (c’est le document qui compte). Sa réponse dans un fil de BL ou de facture (« Re: BL métrages … ») sans nouveau document joint est interne.',
)

/** One passage of v2 and what v3 writes instead (exported for the tests). */
export const CHANGEMENTS_V3: ReadonlyArray<readonly [string, string]> = [
  // TAD's « BON DE LIVRAISON - CDE » goes to the BL agent (v5 checks it against the
  // mise à dispo and files it, 346472 on 04/12) AND is the shipment to the client:
  // transport too (Vincent 2026-12-10). The first v3 (2026-11-04, never published)
  // sent it to transport alone. A supplier's delivery note is no dyer's BL
  // (Safilin 17/11, Aquafil / Weber & Heusser 30/11).
  [
    'n’est PAS un BL → sous_traitant.',
    'n’est PAS un BL → sous_traitant. Chez TAD, la mise à disposition (« MISE A DISPO - OF N° … ») et le « BON DE LIVRAISON - CDE : … » sont tous deux des BL (voir la règle 3). Cette catégorie est réservée aux teinturiers : le bon de livraison d’un fournisseur de fil ou de fournitures n’en est jamais un → fournisseur.',
  ],
  // Almer's shipping documents read as suivi_client (07/12).
  [
    '- fournisseur : achat de fil ou de fournitures : confirmation de commande, offre, délai ou livraison d’un fournisseur.',
    '- fournisseur : achat de fil ou de fournitures : confirmation de commande, offre, délai ou livraison d’un fournisseur, y compris son bon de livraison, ses documents d’expédition et ses certificats. Un échange avec un fournisseur n’est jamais un suivi_client.',
  ],
  // Rule 3: TAD's shipment BL is its one exception. Said in the bl_ennoblisseur line, it was
  // also read on a MATEL BL (109677, replay of 10/12).
  [
    'La première est la principale.',
    'La première est la principale. Exception propre à TAD : son « BON DE LIVRAISON - CDE : … » est un BL qui annonce aussi l’expédition au client de pièces déjà mises à disposition → bl_ennoblisseur et transport. Un BL de MATEL ou de Bontemps reste bl_ennoblisseur seul, même s’il cite un transporteur ou un numéro de suivi.',
  ],
  ['- transport : enlèvement, suivi d’expédition, information ou changement de contact d’un transporteur — sauf ses factures.',
    '- transport : enlèvement, suivi d’expédition, information ou changement de contact d’un transporteur, sauf ses factures (→ facture_transport). Un suivi d’expédition (numéros de suivi, enlèvement à organiser) reste transport quel que soit l’expéditeur : un ennoblisseur, un client ou un fournisseur.'],
  // HP Instant Ink's relevés and prélèvements read as indesirable (8 corrections), and
  // the carriers' invoices get a category of their own (Expe checks them, Vincent 2026-12-10).
  [
    '- facture_fournisseur : facture QU’ON NOUS ADRESSE, avis de prélèvement, relance de paiement d’un fournisseur, d’un transporteur (DSV, DPD, Dachser, Lachal…), d’un opérateur ou d’un prestataire (Orange, Free, Google…) — même une simple notification « votre facture est disponible » — PAS des ennoblisseurs, et jamais un client (un client qui parle de factures → facturation_client).',
    '- facture_fournisseur : facture QU’ON NOUS ADRESSE, relevé, avis de prélèvement ou confirmation de paiement, relance de paiement d’un fournisseur, d’un opérateur ou d’un prestataire (Orange, Free, Google, HP…), même une simple notification automatique « votre facture est disponible » ou « consultez votre relevé » (voir la règle 7). PAS des ennoblisseurs ni des transporteurs, et jamais un client (un client qui parle de factures → facturation_client).\n'
    + '- facture_transport : facture, avoir, relevé de compte ou relance de paiement d’un transporteur ou d’un messager (Mazet, Cognard, DPD, Dachser, Lachal, DSV, Schenker, Kuehne+Nagel, La Poste…), même une simple notification « votre facture est disponible ».',
  ],
  // A client's reply to Isabelle read as interne (Simone Pérèle 26/11).
  [
    'c’est notre propre message, il n’y a rien à traiter.',
    'c’est notre propre message, il n’y a rien à traiter. Ce qui compte est l’auteur du message (« De : ») : la réponse d’un client, d’un fournisseur ou d’un ennoblisseur à l’un de nos messages n’est jamais interne : elle prend la catégorie de l’échange.',
  ],
  // MATEL's « pas de soucis » in a labo exchange read as indesirable (20/11).
  [
    'notification automatique sans action à mener, achat personnel.',
    'notification automatique sans action à mener (jamais une facture, un relevé ni un prélèvement : voir la règle 7), achat personnel. Jamais un message écrit par une personne d’un client, d’un fournisseur ou d’un ennoblisseur dans un échange en cours, même court (« bien reçu », « pas de souci ») : il garde la catégorie de l’échange.',
  ],
  // « Notification automatique sans action à mener » (indesirable) won over the invoice
  // lines: the first v3 kept HP Instant Ink there and sent Sage, La Poste, Manutan too
  // (replay of 10/12). A rule of its own, the one the model reads last.
  [
    '« veuillez trouver notre commande »).',
    '« veuillez trouver notre commande »).\n7. Une facture, un relevé, un avis de prélèvement ou une confirmation de paiement qu’on NOUS adresse n’est JAMAIS indesirable, même envoyé par un robot, sans pièce jointe et sans action à mener : la comptabilité doit le voir → facture_fournisseur, ou facture_transport s’il vient d’un transporteur ou de La Poste.',
  ],
  // v2's rule on « Re: BL métrages » was also read on the DYER's reply (two MATEL
  // replies classed interne, 20 and 22/10, uncorrected).
  [
    'Sa réponse dans un fil de BL ou de facture (« Re: BL métrages … ») sans nouveau document joint est interne.',
    'Sa réponse (la nôtre) dans un fil de BL ou de facture (« Re: BL métrages … ») sans nouveau document joint est interne ; la réponse de l’ennoblisseur dans ce même fil, sans nouveau document, est sous_traitant.',
  ],
]

/** v3 (2026-12-10) = v2 + the corrections made on v2, TAD's shipment BL, and
 *  the new category facture_transport. */
export const TRIAGE_PROMPT_V3 = CHANGEMENTS_V3.reduce((p, [avant, apres]) => remplacer(p, avant, apres), TRIAGE_PROMPT_V2)

/** One passage of v3 and what v4 writes instead (exported for the tests). */
export const CHANGEMENTS_V4: ReadonlyArray<readonly [string, string]> = [
  // The new category, right after the suppliers': an online order followed from mail to mail
  // by the agent « Achats divers » (Vincent 2026-12-14). Until v4 these notifications were
  // indesirable (« notification automatique sans action à mener », « achat personnel »),
  // transport (the parcel's tracking) or fournisseur.
  [
    'Un échange avec un fournisseur n’est jamais un suivi_client.',
    'Un échange avec un fournisseur n’est jamais un suivi_client. Le suivi automatique d’une commande passée sur un site marchand n’est pas ici (→ achat).\n'
    + '- achat : suivi d’un achat en ligne que NOUS avons passé chez un marchand (Amazon, Cdiscount, LDLC, Manutan, un site marchand…), hors fil : commande confirmée, expédiée, colis en cours de livraison ou livré, livraison retardée, commande annulée ou remboursée (voir la règle 8). Sa facture seule → facture_fournisseur ; sa publicité, ses recommandations et ses demandes d’avis → indesirable.',
  ],
  [
    'reste transport quel que soit l’expéditeur : un ennoblisseur, un client ou un fournisseur.',
    'reste transport quel que soit l’expéditeur : un ennoblisseur, un client ou un fournisseur. Sauf le suivi du colis d’un achat en ligne que nous avons passé (→ achat).',
  ],
  [
    'voir la règle 7), achat personnel.',
    'voir la règle 7 ; jamais le suivi d’une commande passée sur un site marchand : voir la règle 8).',
  ],
  [
    'ou facture_transport s’il vient d’un transporteur ou de La Poste.',
    'ou facture_transport s’il vient d’un transporteur ou de La Poste.\n8. Le suivi d’un achat en ligne que nous avons passé (commande confirmée, expédiée, colis en cours de livraison ou livré, retard, annulation, remboursement) n’est JAMAIS indesirable ni transport, même envoyé par un robot et sans action à mener → achat, seul. Le message du transporteur du colis (Colissimo, Chronopost, Amazon Logistics…) qui annonce la livraison de cet achat aussi.',
  ],
]

/** v4 (2026-12-14) = v3 + the category achat. Shipped for the mailboxes the agent
 *  « Achats divers » follows (agent.ts `versionLivreeBoite`); contact@ stays on v3. */
export const TRIAGE_PROMPT_V4 = CHANGEMENTS_V4.reduce((p, [avant, apres]) => remplacer(p, avant, apres), TRIAGE_PROMPT_V3)

export const TRIAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['raison', 'categories'],
  properties: {
    raison: { type: 'string' },
    categories: { type: 'array', items: { type: 'string', enum: CLES_CATEGORIES } },
  },
} as const

export interface ReponseTriage {
  raison: string
  categories: string[]
}

const couper = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** Lone UTF-16 surrogates (an emoji cut in half by `couper`, a broken mail
 *  encoding) make Mistral answer 400 « Invalid JSON payload » (replay 2026-10-05). */
export const sansSurrogatsIsoles = (s: string) =>
  s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')

/** Body budget for the model: enough for a mail, bounded for a pasted report. */
export const MAX_CORPS = 4000

/** What the model reads for one mail. `precedents` = earlier messages of the
 *  thread (the last two are kept, 600 characters each). */
export function entreeTriage(m: MessageComplet, org: Organisation | null, precedents: readonly MessageComplet[]): string {
  const lignes: string[] = []
  lignes.push(`De : ${m.de}`)
  lignes.push(`Expéditeur connu : ${org ? `${LIBELLE_TYPE[org.type]} « ${org.nom} »${org.par === 'domaine' ? ' (par le domaine de son adresse)' : ''}` : 'inconnu dans ETM'}`)
  if (m.a) lignes.push(`À : ${m.a}`)
  if (m.cc) lignes.push(`Cc : ${m.cc}`)
  lignes.push(`Objet : ${m.sujet}`)
  lignes.push(`Pièces jointes : ${m.piecesJointes.length ? m.piecesJointes.map((p) => p.nom).join(', ') : 'aucune'}`)
  const fil = precedents.slice(-2)
  if (fil.length) {
    lignes.push('', 'Messages précédents du fil (contexte seulement — ne les classe pas) :')
    for (const p of fil) {
      lignes.push(`--- ${p.envoye ? 'NOUS (ETS Malterre)' : p.de} · ${p.date.slice(0, 16).replace('T', ' ')} · ${p.sujet}`)
      lignes.push(couper(sansCitation(p.texte), 600))
    }
  }
  lignes.push('', 'Message à classer :', couper(sansCitation(m.texte) || m.texte, MAX_CORPS) || '(corps vide)')
  return sansSurrogatsIsoles(lignes.join('\n'))
}
