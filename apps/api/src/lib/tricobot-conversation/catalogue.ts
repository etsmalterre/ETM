// The addresses Tricobot may read (feature ia-general, 2026-12-22). Each one
// is a GET of the MPS API that a screen already calls, read for side effects
// before it was listed: none of these writes anything (the bell,
// /abonnements/notifications, rewrites `tache_rouge` on every call: never list
// it). Nothing outside this list is reachable (lecture.ts).
//
// ⚠️ Most of these routes check NO right themselves (no global guard: the
// screens hide the menus, the GET answers anyone logged in). So each entry
// names what the person must hold — the screen that shows it, or the key the
// route's own screen needs — and lecture.ts checks it before the call.
// Rights follow the person because of THIS list, not because of the routes.
//
// Left out on purpose: the bell (writes), /stock/potentiel (the heaviest
// route), PDFs, files, e-mail defaults, lookups, everything RH and console.

import type { PermissionKey } from '../permission-keys.js'

export type Acces =
  /** The person can open this screen of the menu (Écrans). */
  | { ecran: [menu: string, ecran: string] }
  /** The person holds this permission key. */
  | { permission: PermissionKey }
  /** Admins only. */
  | { admin: true }

export interface Lecture {
  /** Path under /api, `:name` for a segment. */
  chemin: string
  /** What it returns, in business words, for the model. */
  description: string
  /** Query-string parameters, in words. */
  parametres?: string
  /** A segment with a fixed set of values. */
  valeurs?: Record<string, string[]>
  /** Any one of these lets the person read it. */
  acces: Acces[]
}

const COMMANDES: Acces[] = [{ ecran: ['/clients', '/clients/commandes'] }]
const DEVIS: Acces[] = [{ ecran: ['/clients', '/clients/devis'] }]
const EXPEDITIONS: Acces[] = [{ ecran: ['/clients', '/clients/expeditions'] }]
const FACTURATION: Acces[] = [{ ecran: ['/clients', '/clients/facturation'] }]
const CLIENTS: Acces[] = [{ ecran: ['/clients', '/clients/gestion'] }, ...COMMANDES]
const SST: Acces[] = [
  { ecran: ['/sous-traitants', '/sous-traitants/ennoblissement'] },
  { ecran: ['/sous-traitants', '/sous-traitants/tricotage'] },
]
const SST_GESTION: Acces[] = [{ ecran: ['/sous-traitants', '/sous-traitants/gestion'] }, ...SST]
const SST_FACTURES: Acces[] = [{ ecran: ['/sous-traitants', '/sous-traitants/factures'] }]
const FIL_COMMANDES: Acces[] = [{ ecran: ['/fils', '/fils/commandes'] }]
const FIL_REFS: Acces[] = [{ ecran: ['/fils', '/fils/references'] }]
const FIL_STOCK: Acces[] = [{ ecran: ['/fils', '/fils/stock'] }]
const FOURNISSEURS: Acces[] = [{ ecran: ['/fils', '/fils/gestion'] }, ...FIL_COMMANDES]
const ECRU_REFS: Acces[] = [{ ecran: ['/tombe-metier', '/tombe-metier/references'] }]
const ECRU_STOCK: Acces[] = [{ ecran: ['/tombe-metier', '/tombe-metier/stock'] }]
const FINI_REFS: Acces[] = [{ ecran: ['/finis', '/finis/references'] }]
const FINI_STOCK: Acces[] = [{ ecran: ['/finis', '/finis/stock'] }]
const ETUDES: Acces[] = [{ ecran: ['/finis', '/finis/etudes-coloris'] }]
const LOTS: Acces[] = [{ ecran: ['/qualite', '/qualite/suivi-lots'] }]
const PROSPECTS: Acces[] = [{ ecran: ['/prospects', '/prospects/demandes'] }]
const ENTREPRISES: Acces[] = [{ ecran: ['/reseau', '/reseau/entreprises'] }]

export const CATALOGUE: Lecture[] = [
  // ── Clients › Commandes ────────────────────────────────────────────────
  {
    chemin: '/commandes-client',
    description: 'Liste des commandes clients ETM : n°, client, montant, avancement, urgence et action à faire, départ, statuts des lignes.',
    parametres: 'q (n° de commande exact si chiffres, sinon nom du client ou réf article) ; status = open (en cours, défaut conseillé) | terminee | all ; limit (défaut 100) ; urgency_in = late,soon',
    acces: COMMANDES,
  },
  {
    chemin: '/commandes-client/:id',
    description: 'Fiche complète d’une commande client (par identifiant, pas par n°) : en-tête, client, adresses, lignes avec statut calculé, « Prête le », affectation, lancement, étude coloris.',
    acces: COMMANDES,
  },
  {
    chemin: '/commandes-client/du-jour',
    description: 'Commandes prises un jour donné, avec montant HT.',
    parametres: 'date = AAAAMMJJ (défaut aujourd’hui)',
    acces: [{ permission: 'dashboard_commandes_jour' }],
  },
  { chemin: '/commandes-client/urgency-counts', description: 'Nombre de commandes ouvertes en retard / à moins de 3 jours.', acces: COMMANDES },
  { chemin: '/commandes-client/:id/historique', description: 'E-mails envoyés pour la commande (confirmation, proforma…), avec destinataires.', acces: COMMANDES },
  { chemin: '/commandes-client/:id/factures', description: 'Factures, avoirs et proformas liés à la commande.', acces: COMMANDES },
  { chemin: '/commandes-client/lignes/:lineId/reports', description: 'Reports de date d’une ligne de commande (ancienne et nouvelle date, motif, imputable, par qui).', acces: COMMANDES },
  { chemin: '/commandes-client/:id/lignes/:ligneId/pieces', description: 'Pièces réservées à une ligne, et pièces disponibles de même réf et coloris.', acces: COMMANDES },
  { chemin: '/commandes-client/:id/lignes/:ligneId/expeditions', description: 'Expéditions qui ont emporté des pièces de la ligne, avec les rouleaux.', acces: COMMANDES },

  // ── Clients › Devis, Expéditions, Facturation, Gestion ─────────────────
  {
    chemin: '/devis',
    description: 'Liste des devis (clients et prospects) : n°, date, expiration, total, commande liée.',
    parametres: 'q ; status = open | terminee | all ; limit',
    acces: DEVIS,
  },
  { chemin: '/devis/:id', description: 'Fiche d’un devis : client ou prospect, lignes avec prix.', acces: DEVIS },
  {
    chemin: '/expeditions',
    description: 'Liste des expéditions : client, transporteur, facturée ou non, rouleaux, poids, métrage.',
    parametres: 'bucket = formelle (rouleaux) | divers ; q ; state = all | facture | nonfacture ; limit',
    acces: EXPEDITIONS,
  },
  {
    chemin: '/expeditions/:kind/:id',
    description: 'Détail d’une expédition : client, commande, transporteur, adresse, factures, lignes et rouleaux.',
    valeurs: { kind: ['formelle', 'divers'] },
    acces: EXPEDITIONS,
  },
  {
    chemin: '/factures',
    description: 'Liste des factures (def) ou proformas (prov) ETM : HT, TVA, TTC, envoyée.',
    parametres: 'status = def | prov ; type = all | facture | avoir ; q ; limit',
    acces: FACTURATION,
  },
  {
    chemin: '/factures/:kind/:id',
    description: 'Fiche d’une facture ou proforma : lignes, TVA, totaux, échéance, paiement.',
    valeurs: { kind: ['def', 'prov'] },
    acces: FACTURATION,
  },
  { chemin: '/clients', description: 'Tous les clients ETM (nom, téléphone, interne, archivé). Pour trouver l’identifiant d’un client.', acces: CLIENTS },
  { chemin: '/clients/:id', description: 'Fiche client : coordonnées, conditions de paiement, remises, commentaire (procédures), adresses, contacts.', acces: CLIENTS },
  {
    chemin: '/clients/:id/historique',
    description: 'Lignes commandées par le client, avec prix (sans q : les 120 dernières commandes).',
    parametres: 'q (réf, coloris ou n°)',
    acces: CLIENTS,
  },
  { chemin: '/clients/:id/stats', description: 'Achats du client par référence et par année.', acces: CLIENTS },
  { chemin: '/clients/:id/references', description: 'Catalogue du client : ses réfs et celles de Malterre, coloris, tarifs et contrats.', parametres: 'archivees = 1', acces: CLIENTS },

  // ── Sous-traitants ──────────────────────────────────────────────────────
  {
    chemin: '/commandes-sous-traitant',
    description: 'Commandes aux sous-traitants (ennoblisseurs, tricoteurs) : statut ou étape, montant, délai le plus proche, action à faire.',
    parametres:
      'famille = ennoblissement | tricotage ; q (texte ou n°) ; sous_traitant (identifiant) ; status = open | terminee | all | non_envoye | attente_delai | en_cours | en_controle | soumis | en_reprise ; urgency_in = late,soon ; limit',
    acces: SST,
  },
  { chemin: '/commandes-sous-traitant/:id', description: 'Détail d’une commande de sous-traitant : lignes, prix, délais et reports, rouleaux, lots reçus, urgence, commandes clients servies.', acces: SST },
  { chemin: '/commandes-sous-traitant/urgency-counts', description: 'Nombre de commandes de sous-traitants rouges.', parametres: 'famille', acces: SST },
  { chemin: '/commandes-sous-traitant/:id/historique', description: 'E-mails de la commande et réponses aux soumissions.', acces: SST },
  { chemin: '/commandes-sous-traitant/:id/journal', description: 'Journal de la commande et de ses lots : qui a fait quoi, quand.', acces: SST },
  { chemin: '/sous-traitants', description: 'Tous les sous-traitants. Pour trouver l’identifiant d’un sous-traitant.', acces: SST_GESTION },
  { chemin: '/sous-traitants/:id', description: 'Fiche d’un sous-traitant : adresses, contacts.', acces: SST_GESTION },
  { chemin: '/sous-traitants/relances', description: 'Nombre de dossiers à relancer par sous-traitant.', acces: SST_GESTION },
  { chemin: '/sous-traitants/:id/delais', description: 'Délais standards et fermetures d’un sous-traitant.', acces: SST_GESTION },
  {
    chemin: '/sous-traitants/:id/qualite-service',
    description: 'Qualité de service d’un sous-traitant : temps de réponse, respect des délais.',
    parametres: 'depuis = AAAA-MM-JJ (défaut un an)',
    acces: SST_GESTION,
  },
  { chemin: '/factures-sst', description: 'Factures des ennoblisseurs contrôlées : écarts, statut.', parametres: 'vue = a_traiter | en_reclamation | tout', acces: SST_FACTURES },
  { chemin: '/factures-sst/:id', description: 'Une facture d’ennoblisseur : facturé contre attendu.', acces: SST_FACTURES },

  // ── Fils ────────────────────────────────────────────────────────────────
  {
    chemin: '/commandes-fil',
    description: 'Commandes de fil : fournisseur, kg, montant, étape, urgence.',
    parametres: 'q ; fournisseur (identifiant) ; etat = en_cours | attente | terminee | all',
    acces: FIL_COMMANDES,
  },
  { chemin: '/commandes-fil/:id', description: 'Fiche d’une commande de fil : lignes, lots, délais et reports, réservations.', acces: FIL_COMMANDES },
  { chemin: '/fournisseurs', description: 'Fournisseurs de fil.', acces: FOURNISSEURS },
  { chemin: '/fournisseurs/:id', description: 'Fiche d’un fournisseur de fil : contacts, fils et prix, commandes.', acces: FOURNISSEURS },
  { chemin: '/references-fil', description: 'Catalogue des fils, avec prix au kg.', acces: FIL_REFS },
  { chemin: '/references-fil/:id', description: 'Fiche d’un fil : variantes, prix, stock, commandes, offres.', acces: FIL_REFS },
  { chemin: '/references-fil/:id/utilisation', description: 'Écrus qui utilisent ce fil.', parametres: 'colori', acces: FIL_REFS },
  {
    chemin: '/stock/fil',
    description: 'Lots de fil en stock.',
    parametres: 'fournisseur ; q ; termine = all (lots épuisés compris)',
    acces: FIL_STOCK,
  },
  {
    chemin: '/stock/fil/etat',
    description: 'Pour un fil et un coloris : en stock, commandé, besoin, réservé, disponible.',
    parametres: 'ref_fil et colori_fil (identifiants, obligatoires)',
    acces: FIL_STOCK,
  },
  { chemin: '/stock/fil/:id', description: 'Un lot de fil et ses certificats.', acces: FIL_STOCK },
  { chemin: '/stock/fil/:id/reservations', description: 'Répartition d’un lot de fil entre les commandes.', acces: FIL_STOCK },

  // ── Tombé de métier (écru) ──────────────────────────────────────────────
  { chemin: '/references-ecru', description: 'Références de tombé de métier (écru).', parametres: 'archived = 1', acces: ECRU_REFS },
  { chemin: '/references-ecru/:id', description: 'Fiche technique d’un écru : fils, machine, coûts.', acces: ECRU_REFS },
  { chemin: '/references-ecru/:id/finis', description: 'Finis issus de cet écru.', acces: ECRU_REFS },
  {
    chemin: '/stock/ecru',
    description: 'Rouleaux écru ETM en stock.',
    parametres: 'statut = disponible | teinture | tous ; second_choix = 1 ; q',
    acces: ECRU_STOCK,
  },
  { chemin: '/stock/ecru/par-reference/:refId', description: 'Stock écru d’une référence, par coloris.', acces: ECRU_STOCK },
  { chemin: '/stock/ecru/suivi', description: 'Histoire d’une pièce, de l’écru au fini.', parametres: 'numero (n° de pièce exact, obligatoire)', acces: [...ECRU_STOCK, ...FINI_STOCK] },
  { chemin: '/stock/ecru/:id', description: 'Un rouleau écru.', acces: ECRU_STOCK },

  // ── Finis ───────────────────────────────────────────────────────────────
  { chemin: '/references-fini', description: 'Références finies avec coloris et stock.', parametres: 'archived = 1', acces: FINI_REFS },
  { chemin: '/references-fini/:id', description: 'Fiche d’une référence finie : écru, coloris, traitements, stock.', acces: FINI_REFS },
  { chemin: '/references-fini/:id/clients', description: 'Clients qui ont commandé cette référence.', acces: FINI_REFS },
  {
    chemin: '/stock/fini',
    description: 'Rouleaux finis en stock, avec leur réservation.',
    parametres: 'q ; expedie = all | only (défaut : sans les expédiés)',
    acces: FINI_STOCK,
  },
  { chemin: '/stock/fini/:id', description: 'Un rouleau fini et ses pièces écru.', acces: FINI_STOCK },
  { chemin: '/stock/fini/:id/provenance', description: 'Origine d’un rouleau fini : commandes d’ennoblissement et de tricotage, fils, lots.', acces: FINI_STOCK },
  {
    chemin: '/etudes-coloris',
    description: 'Études coloris : qui doit agir, urgence.',
    parametres: 'statut = en_cours | attente_labo | soumis | accepte | annule | terminees | all ; client ; q',
    acces: ETUDES,
  },
  { chemin: '/etudes-coloris/:id', description: 'Détail d’une étude coloris : soumissions, relances, étape.', acces: ETUDES },
  { chemin: '/etudes-coloris/:id/history', description: 'Historique des mails et réponses d’une étude coloris.', acces: ETUDES },

  // ── Qualité ─────────────────────────────────────────────────────────────
  { chemin: '/suivi-lots', description: 'Lots en suivi qualité : étape, ennoblisseur, rapport à envoyer, urgence.', parametres: 'status = en_cours | termine | tous ; q', acces: LOTS },
  { chemin: '/suivi-lots/:id', description: 'Fiche d’un lot : mesures et tolérances, coloris, labo, reprises, rouleaux et défauts, clients.', acces: LOTS },
  { chemin: '/suivi-lots/:id/journal', description: 'Journal d’un lot.', acces: LOTS },

  // ── Transferts, prospects, réseau ───────────────────────────────────────
  {
    chemin: '/transferts',
    description: 'Bons de transfert (rouleaux ou fils).',
    parametres: 'kind = rouleaux | fils ; q ; liste = en_cours | termines ; limit',
    acces: [{ ecran: ['/transferts', '/transferts/rouleaux'] }, { ecran: ['/transferts', '/transferts/fils'] }],
  },
  {
    chemin: '/transferts/:kind/:id',
    description: 'Détail d’un bon de transfert.',
    valeurs: { kind: ['rouleaux', 'fils'] },
    acces: [{ ecran: ['/transferts', '/transferts/rouleaux'] }, { ecran: ['/transferts', '/transferts/fils'] }],
  },
  { chemin: '/prospects', description: 'Demandes de prospects.', parametres: 'status = nouveau | en_attente | terminee | all ; q', acces: PROSPECTS },
  { chemin: '/prospects/:id', description: 'Une demande de prospect.', acces: PROSPECTS },
  { chemin: '/entreprises', description: 'Entreprises du réseau.', acces: ENTREPRISES },
  { chemin: '/entreprises/:id', description: 'Fiche d’une entreprise du réseau : contacts, compétences.', acces: ENTREPRISES },

  // ── Rapports et finance ─────────────────────────────────────────────────
  {
    chemin: '/rapports/factures',
    description: 'Factures d’une période : HT, TVA, TTC, paiement, échéance.',
    parametres: 'du et au = AAAAMMJJ (obligatoires)',
    acces: [{ ecran: ['/rapports', '/rapports/factures'] }],
  },
  {
    chemin: '/rapports/commandes-clients',
    description: 'Lignes de commandes clients avec prix, total HT, reste à facturer.',
    parametres: 'soldees = 0 | 1',
    acces: [{ ecran: ['/rapports', '/rapports/commandes-clients'] }],
  },
  {
    chemin: '/rapports/commandes-sst',
    description: 'Suivi ligne à ligne des commandes aux sous-traitants.',
    parametres: 'soldees = 0 | 1',
    acces: [{ ecran: ['/rapports', '/rapports/commandes-sst'] }],
  },
  {
    chemin: '/rapports/commandes-fil',
    description: 'Lignes de commandes de fil avec prix et montant.',
    parametres: 'terminees = 0 | 1',
    acces: [{ ecran: ['/rapports', '/rapports/commandes-fils'] }],
  },
  { chemin: '/rapports/finance/analyse', description: 'CA, charges, marge brute, EBE, mois par mois.', parametres: 'annee', acces: [{ permission: 'dashboard_finance' }] },
  { chemin: '/rapports/finance', description: 'Compte de résultat compte par compte, année N contre N-1.', parametres: 'annee', acces: [{ permission: 'view_rapport_finance' }] },
  { chemin: '/rapports/ca-clients', description: 'Chiffre d’affaires par client, N et N-1.', parametres: 'year ; period = full | ytd', acces: [{ permission: 'dashboard_ca' }] },
  { chemin: '/rapports/ca-evolution', description: 'CA mensuel sur plusieurs années.', parametres: 'years (≤ 10) ; client', acces: [{ permission: 'dashboard_ca' }] },
  { chemin: '/rapports/ca-mensuel', description: 'CA mois par mois de chaque client.', parametres: 'year', acces: [{ permission: 'dashboard_ca' }] },
  { chemin: '/rapports/stock/valorisation', description: 'Valorisation du stock fil, écru et fini.', acces: [{ admin: true }] },

  // ── La personne ─────────────────────────────────────────────────────────
  { chemin: '/rappels/miens', description: 'Rappels ouverts de la personne (pour elle ou posés par elle).', acces: [{ permission: 'tricobot_conversation' }] },
]
