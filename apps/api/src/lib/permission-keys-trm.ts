// Catalog of TRM permission keys — the Tricotage Malterre app's own gated
// actions, managed from TRM's Paramètres > Utilisateurs screen.
//
// Deliberately a SEPARATE catalog from permission-keys.ts (ETM's): the two
// apps gate different screens, and each admin UI renders its whole catalog —
// merging them would surface TRM toggles in ETM's screen and vice-versa.
// Grants live in their own store too (lib/permissions-trm.ts): both apps'
// PUT endpoints replace a user's whole key list after filtering to their own
// catalog, so sharing data/permissions.json would let one app silently strip
// the other's grants on every save.
//
// Adding a new gated TRM action requires three edits (same contract as ETM):
//   1. Append a new entry to TRM_PERMISSION_KEYS below
//   2. Gate the corresponding API route via trmUserHasPermission(...)
//   3. Hide the corresponding UI element via useHasPermission('...') in the
//      TRM app (its PermissionsContext reads /api/permissions-trm/me)
//
// Keys are flat snake_case strings — stored verbatim in the JSON file and
// sent on the wire, so don't rename without a migration. Key names may
// coincide with ETM's (both apps have an `edit_commandes_client`): the
// stores are separate, so there is no collision — pick the name that fits
// the action, not a `trm_` prefix.

export const TRM_PERMISSION_KEYS = [
  // Tableau de bord — one key per widget, the same model as ETM's dashboard_*
  // keys: granting shows the widget for that user; admins always see every
  // widget. Kept first so the "Tableau de bord" section renders at the top of
  // Paramètres > Utilisateurs.
  {
    key: 'dashboard_poids_pieces',
    label: 'Widget « Poids des pièces »',
    description:
      'Affiche sur le tableau de bord le suivi du poids des pièces par métier : pour chaque OF en cours, la part des rouleaux pesés dans la tolérance (du poids de pièce à +0,7 kg) et, au clic, le graphique des pesées de l’OF.',
    category: 'Tableau de bord',
  },
  {
    key: 'dashboard_pieces_a_visiter',
    label: 'Widget « Pièces à visiter »',
    description:
      'Affiche sur le tableau de bord les pièces sorties d’un métier dans les 24 dernières heures et que personne n’a encore pesées : métier, numéro de pièce, fin du tricotage et équipe, la plus ancienne en tête, avec une alerte de couleur au-delà de 2 h puis de 3 h d’attente. Widget de consultation — le visitage lui-même se saisit dans Production > Visitage.',
    category: 'Tableau de bord',
  },
  {
    key: 'dashboard_ca',
    label: 'Widget « Chiffre d’affaires »',
    description:
      'Affiche sur le tableau de bord le CA par client de Tricotage Malterre : classement, comparatif avec l’année précédente (année complète ou même période), progressions, nouveaux clients et répartition. Donnée confidentielle — l’API refuse les chiffres sans ce droit, même à un utilisateur qui devinerait l’adresse.',
    category: 'Tableau de bord',
  },
  {
    key: 'dashboard_evolution_ca',
    label: 'Widget « Évolution du CA »',
    description:
      'Affiche sur le tableau de bord le CA mensuel et annuel de Tricotage Malterre sur les cinq derniers exercices. Sous-droit de « Chiffre d’affaires » : même donnée confidentielle et même contrôle API, mais l’affichage du widget se règle séparément.',
    category: 'Tableau de bord',
    parent: 'dashboard_ca',
  },
  {
    key: 'dashboard_finance',
    label: 'Widget « Analyse financière »',
    description:
      'Affiche sur le tableau de bord les courbes cumulées de l’exercice (CA, marge brute, charges fixes et variables) et le CA, la marge brute et l’EBE du dernier relevé comptable de Tricotage Malterre. Donnée confidentielle — l’API refuse les chiffres sans ce droit. Indépendant de « Charges », qui donne le détail compte par compte.',
    category: 'Tableau de bord',
  },
  {
    key: 'dashboard_charges',
    label: 'Widget « Charges »',
    description:
      'Affiche sur le tableau de bord le total des charges fixes et variables du dernier relevé comptable de Tricotage Malterre, face à la même période de l’année précédente. Ce droit ouvre aussi le détail compte par compte servi par l’API — donnée confidentielle : il nomme les lignes de salaires.',
    category: 'Tableau de bord',
  },
  {
    key: 'dashboard_rapport_production',
    label: 'Widget « Rapport de production »',
    description:
      'Affiche sur le tableau de bord la production pesée au visitage sur une période (équipe en cours, journée, semaine, mois ou dates libres) : total en kg, nombre de rouleaux, part de 2nd choix, et la répartition par métier ou par référence. L’API refuse les chiffres sans ce droit.',
    category: 'Tableau de bord',
  },
  {
    key: 'dashboard_utilisation_fil',
    label: 'Widget « Utilisation fil »',
    description:
      'Affiche sur le tableau de bord le widget « Utilisation fil » : pour une référence de fil (et éventuellement un de ses coloris), la liste des références écru qui l’utilisent dans leur composition. Même catalogue que celui d’ETM — les fils et les compositions sont communs aux deux sociétés.',
    category: 'Tableau de bord',
  },
  {
    key: 'edit_commandes_client',
    label: 'Édition des commandes client',
    description:
      'Autorise la création, la modification et la suppression des commandes natives et de leurs lignes dans Clients > Commandes : boutons « Nouvelle commande », « Modifier », « Supprimer » et l’édition des lignes. Les commandes miroir ETM restent en lecture seule pour tout le monde.',
    category: 'Commandes client',
  },
  {
    key: 'edit_expeditions',
    label: 'Édition des expéditions',
    description:
      'Autorise l’expédition des pièces depuis Clients > Commandes (bouton « Expédier » de l’onglet Affectation — une pièce expédiée à Ets Malterre change de propriétaire à cet instant) ainsi que la création, la modification et la suppression des avis d’expédition dans Clients > Expéditions. La consultation, l’impression et l’envoi de l’avis restent ouverts.',
    category: 'Commandes client',
  },
  // ── Écrans dont la clé existait dans le code mais PAS dans ce catalogue ──
  //
  // Clients > Facturation, Clients > Gestion et Fils > Stock ont toujours
  // appelé useHasPermission('edit_factures' | 'edit_client_info' | …) côté
  // web et requirePermission(…) côté API, avec les noms du catalogue d'ETM.
  // Les six clés ci-dessous n'étaient déclarées QUE dans permission-keys.ts,
  // donc :
  //   • Paramètres > Utilisateurs ne rendait aucun interrupteur pour elles ;
  //   • setTrmUserPermissions les filtrait comme inconnues à l'enregistrement ;
  //   • /permissions-trm/me ne les renvoyait jamais.
  // Résultat : les boutons correspondants étaient invisibles pour TOUT
  // utilisateur non-admin, sans recours — c'est ce qui empêchait le poste de
  // visitage de créer un lot de fil. Côté API le garde interrogeait le store
  // d'ETM (voir PermissionScope dans lib/clients-common.ts), donc un droit
  // accordé dans ETM ouvrait la route TRM et réciproquement.
  //
  // Les libellés reprennent ceux d'ETM quand l'action est la même, et en
  // divergent là où la fiche TRM diffère (l'onglet Info de TRM n'a pas de
  // carte Général, et le lot de fil se crée depuis Fils > Stock, pas
  // Fournisseurs > Stock).
  {
    key: 'edit_factures',
    label: 'Édition des factures',
    description:
      'Autorise la création et la modification des factures dans Clients > Facturation : boutons « Nouveau », « Modifier », « Générer les factures », « Supprimer des factures » et « Convertir en facture », ainsi que le code comptable de la proforma. La consultation et l’impression restent ouvertes à tous.',
    category: 'Facturation',
  },
  {
    key: 'edit_client_info',
    label: 'Modifier la fiche client',
    description:
      'Autorise la modification des champs de l’onglet « Info » de Clients > Gestion — facturation (TVA, code comptable, RIB, domiciliation, transporteur), « Attente paiement facture » et commentaire. Sans ce droit, l’onglet reste en lecture seule même en mode édition.',
    category: 'Gestion client',
  },
  {
    key: 'delete_client',
    label: 'Supprimer / archiver un client',
    description:
      'Affiche l’icône corbeille ou archive en mode édition et autorise la suppression d’un client — ou son archivage lorsqu’il a des commandes ou de la marchandise — dans Clients > Gestion.',
    category: 'Gestion client',
  },
  {
    key: 'crud_client_contacts',
    label: 'Gestion des contacts',
    description:
      'Autorise la création, la modification et la suppression des contacts dans l’onglet « Contacts » de Clients > Gestion.',
    category: 'Gestion client',
  },
  {
    key: 'crud_client_adresses',
    label: 'Gestion des adresses',
    description:
      'Autorise la création, la modification et la suppression des adresses dans l’onglet « Adresses » de Clients > Gestion.',
    category: 'Gestion client',
  },
  // Fils > Stock. Une seule clé pour les trois écritures du grand livre du
  // fil — créer un lot, le diviser, l'archiver avec son bilan de freinte —
  // parce que c'est la même personne qui reçoit le fil et qui solde le lot.
  // Le contrôle de titrage n'en fait PAS partie : il n'écrit que dans
  // controle_titrage et ne touche pas au stock.
  {
    key: 'create_stock_fil',
    label: 'Gérer les lots de fil',
    description:
      'Autorise la création d’un lot dans Fils > Stock (« Nouveau lot »), sa division et son archivage avec le rapport de freinte. Sans ce droit l’écran reste consultable et le contrôle de titrage reste possible, mais le stock ne peut pas être modifié.',
    category: 'Fils',
  },
  // Tombé Métier > Stock. The rolls are created and closed by the visitage /
  // expedition flow, never from this screen — what this key opens is the ONE
  // field a person legitimately adds after the fact: the roll's free-text
  // observations (« ouvrir dans la maille » on a roll already in stock, LIVA
  // #1108). Weight and affectation stay read-only for everyone; the choix has
  // its own key below. Same key NAME as ETM's catalog (same action, separate
  // store — see the header).
  {
    key: 'edit_stock_ecru',
    label: 'Édition des observations d’un rouleau',
    description:
      'Affiche le bouton « Modifier » dans le tiroir d’un rouleau de Tombé Métier > Stock et autorise la modification de ses observations. Le poids, la réservation et l’étiquette ne changent pas : le rouleau reste ce que le poste de visitage a pesé. Le choix relève du droit « Changer le choix d’un rouleau ».',
    category: 'Tombé Métier',
  },
  // Tombé Métier > Stock, the roll's choix (1er / 2ᵉ) after the fact — LIVA
  // #1150. Deliberately NOT folded into edit_stock_ecru: a note on a roll is
  // harmless, a choix change moves money (Prime déclassements, the weight an
  // avis and an invoice carry, ETM's transfer) and its reservation follows
  // (a déclassé leaves the commande line, a re-promoted roll takes the OF's).
  // Granted by hand to the person who re-inspects rolls. Only rolls still in
  // stock: a shipped roll's choix is on an avis already (409 from the route).
  {
    key: 'edit_choix_stock_ecru',
    label: 'Changer le choix d’un rouleau',
    description:
      'En mode édition du tiroir d’un rouleau de Tombé Métier > Stock, permet de passer un rouleau en 2ᵉ choix ou de le remettre en 1er choix. La réservation suit (un 2ᵉ choix quitte la ligne de commande, un 1er choix reprend celle de l’OF), le passage est tracé dans l’historique de la pièce, et l’étiquette est à réimprimer. Impossible sur un rouleau déjà expédié.',
    category: 'Tombé Métier',
  },
  // Fils > Stock, the manual correction of `stock`. Deliberately NOT folded
  // into create_stock_fil: that key is the ledger's normal life (a lot comes
  // in, is split, is closed), whereas this one overrides the ledger — the
  // column otherwise only moves through piece declaration, fil incorporé and
  // archivage, and a hand-set value is exactly what the rapport de freinte
  // cannot see (freinte = stock_initial − consumption, it never reads
  // `stock`). Stopgap until the HFSQL migration lands a real movement ledger
  // (LIVA #1101, user decision 2026-09-02): granted by hand to the few people
  // who reweigh lots, and the field says what the correction costs.
  {
    key: 'edit_stock_fil',
    label: 'Corriger le stock d’un lot de fil',
    description:
      'Rend le « Stock actuel » d’un lot modifiable en mode édition dans Fils > Stock. Le stock d’un lot ne bouge normalement que par la production ; une correction à la main n’est pas tracée et rend le rapport de freinte de ce lot approximatif. À réserver aux personnes qui repèsent les lots.',
    category: 'Fils',
  },
  // Atelier > Maintenance — the métier upkeep fiche and the workshop-wide
  // entretien gauges. Read stays open to anyone holding the Atelier menu (the
  // bonnetier needs to see when the rouloir is due); only the writes are gated.
  // One key covers both surfaces on purpose: the same person declares the
  // rouloir visit and the ventilateur cleaning.
  {
    key: 'edit_maintenance',
    label: 'Édition de la maintenance des métiers',
    description:
      'Autorise la modification de la fiche maintenance d’un métier dans Atelier > Maintenance (description, fonture, visite du rouloir, dates et commentaires de garniture) et la déclaration des entretiens d’atelier (« Effectué ce jour » sur les jauges Ventilateurs, Couronnes et Fuites d’air). La consultation reste ouverte à tous les utilisateurs qui ont le menu Atelier.',
    category: 'Atelier',
  },
  // Fournitures (LIVA #1263) — the catalogue of non-yarn materials, their stock
  // entries and counts, and their suppliers. The set change on a métier (which
  // takes stock out) stays under edit_maintenance. routes/fournitures-trm.ts.
  {
    key: 'edit_fournitures',
    label: 'Gestion des fournitures',
    description:
      'Autorise, dans le menu Fournitures, la création et la modification des références (aiguilles, platines), la saisie des entrées de stock et des inventaires, et la gestion des fournisseurs. Le changement de jeu sur un métier (Atelier > Maintenance) relève du droit de maintenance.',
    category: 'Fournitures',
  },
  // Rapports > Finance — the accountant's balance, account by account. Gated
  // rather than open like a production report, because the balance names the
  // payroll lines. Same key NAMES as ETM's catalog on purpose: same action,
  // separate store (see the header).
  //
  // Note the overlap with `dashboard_charges`: both open the same
  // compte-by-compte payload (`FINANCE_SCOPE_TRM.financeKeys` is an any-of
  // list), because the Charges widget sums the very rows this screen lists.
  // Neither is the other's parent — a user can hold the widget without the
  // screen, or the screen without the widget.
  {
    key: 'view_rapport_finance',
    label: 'Consulter le rapport finance',
    description:
      'Affiche l’entrée « Finance » du menu Rapports et autorise la consultation de la balance comptable de Tricotage Malterre (charges fixes et variables, montants annuels et comparaison N-1). Ces données incluent les comptes de personnel.',
    category: 'Rapports',
  },
  {
    key: 'edit_compte_description',
    label: 'Annoter les comptes',
    description:
      'Autorise la modification de la description libre d’un compte comptable et de sa nature (charge fixe ou variable) depuis le tiroir de Rapports > Finance.',
    category: 'Rapports',
    parent: 'view_rapport_finance',
  },
  // Console › Outils has NO key: entering the Console Administration
  // (membership 'admin', lib/console-acces.ts) is the right.
  // Qualité > Retour client. Only the WRITE side is gated: a retour client is
  // the atelier's own quality record, not confidential data, and who sees the
  // screen at all is already the Écrans axis's job. What this key protects is
  // the FNC round-trip — the réponse written here is republished onto ETM's
  // dossier, so an unintended edit speaks to the other company in TRM's name.
  {
    key: 'edit_retour_client',
    label: 'Traitement des retours client',
    description:
      'Autorise la création, la modification, la suppression et la clôture d’un retour client dans Qualité > Retour client — boutons « Nouveau », « Modifier », « Supprimer » et « Terminer / Réactiver ». La réponse et la résolution saisies ici sont renvoyées sur la fiche de non-conformité d’Ets Malterre : sans ce droit l’écran reste consultable, mais en lecture seule.',
    category: 'Qualité',
  },
  // Production > Gestion des OF. Read stays open to anyone holding the
  // Production menu — a bonnetier or a visiteuse needs to see the consigne,
  // the queue and the pieces already declared. What this gates is the nine
  // write routes of /of-trm: creating an OF, editing it, its composition and
  // fil incorporé, posting an observation, activating, terminating,
  // re-ranking the queue and deleting. Terminating is in the same key as the
  // rest on purpose: it re-ranks the métier and can flip the next OF active,
  // which is the most consequential button on the screen, not a lesser one.
  {
    key: 'edit_planning_prod',
    label: 'Édition du planning de production',
    description:
      'Autorise, dans Production > Planning, à placer une commande sur un autre métier ou à un autre rang (glisser-déposer), à la remettre en placement automatique, et à choisir le régime de travail (3×8, 2×8, 2×7 ou horaires personnalisés) utilisé au-delà du planning des bonnetiers. Déplacer un OF déjà créé demande en plus « Édition des ordres de fabrication ». Sans ce droit le planning reste consultable.',
    category: 'Production',
  },
  // Production > Planning (LIVA #1250) is above: placing a commande line by
  // hand and the atelier-wide régime. Moving an existing OF from the planning
  // stays under edit_of below — it is the régleur's queue.
  {
    key: 'edit_of',
    label: 'Édition des ordres de fabrication',
    description:
      'Autorise la création, la modification, la suppression d’un ordre de fabrication dans Production > Ordres de fabrication, ainsi que « Passer en cours », « Terminer l’OF », la réorganisation de la file d’un métier et l’ajout d’observations. Sans ce droit l’écran reste entièrement consultable, mais en lecture seule.',
    category: 'Production',
  },
  // Production > Visitage. Gates the Valider button and the write route only —
  // consulting the poste (which piece is waiting, which defects the bonnetier
  // declared) stays open, like the rest of the production screens. What this
  // key really guards is the creation of stock: a validation inserts the
  // stock_ecru rolls, converts the piece's defects onto them, traces the event
  // AND decrements the yarn lots. There is no undo.
  {
    key: 'saisie_visitage',
    label: 'Saisir le visitage',
    description:
      'Autorise la validation d’une pièce dans Production > Visitage : création des rouleaux de tombé métier en stock, report des défauts relevés au métier, traçage de l’événement et décrément des lots de fil consommés. Sans ce droit l’écran reste consultable mais le bouton « Valider » est inactif.',
    category: 'Production',
  },
  // Production > TRS. The shift dashboard of the workshop — per-métier
  // timeline and TRS, the four production KPIs, the bonnetiers clocked in and
  // their hours. Read-only, but it names people and their hours, so it is
  // closed by default and granted by hand (user decision, 2026-08-28); the
  // menu entry disappears without it (SubMenuItem.permission). The wall
  // tablet's /api/trs/atelier stays open: it carries no identity.
  {
    key: 'view_trs',
    label: 'Consulter le TRS de l’atelier',
    description:
      'Affiche l’entrée « TRS » du menu Production et autorise la lecture du tableau de bord d’équipe : timeline et TRS de chaque métier, pièces produites, visitées et déclassées, bonnetiers pointés et leurs heures. Lecture seule ; fermé par défaut.',
    category: 'Production',
  },
  {
    // Vincent 2026-12-08: him alone. Never seeded, granted by hand if ever.
    key: 'view_bilan_bonnetiers',
    label: 'Consulter le bilan des bonnetiers',
    description:
      'Affiche l’entrée « Bilan bonnetiers » du menu Production : la part du travail prise par chaque bonnetier, ses pauses, sa ponctualité, les pièces laissées à l’équipe suivante, les objectifs et la fiche imprimable de l’entretien individuel. Permet aussi de fixer les objectifs et de choisir les bonnetiers suivis. Fermé par défaut.',
    category: 'Production',
  },
  // Agents IA — TRM's agents and automates (the pointage report emails), in
  // the Console Administration. Same keys as ETM's, in TRM's store: reading
  // needs only the console (lib/console-acces.ts); every write of /api/agents-ia-trm and
  // /api/automates-trm checks these (lib/agents/app-scope.ts AGENTS_IA_TRM).
  {
    key: 'edit_agents_ia',
    label: 'Piloter les agents IA et les automates',
    description:
      'Autorise, dans la console Administration › Agents IA, à mettre un agent ou un automate en service, en essai ou à l’arrêt (par exemple le rapport de pointage par e-mail), à le relancer et à écrire les retours sur un automate. Sans ce droit les écrans sont en lecture seule.',
    category: 'Agents IA',
  },
  {
    key: 'evaluer_agents_ia',
    label: 'Évaluer les agents IA',
    description:
      'Réservé aux retours à Tricobot. Les agents IA ne se notent jamais dans Agents IA : chaque retour (juste, ou corrigé avec un pourquoi) se donne là où le travail se fait.',
    category: 'Agents IA',
  },
  // `view_pointage` (« Consulter le pointage ») and `edit_pointage` (« Corriger
  // le pointage ») were removed on 2026-09-23 (LIVA #1196): they only
  // duplicated the grant of the menu « Pointage », which is now the one guard
  // of the whole menu, reads and writes, server side included
  // (routes/pointage-admin.ts, trmUserHasMenu). Grants left in
  // data/permissions-trm.json are inert.
  // `saisie_atelier` (« Saisir au poste de l’atelier ») was removed on
  // 2026-09-15: enrolling a phone — an admin-only gesture, onglet Appareils —
  // is itself the right to record from the atelier PWA, and revoking the phone
  // takes it away (routes/atelier.ts, gateSaisie). Grants of the old key left in
  // data/permissions-trm.json are inert.
] as const

export type TrmPermissionKey = (typeof TRM_PERMISSION_KEYS)[number]['key']

/** Set of all known TRM keys for fast membership checks during validation. */
export const KNOWN_TRM_PERMISSION_KEYS: ReadonlySet<string> = new Set(
  TRM_PERMISSION_KEYS.map((p) => p.key),
)

export function isKnownTrmPermissionKey(k: string): k is TrmPermissionKey {
  return KNOWN_TRM_PERMISSION_KEYS.has(k)
}
