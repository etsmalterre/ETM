// Agent « Triage » — the categories, ONE list for the prompt's schema, the
// Gmail labels and the web screen (served by GET /api/agents-ia/triage/categories;
// MFProd kept two copies that drifted apart).
//
// A category is « what kind of mail is this, and who should handle it ». The
// model chooses them (one or more per mail), the code never second-guesses
// it. The sub-category (which dyer, which client…) is NEVER the model's: it is
// derived from the sender (annuaire.ts) and from what the agent behind the
// category recognised in the PDF (decision Vincent 2026-10-05).
//
// Adding a category = one entry here + its line in the prompt (prompt.ts, a
// new version from the Prompt tab). Never rename a `cle`: runs and Gmail
// labels keep it.

/** A person's correction stands on this Triage run (a withdrawn one leaves the
 *  history, not the score). ONE definition for every screen that marks a
 *  corrected mail: Agents IA › Exécutions and the console's mail list. */
export const triageCorrige = (run: { evaluation?: { note: string } | null }): boolean => run.evaluation?.note === 'echec'

export interface Categorie {
  cle: string
  libelle: string
  /** One line for the screen (the prompt carries its own definitions). */
  description: string
  /** The agent this category's mails are handed to (slug), if any: by the Triage of a
   *  mailbox that names it in its `cibles` (constantes.ts), never by another. */
  cible?: string
  /** Gmail label nested by sub-category (« Tricobot/BL ennoblisseur/MATEL »). */
  detailGmail?: boolean
}

export const CATEGORIES: readonly Categorie[] = [
  { cle: 'bl_ennoblisseur', libelle: 'BL ennoblisseur', description: 'Bordereau de livraison ou mise à disposition d’un ennoblisseur (MATEL, Bontemps, TAD…).', cible: 'bl-ennoblisseur', detailGmail: true },
  { cle: 'facture_sous_traitant', libelle: 'Facture sous-traitant', description: 'Facture ou avoir d’un ennoblisseur / sous-traitant.', cible: 'factures-ennoblisseur', detailGmail: true },
  { cle: 'commande_client', libelle: 'Commande client', description: 'Nouvelle commande d’un client, ou modification / annulation d’une commande.' },
  { cle: 'demande_prix', libelle: 'Demande de prix', description: 'Demande de devis, de prix, d’échantillon ou de catalogue — client ou prospect.' },
  { cle: 'suivi_client', libelle: 'Suivi client', description: 'Échange avec un client sur une commande en cours : délai, validation, cahier des charges, rapport ou prévisionnel.' },
  { cle: 'facturation_client', libelle: 'Facturation client', description: 'Un client écrit au sujet de NOS factures : paiement, relance, litige, demande de facture, d’avoir ou de relevé.' },
  { cle: 'qualite', libelle: 'Qualité', description: 'Réclamation, défaut, retour, écart de métrage ; demandes de certificats, RSE, audits.' },
  // Handed to Flux Ennoblisseur since 2026-11-05, when its skills Délais and Contrôles read a
  // dyer's reply to the Point du jour. Both were removed on 2026-11-27 (the Point too): such a
  // mail now leaves an « ignoré » run there (« Aucun PDF à lire »), like another sous-traitant's.
  { cle: 'sous_traitant', libelle: 'Échange sous-traitant', description: 'Échange avec un ennoblisseur ou un sous-traitant hors BL et facture : point du jour, plan de charge, question sur un lot.', cible: 'bl-ennoblisseur' },
  { cle: 'fournisseur', libelle: 'Fournisseur', description: 'Achat de fil ou de fournitures : confirmation de commande, offre, délai, livraison d’un fournisseur.' },
  // Since v4 (2026-12-14, Vincent): the notifications of an online purchase we made, apart.
  // Handed to the agent « Achats › Divers » (lib/agents/achats/) by the Triage of a mailbox
  // whose purchases are followed (constantes.ts `cibles`: isabelle@), as a BL is to its agent.
  { cle: 'achat', libelle: 'Achat', description: 'Suivi d’un achat en ligne passé chez un marchand (Amazon, Manutan, LDLC…) : commande confirmée, expédiée, en cours de livraison, livrée, retardée ou annulée.', cible: 'suivi-achats' },
  { cle: 'transport', libelle: 'Transport', description: 'Enlèvement, suivi d’expédition, information d’un transporteur (hors facture).' },
  { cle: 'facture_fournisseur', libelle: 'Facture fournisseur', description: 'Facture, relevé, avis de prélèvement ou relance d’un fournisseur ou prestataire (hors sous-traitants et transporteurs).' },
  // Since v3 (2026-12-10): the carriers' invoices apart, the ones Expe › Transporteurs checks.
  // Handed to Expe's agent « Transport » since 2026-12-11 (Vincent): each PDF of a carrier
  // of the annuaire is dropped in Expe › Transporteurs › Factures as « Ajouter une facture »
  // does (factures-transport/recevoir.ts); a sender who is no carrier is not handed over.
  // Carriers are asked to write to contact@. The versions before v3 put these in facture_fournisseur.
  { cle: 'facture_transport', libelle: 'Facture transport', description: 'Facture, avoir, relevé ou relance d’un transporteur (Mazet, Cognard, DPD, Dachser…).', cible: 'factures-transport' },
  { cle: 'administratif', libelle: 'Administratif', description: 'Social, paie, banque, assurance, impôts, organismes (URSSAF, CAF, mutuelle…).' },
  { cle: 'interne', libelle: 'Interne', description: 'Message d’une personne d’ETS Malterre ou du groupe.' },
  { cle: 'indesirable', libelle: 'Indésirable', description: 'Publicité, newsletter, invitation, notification sans action à mener.' },
  { cle: 'autre', libelle: 'Autre', description: 'Rien de ce qui précède.' },
]

export const CLES_CATEGORIES = CATEGORIES.map((c) => c.cle)

export function categorie(cle: string): Categorie | undefined {
  return CATEGORIES.find((c) => c.cle === cle)
}

/** Whether a Triage prompt describes a category: its own line « - cle : … » in the list
 *  the model chooses from (prompt.ts). A key the prompt does not describe stays in the
 *  schema's enum, but the model is never told when to choose it (isabelle@ ran its first
 *  prompt, without « achat », while the agent behind waited: achats/relais.ts). Pure. */
export function promptDecrit(prompt: string, cle: string): boolean {
  return new RegExp(`^\\s*- ${cle} :`, 'm').test(prompt)
}

/** Known keys, deduplicated, in the given order; « autre » when nothing is left. */
export function normaliserCategories(cles: readonly unknown[]): string[] {
  const out: string[] = []
  for (const c of cles) if (typeof c === 'string' && categorie(c) && !out.includes(c)) out.push(c)
  return out.length ? out : ['autre']
}

/** Under one Tricobot/ folder in Gmail: never a bare name that clashes with a
 *  system label (MFProd's « Spam » broke every tick for 17 h). The labels are
 *  Tricobot's, not the ERP's (Vincent 2026-12-13): « ETM/ » until then. */
export const LIBELLE_RACINE = 'Tricobot'

/** The root the agents' labels had until 2026-12-13. Runs stored before the
 *  rename keep these names (`resultat.libelles`); the mailboxes are moved by
 *  scripts/renommer-libelles-tricobot.ts. */
export const ANCIENNE_RACINE = 'ETM'

/** A label name as it stands today: « ETM » / « ETM/… » becomes « Tricobot » /
 *  « Tricobot/… », anything else is returned unchanged. Every name read back
 *  from a stored run goes through it before Gmail is asked for it (assurerLibelle
 *  would CREATE a missing « ETM/X »). Pure. */
export function libelleActuel(nom: string): string {
  if (nom === ANCIENNE_RACINE) return LIBELLE_RACINE
  if (nom.startsWith(`${ANCIENNE_RACINE}/`)) return `${LIBELLE_RACINE}${nom.slice(ANCIENNE_RACINE.length)}`
  return nom
}

/** The Gmail label of a category on one mail. A « / » in a company name would
 *  nest one level deeper: replaced. */
export function libelleGmail(c: Categorie, sousCategorie: string | null): string {
  const base = `${LIBELLE_RACINE}/${c.libelle}`
  if (!c.detailGmail) return base
  return `${base}/${(sousCategorie || 'Inconnu').replace(/\//g, '-').trim() || 'Inconnu'}`
}
