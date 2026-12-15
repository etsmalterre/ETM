// Shapes of GET /api/tricobot/conversation (apps/api/src/lib/tricobot-conversation.ts).

export type RunStatut =
  | 'ecrit' | 'simule' | 'a_verifier' | 'verifie' | 'deja_importe' | 'ignore' | 'erreur' | 'trie'
  | 'points_a_voir' | 'rien_a_signaler' | 'mail_envoye'

export type Mode = 'off' | 'essai' | 'actif'

export interface Avis {
  note: 'reussite' | 'echec'
  commentaire: string
  par: string
  le: string
}

export interface Triage {
  runId: string
  statut: RunStatut
  mode: Mode
  erreur: string | null
  categories: string[]
  categoriesAgent: string[]
  sousCategories: Record<string, string | null>
  raison: string
  organisation: { type: string; nom: string } | null
  piecesJointes: string[]
  transmissions: Array<{
    agent: string
    nom: string
    statut: 'transmis' | 'deja_traite' | 'non_transmis' | 'erreur'
    raison: string | null
    runs: Array<{ id: string; statut: string; resume: string }>
  }>
  corrections: Array<{ avant: string[]; apres: string[]; commentaire: string; par: string; le: string }>
  cheminCorrection: string
  /** Absent from an API older than 2026-12-05: then an « actif » run hands over. */
  correctionTransmet?: boolean
  lien: string
}

export interface Bl {
  runId: string
  statut: RunStatut
  mode: Mode
  resume: string
  erreur: string | null
  typeDocument: string | null
  bordereau: string | null
  commande: string | null
  lot: string | null
  pieces: Array<{ numero: string; poids: number | null; metrage: number | null; observations: string; statut: string | null }>
  totaux: { pieces: number | null; poids: number | null; metrage: number | null } | null
  controles: Array<{ gravite: string; message: string }>
  evaluation: Avis | null
  verification: { commentaire: string; par: string; le: string } | null
  cheminEvaluation: string
  cheminVerifie: string
  lien: string
  lienCommande: string | null
}

export interface LigneFacture {
  id: number | null
  designation: string
  lot: string
  quantite: number | null
  unite: string
  prixUnitaire: number | null
  montant: number | null
  prixAttendu: number | null
  verdict: 'conforme' | 'ecart' | 'info'
  nature: 'reel' | 'non_verifie' | null
  ecartMontant: number
  controles: string[]
  verdictFinal: 'conforme' | 'ecart' | null
  avis: Avis | null
}

export interface Facture {
  runId: string
  statut: RunStatut
  mode: Mode
  resume: string
  erreur: string | null
  idFacture: number | null
  numero: string | null
  fournisseur: string | null
  date: string | null
  totalHt: number | null
  statutFacture: 'conforme' | 'ecarts' | null
  ecartMontant: number
  traitement: string | null
  traitePar: string | null
  controles: string[]
  lignes: LigneFacture[]
  lien: string
  lienRun: string
}

/** « Achats divers »: what Tricobot read in one purchase mail and what he asks
 *  (apps/api/src/lib/agents/achats/agent.ts `VuePointAchat`). */
export interface PointAchat {
  id: number
  messageId: string
  threadId: string
  mailLe: string
  sujet: string
  decision: 'saisie' | 'aide'
  etat: 'attente' | 'enregistre' | 'refuse' | 'laisse' | 'corrige'
  /** What he waits for now, null when nothing. */
  question: 'saisie' | 'aide' | 'discernement' | null
  /** « Switch PoE : expédié le 13/12/2026 ». */
  phrase: string
  /** The same in two parts (absent from an older API): what was bought, and the one piece of
   *  information taken from the mail. */
  objet?: string
  information?: string
  doutes: string[]
  /** An aide he could still write (there is a purchase to put it on). */
  applicable: boolean
  /** Written alone (autonomie). */
  seul: boolean
  archive: boolean
  lecture: {
    marchand: string
    numeroCommande: string
    articles: Array<{ designation: string; quantite: number | null }>
    montant: number | null
    dateEvenement: string | null
    livraisonPrevue: string | null
    transporteur: string
    suivi: string
  }
  achat: { id: number; designation: string; marchand: string; statut: string } | null
  commentaire: string | null
  reponduPar: string | null
  reponduLe: string | null
}

/** The answers POST /api/tricobot/achats/:id/reponse takes. */
export type ReponseAchat =
  | { type: 'oui' }
  | { type: 'non'; pourquoi: string }
  /** On a doubt. `justifie`: was he right not to handle this mail alone (asked first). */
  | { type: 'appliquer'; justifie?: boolean; commentaire?: string }
  | { type: 'laisser'; justifie?: boolean; commentaire?: string }
  | { type: 'discernement'; justifie: boolean; commentaire?: string }
  | { type: 'corriger'; pourquoi: string }

/** Tricobot ON a mail he handled (Vincent 2026-12-15), as the API words it
 *  (apps/api lib/agents/flux-ennoblisseur/presence-mail.ts): the extension only draws it.
 *  `attend`: a person has something to do in ETM; `fait`: handled, nothing to do. */
export interface Presence {
  etat: 'attend' | 'fait'
  /** `attend` only: this person can do it, so Tricobot comes over the mail. */
  pourToi: boolean
  titre: string
  /** What he did with the mail. */
  lignes: string[]
  /** What he asks, null when nothing. */
  consigne: string | null
  /** Where the work is done in ETM (a path of the ERP). */
  lien: { libelle: string; chemin: string } | null
  /** He archived the mail himself. */
  archive: boolean
}

/** The presence the page shows: the mail it stands on, and its link made absolute by the worker. */
export interface PresenceAffichee extends Presence {
  messageId: string
  url: string | null
}

export interface Message {
  id: string
  threadId: string
  de: string
  sujet: string
  date: string
  triage: Triage | null
  bl: Bl[]
  factures: Facture[]
  /** Absent from an API older than the agent « Achats divers » (2026-12-14). */
  achats?: PointAchat[]
  /** Absent from an API older than 2026-12-15. */
  presence?: Presence | null
}

export interface Categorie {
  cle: string
  libelle: string
  description: string
  agent: string | null
}

export interface Conversation {
  boite: string | null
  suivie: boolean
  messages: Message[]
  categories: Categorie[]
  /** `achats`: the caller may answer Tricobot on this mailbox's purchase mails (its readers). */
  droits: { corrigerTriage: boolean; piloter: boolean; factures: boolean; achats?: boolean; reception?: boolean }
  /** Dev API only: this is the caller's own mailbox, where « Essai de dev » has the agent
   *  « Achats divers » read the open mail. Never sent by production. */
  essai?: boolean
}

/** What the content script saw in Gmail for the open conversation. */
export interface GmailContext {
  /** The Gmail account of the tab (contact@…, isabelle@…), when readable. */
  mailbox: string | null
  threadId: string | null
  messageIds: string[]
  subject: string | null
}

/** GET /api/tricobot/fil — one mail of the thread, as a chat bubble. */
export interface MessageFil {
  id: string
  de: string
  a: string
  cc: string
  date: string
  /** Sent by someone of the Malterre group: the bubble goes to the right. */
  interne: boolean
  texte: string
  /** The quoted history of a reply was cut (the full mail stays in Gmail). */
  coupe: boolean
  piecesJointes: Array<{ n: number; nom: string; mimeType: string; taille: number }>
}
