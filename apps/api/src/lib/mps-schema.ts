// Schema changes of the `mps` PostgreSQL database, since the cutover
// (2026-09-29: WinDev and HFSQL retired, PostgreSQL is the only database, its
// schema is ours to change).
//
// Append-only, like lib/espace-client-acces.ts: never edit a shipped
// migration, add the next one. Each entry runs once, in order, inside one
// transaction with its bookkeeping row in `schema_migration`.
//
// NOT applied by the API at startup: the API's production role (mps_api_prod)
// reads and writes rows but owns no table, so it cannot ALTER them — on
// purpose. `scripts/mps-migrate.ts` applies them with the owner's connection
// (MPS_PG_OWNER_URL, or PG_CONNECTION_STRING in dev where `mps_dev` owns its
// copy), as a deploy step BEFORE the new API starts.
//
// ⚠️ A table created here must also be granted to the API role in the same
// migration (`GRANT … TO mps_api_prod` — guarded by `grantApi()` so the dev
// copy, which has no such role, runs the same text).

import type { Sql } from 'postgres'

export interface Migration {
  /** Stable, unique, never renamed — it is the bookkeeping key. */
  name: string
  sql: string
}

/** GRANT to the production API role when it exists (dev copies have none). */
export function grantApi(privileges: string, objects: string): string {
  return `DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mps_api_prod') THEN
    GRANT ${privileges} ON ${objects} TO mps_api_prod;
  END IF;
END $$;`
}

export const MIGRATIONS: Migration[] = [
  {
    // User management (plan ~/.claude/plans/user-management.md): one account
    // per person with a password, station accounts for enrolled postes, the
    // record of merged per-PC rows, and the permission stores (ex
    // data/permissions.json + permissions-trm.json).
    name: '0001_comptes_utilisateurs',
    sql: `
ALTER TABLE utilisateur
  ADD COLUMN identifiant citext,
  ADD COLUMN email citext,
  ADD COLUMN type_compte text NOT NULL DEFAULT 'personne',
  ADD COLUMN est_admin boolean NOT NULL DEFAULT false,
  ADD COLUMN actif boolean NOT NULL DEFAULT true,
  ADD COLUMN password_hash text,
  ADD COLUMN doit_changer_mdp boolean NOT NULL DEFAULT false,
  ADD COLUMN mdp_modifie_le timestamptz,
  ADD COLUMN derniere_connexion timestamptz,
  ADD CONSTRAINT utilisateur_type_compte_check CHECK (type_compte IN ('personne', 'poste'));
CREATE UNIQUE INDEX utilisateur_identifiant_key ON utilisateur (identifiant);
CREATE UNIQUE INDEX utilisateur_email_key ON utilisateur (email);

-- A per-PC row folded into its person's account: kept so an old cookie, a
-- data file or a late reference to the old id still resolves.
CREATE TABLE utilisateur_fusion (
  ancien_id bigint PRIMARY KEY,
  idutilisateur bigint NOT NULL REFERENCES utilisateur (idutilisateur),
  fusionne_le timestamptz NOT NULL DEFAULT now()
);

-- Action keys and screen-access keys (menu grants, screen hides), per app.
CREATE TABLE permission (
  idutilisateur bigint NOT NULL REFERENCES utilisateur (idutilisateur) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('etm', 'trm')),
  cle text NOT NULL,
  PRIMARY KEY (idutilisateur, app, cle)
);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'utilisateur_fusion, permission')}
`,
  },
  {
    // Server-side sessions (lib/sessions.ts) and the login journal
    // (lib/login-throttle.ts). A session of type 'poste' is an enrolled
    // station PC (Visitage…): no expiry, revocable like any other.
    name: '0002_sessions',
    sql: `
CREATE TABLE session (
  id text PRIMARY KEY,                -- sha256 hex of the cookie token, never the token
  idutilisateur bigint NOT NULL REFERENCES utilisateur (idutilisateur) ON DELETE CASCADE,
  voir_comme bigint REFERENCES utilisateur (idutilisateur) ON DELETE SET NULL,
  type text NOT NULL DEFAULT 'navigateur' CHECK (type IN ('navigateur', 'poste')),
  libelle text,
  cree_le timestamptz NOT NULL DEFAULT now(),
  vu_le timestamptz NOT NULL DEFAULT now(),
  expire_le timestamptz,              -- NULL = enrolled poste, no expiry
  ip text,
  user_agent text,
  revoque_le timestamptz
);
CREATE INDEX session_utilisateur ON session (idutilisateur);

CREATE TABLE connexion (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  le timestamptz NOT NULL DEFAULT now(),
  identifiant text NOT NULL,
  idutilisateur bigint,
  ip text,
  succes boolean NOT NULL,
  motif text
);
CREATE INDEX connexion_identifiant_le ON connexion (lower(identifiant), le);
CREATE INDEX connexion_ip_le ON connexion (ip, le);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'session, connexion')}
${grantApi('USAGE, SELECT', 'SEQUENCE connexion_id_seq')}
`,
  },
  {
    // LIVA #1245: journal of every poids / métrage correction on a finished
    // roll (lib/stock-fini-mesures.ts). Append-only by use: the API only
    // INSERTs and SELECTs it. `auteur` is the name at the time, kept even if
    // the account is later renamed or merged.
    name: '0003_stock_fini_mesure_journal',
    sql: `
CREATE TABLE stock_fini_mesure_journal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idstock_fini bigint NOT NULL,
  le timestamptz NOT NULL DEFAULT now(),
  idutilisateur bigint NOT NULL,
  auteur text NOT NULL,
  poids_avant numeric(12, 2) NOT NULL,
  poids_apres numeric(12, 2) NOT NULL,
  metrage_avant numeric(12, 2) NOT NULL,
  metrage_apres numeric(12, 2) NOT NULL
);
CREATE INDEX stock_fini_mesure_journal_roll ON stock_fini_mesure_journal (idstock_fini, le);
${grantApi('SELECT, INSERT', 'stock_fini_mesure_journal')}
${grantApi('USAGE, SELECT', 'SEQUENCE stock_fini_mesure_journal_id_seq')}
`,
  },
  {
    // Which company's app an account belongs to (lib/utilisateur-apps.ts):
    // ETM (ETS Malterre), TRM (Tricotage Malterre), or both. One login for
    // the two apps, but each has its own members — a non-member is refused at
    // the app's gate and holds none of its rights.
    //
    // Seed (decision 2026-09-30): TRM = the allowlist the TRM admin screen
    // filtered on until now (TRM_STAFF), plus anyone already holding a TRM
    // right, so nobody loses one on deploy. ETM = everyone except the
    // TRM-only accounts: the Visitage and Regleur station accounts and
    // Mickaël Grivelet. Administrators belong to both. Names compared
    // lowercase and accent-folded (« Mickaël » = « mickael »).
    name: '0004_utilisateur_app',
    sql: `
CREATE TABLE utilisateur_app (
  idutilisateur bigint NOT NULL REFERENCES utilisateur (idutilisateur) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('etm', 'trm')),
  PRIMARY KEY (idutilisateur, app)
);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'utilisateur_app')}

INSERT INTO utilisateur_app (idutilisateur, app)
SELECT idutilisateur, 'trm' FROM utilisateur
WHERE est_admin
   OR translate(lower(trim(coalesce(prenom, '')) || '|' || trim(coalesce(nom, ''))), 'àâäéèêëîïôöùûüç', 'aaaeeeeiioouuuc') IN (
        'visitage|', 'regleur|', 'vincent|malterre', 'nicolas|antonino', 'mickael|grivelet',
        'isabelle|malterre', 'laetitia|tellier', 'pierre-emmanuel|roux')
   OR idutilisateur IN (SELECT idutilisateur FROM permission WHERE app = 'trm');

INSERT INTO utilisateur_app (idutilisateur, app)
SELECT idutilisateur, 'etm' FROM utilisateur
WHERE est_admin
   OR translate(lower(trim(coalesce(prenom, '')) || '|' || trim(coalesce(nom, ''))), 'àâäéèêëîïôöùûüç', 'aaaeeeeiioouuuc') NOT IN (
        'visitage|', 'regleur|', 'mickael|grivelet');
`,
  },
  {
    // A third kind of account (plan ~/.claude/plans/comptes-appareils.md):
    // 'appareils' holds devices that run their OWN app — atelier phones,
    // pointeuses. No password, no login, member of no app, no rights: a
    // device cookie acts as its account on every route (lib/auth.ts), so the
    // account must carry nothing into the ERP.
    // `session.app`: the app a POSTE session was enrolled on (NULL = before
    // this migration, not recorded).
    name: '0005_comptes_appareils',
    sql: `
ALTER TABLE utilisateur
  DROP CONSTRAINT utilisateur_type_compte_check,
  ADD CONSTRAINT utilisateur_type_compte_check CHECK (type_compte IN ('personne', 'poste', 'appareils'));
ALTER TABLE session
  ADD COLUMN app text CHECK (app IN ('etm', 'trm'));
`,
  },
  {
    // TRM Production › Planning (LIVA #1250, lib/planning-prod-trm.ts). Dates
    // are computed on every read and never stored: these tables keep only
    // what a person chose.
    //  - planning_prod_reglage: the one atelier-wide working régime used past
    //    the filled bonnetier planning (single row, id = 1).
    //  - planning_prod_ligne: a commande line someone placed by hand — its
    //    métier and its place among the lines (not OFs) of that métier. No
    //    row = placed automatically. Replaces the legacy
    //    ligne_commande_client.IDmachine_planning / planning_depart /
    //    planning_fin, left untouched.
    name: '0006_planning_prod_trm',
    sql: `
CREATE TABLE planning_prod_reglage (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  regime text NOT NULL DEFAULT '3x8' CHECK (regime IN ('3x8', '2x8', '2x7', 'custom')),
  horaires jsonb,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par bigint NOT NULL DEFAULT 0
);
CREATE TABLE planning_prod_ligne (
  idligne_commande_client bigint PRIMARY KEY,
  idmachine bigint NOT NULL,
  rang integer NOT NULL DEFAULT 0,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par bigint NOT NULL DEFAULT 0
);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'planning_prod_reglage, planning_prod_ligne')}
`,
  },
  {
    // TRM Atelier › Maintenance (Mickaël, 2026-10-01). operation_maintenance
    // held three ATELIER-WIDE dated items (Ventilateurs, Couronnes, Fuites
    // d'air); the first two and the air leaks are really per métier, and the
    // atelier keeps items of its own (air leaks of the building, more to come).
    //  - operation_maintenance.portee: 'metier' = one date per métier (rows of
    //    operation_maintenance_metier; date_derniere unused), 'atelier' = the
    //    row's own date_derniere. archive hides an item without losing it.
    //  - The three legacy items become per-métier, every métier starting from
    //    the atelier-wide date they had; « Fuites d'air » is ALSO re-created as
    //    an atelier item with the same date and frequency.
    name: '0007_maintenance_trm',
    sql: `
ALTER TABLE operation_maintenance
  ADD COLUMN portee text NOT NULL DEFAULT 'atelier' CHECK (portee IN ('atelier', 'metier')),
  ADD COLUMN archive boolean NOT NULL DEFAULT false;
CREATE TABLE operation_maintenance_metier (
  idoperation_maintenance bigint NOT NULL,
  idmachine bigint NOT NULL,
  date_derniere date,
  commentaire text,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (idoperation_maintenance, idmachine)
);
UPDATE operation_maintenance SET portee = 'metier'
  WHERE nom IN ('Ventilateurs', 'Couronnes', 'Fuites d''air');
INSERT INTO operation_maintenance (idoperation_maintenance, nom, date_derniere, frequence, portee)
  SELECT (SELECT COALESCE(MAX(idoperation_maintenance), 0) + 1 FROM operation_maintenance),
         nom, date_derniere, frequence, 'atelier'
  FROM operation_maintenance WHERE nom = 'Fuites d''air' AND portee = 'metier'
  ORDER BY idoperation_maintenance LIMIT 1;
INSERT INTO operation_maintenance_metier (idoperation_maintenance, idmachine, date_derniere)
  SELECT o.idoperation_maintenance, m.idmachine, o.date_derniere
  FROM operation_maintenance o CROSS JOIN machine m
  WHERE o.portee = 'metier';
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'operation_maintenance, operation_maintenance_metier')}
`,
  },
  {
    // LIVA #1257 — an avoir names the invoice it credits (a credit note must
    // cite the invoice it corrects). idfacture_origine = the definitive
    // facture « Faire un avoir » started from, set on the proforma avoir and
    // carried over when it is converted. 0 = none (an avoir typed by hand,
    // every avoir made before this migration).
    name: '0008_avoir_facture_origine',
    sql: `
ALTER TABLE facture_prov ADD COLUMN idfacture_origine bigint NOT NULL DEFAULT 0;
ALTER TABLE facture ADD COLUMN idfacture_origine bigint NOT NULL DEFAULT 0;
`,
  },
  {
    // Named 0008/0009 before 0008_avoir_facture_origine landed on master (same
    // day): names are the bookkeeping keys, so they stay — order is what counts.
    // Agent « Factures Ennoblisseur » (LIVA #1255, lib/agents/factures-sst/):
    // a dyer's invoice covers many sst orders, so it is stored ONCE with its
    // PDF, and each of its lines points at the sst order line it bills. Lines
    // that bill no order (packaging, transport, « remise ») stay on the
    // invoice. `verdict` / `controles` are the agent's check at import;
    // `verdict_final` / `avis_*` what the person who checked the invoice
    // decided on each line (the agent's score, given on Sous-traitants ›
    // Factures, never in Agents IA); `traite_*` who closed the invoice;
    // `cloture_*` how a réclamation ended (the dyer's credit note, explanation).
    name: '0008_factures_sous_traitant',
    sql: `
CREATE TABLE facture_sst (
  idfacture_sst bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idsous_traitant bigint NOT NULL,
  numero text NOT NULL,
  date_facture date,
  date_echeance date,
  total_ht numeric(12,2),
  total_ttc numeric(12,2),
  pdf bytea,
  pdf_nom text,
  message_id text,
  run_id text,
  statut text NOT NULL CHECK (statut IN ('conforme', 'ecarts')),
  ecart_montant numeric(12,2) NOT NULL DEFAULT 0,
  controles jsonb NOT NULL DEFAULT '[]',
  cree_le timestamptz NOT NULL DEFAULT now(),
  traitement text CHECK (traitement IN ('validee', 'reclamee', 'reclamation_close')),
  traite_le timestamptz,
  traite_par bigint,
  traite_par_nom text,
  traite_commentaire text,
  cloture_le timestamptz,
  cloture_par bigint,
  cloture_par_nom text,
  cloture_commentaire text,
  UNIQUE (idsous_traitant, numero)
);
CREATE INDEX facture_sst_a_traiter ON facture_sst (statut) WHERE traite_le IS NULL;
CREATE TABLE ligne_facture_sst (
  idligne_facture_sst bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfacture_sst bigint NOT NULL REFERENCES facture_sst ON DELETE CASCADE,
  ordre integer NOT NULL,
  genre text NOT NULL CHECK (genre IN ('lot', 'emballage', 'transport', 'remise', 'autre')),
  designation text NOT NULL DEFAULT '',
  traitements text NOT NULL DEFAULT '',
  qualite text NOT NULL DEFAULT '',
  lot text NOT NULL DEFAULT '',
  numero_commande text NOT NULL DEFAULT '',
  quantite numeric(12,3),
  unite text NOT NULL DEFAULT '',
  pieces numeric(10,2),
  prix_unitaire numeric(12,4),
  montant numeric(12,2),
  idligne_commande_sous_traitant bigint NOT NULL DEFAULT 0,
  idcommande_sous_traitant bigint NOT NULL DEFAULT 0,
  idsuivilot bigint NOT NULL DEFAULT 0,
  poids_etm numeric(12,3),
  pieces_etm integer,
  prix_attendu numeric(12,4),
  ecart_montant numeric(12,2) NOT NULL DEFAULT 0,
  verdict text NOT NULL CHECK (verdict IN ('conforme', 'ecart', 'info')),
  nature text CHECK (nature IN ('reel', 'non_verifie')),
  controles jsonb NOT NULL DEFAULT '[]',
  verdict_final text CHECK (verdict_final IN ('conforme', 'ecart')),
  avis_note text CHECK (avis_note IN ('reussite', 'echec')),
  avis_commentaire text,
  avis_par bigint,
  avis_par_nom text,
  avis_le timestamptz
);
CREATE INDEX ligne_facture_sst_facture ON ligne_facture_sst (idfacture_sst, ordre);
CREATE INDEX ligne_facture_sst_lcsst ON ligne_facture_sst (idligne_commande_sous_traitant) WHERE idligne_commande_sous_traitant > 0;
CREATE INDEX ligne_facture_sst_cmd ON ligne_facture_sst (idcommande_sous_traitant) WHERE idcommande_sous_traitant > 0;
CREATE INDEX ligne_facture_sst_lot ON ligne_facture_sst (lot) WHERE lot <> '';
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'facture_sst, ligne_facture_sst')}
`,
  },
  {
    // The history of a dyer's invoice (Sous-traitants › Factures, « Historique »):
    // Tricobot's check, each person's decision, the réclamation email, how the
    // dispute ended. Append-only — the API role may not UPDATE or DELETE it.
    name: '0009_facture_sst_historique',
    sql: `
CREATE TABLE facture_sst_historique (
  idhistorique bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfacture_sst bigint NOT NULL REFERENCES facture_sst ON DELETE CASCADE,
  le timestamptz NOT NULL DEFAULT now(),
  type text NOT NULL CHECK (type IN ('recue', 'ligne', 'validee', 'reclamee', 'reclamation_close', 'rouverte')),
  par bigint,
  par_nom text,
  resume text NOT NULL DEFAULT '',
  details jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX facture_sst_historique_facture ON facture_sst_historique (idfacture_sst, le);
${grantApi('SELECT, INSERT', 'facture_sst_historique')}
`,
  },
  {
    // Sous-traitants › Point — the daily « Point du JJ/MM » sent to a dyer
    // (MATEL first). The automate « Point sous-traitant » prepares the next
    // working day's point at 17:00 (lib/point-sst/); a person checks it line
    // by line, then sends it (now, or scheduled for 9:00). `auto` keeps what
    // the automate proposed so a line edited by the person can be compared
    // with it (and « Actualiser » never overwrites an edit). A removed auto
    // line is kept with `retiree` so « Actualiser » does not bring it back.
    name: '0010_point_sst',
    sql: `
CREATE TABLE point_sst (
  idpoint_sst bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idsous_traitant bigint NOT NULL,
  jour date NOT NULL,
  statut text NOT NULL DEFAULT 'brouillon' CHECK (statut IN ('brouillon', 'programme', 'envoye')),
  genere_le timestamptz NOT NULL DEFAULT now(),
  genere_par text NOT NULL DEFAULT 'automate',
  actualise_le timestamptz,
  version integer NOT NULL DEFAULT 1,
  introduction text NOT NULL DEFAULT '',
  conclusion text NOT NULL DEFAULT '',
  destinataires jsonb NOT NULL DEFAULT '[]',
  cc jsonb NOT NULL DEFAULT '[]',
  cci jsonb NOT NULL DEFAULT '[]',
  sujet text NOT NULL DEFAULT '',
  avec_docx boolean NOT NULL DEFAULT false,
  pieces_jointes jsonb NOT NULL DEFAULT '[]',
  envoi_prevu_le timestamptz,
  programme_par bigint,
  programme_par_nom text,
  envoye_le timestamptz,
  envoye_par bigint,
  envoye_par_nom text,
  message_id text,
  erreur_envoi text,
  UNIQUE (idsous_traitant, jour)
);
CREATE INDEX point_sst_programme ON point_sst (envoi_prevu_le) WHERE statut = 'programme';
CREATE TABLE point_sst_ligne (
  idpoint_sst_ligne bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idpoint_sst bigint NOT NULL REFERENCES point_sst ON DELETE CASCADE,
  section smallint NOT NULL CHECK (section BETWEEN 1 AND 6),
  ordre integer NOT NULL DEFAULT 0,
  origine text NOT NULL CHECK (origine IN ('auto', 'manuel')),
  cle text,
  idcommande_sous_traitant bigint NOT NULL DEFAULT 0,
  idligne_commande_sous_traitant bigint NOT NULL DEFAULT 0,
  commande text NOT NULL DEFAULT '',
  reference text NOT NULL DEFAULT '',
  coloris text NOT NULL DEFAULT '',
  date_prevue date,
  commentaire text NOT NULL DEFAULT '',
  pourquoi text NOT NULL DEFAULT '',
  auto jsonb,
  modifiee boolean NOT NULL DEFAULT false,
  retiree boolean NOT NULL DEFAULT false,
  retour_id text,
  retour_texte text,
  retour_par_nom text,
  modifie_le timestamptz,
  modifie_par_nom text,
  UNIQUE (idpoint_sst, cle)
);
CREATE INDEX point_sst_ligne_point ON point_sst_ligne (idpoint_sst, section, ordre);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'point_sst, point_sst_ligne')}
`,
  },
  {
    // « Ml non facturés » on a finished roll (decision Vincent 2026-10-06,
    // lib/ml-non-factures.ts): a commercial gesture on part of a roll (a
    // stained stretch…) without lying about its length — `metrage` stays the
    // physical truth, the invoice bills metrage − ml_non_factures. Every
    // change journaled; the API role may only INSERT / SELECT the journal.
    name: '0010_ml_non_factures',
    sql: `
ALTER TABLE stock_fini
  ADD COLUMN ml_non_factures numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN ml_non_factures_motif text;
CREATE TABLE stock_fini_ml_non_facture_journal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idstock_fini bigint NOT NULL,
  le timestamptz NOT NULL DEFAULT now(),
  idutilisateur bigint NOT NULL,
  auteur text NOT NULL,
  ml_avant numeric(12, 2) NOT NULL,
  ml_apres numeric(12, 2) NOT NULL,
  motif_avant text,
  motif_apres text,
  origine text NOT NULL DEFAULT 'rouleau'
);
CREATE INDEX stock_fini_ml_non_facture_journal_roll ON stock_fini_ml_non_facture_journal (idstock_fini, le);
${grantApi('SELECT, INSERT', 'stock_fini_ml_non_facture_journal')}
${grantApi('USAGE, SELECT', 'SEQUENCE stock_fini_ml_non_facture_journal_id_seq')}
`,
  },
  {
    // Who did what in ETM / TRM (lib/journal-activite.ts, 2026-10-06): one row
    // per write request of an identified account, plus every 5xx answer. Read
    // by the agent « Rapport d'activité ». `idutilisateur` is the person
    // behind the session (an admin's « Voir comme » goes in `voir_comme`).
    // Rows older than a year are deleted (purgerJournal), so DELETE is granted.
    name: '0011_journal_activite',
    sql: `
CREATE TABLE journal_activite (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  le timestamptz NOT NULL DEFAULT now(),
  idutilisateur bigint NOT NULL,
  voir_comme bigint,
  appareil text,
  methode text NOT NULL,
  chemin text NOT NULL,
  statut smallint NOT NULL,
  duree_ms integer NOT NULL,
  origine text,
  ecran text,
  corps text,
  erreur text,
  ip text
);
CREATE INDEX journal_activite_utilisateur_le ON journal_activite (idutilisateur, le);
CREATE INDEX journal_activite_le ON journal_activite (le);
${grantApi('SELECT, INSERT, DELETE', 'journal_activite')}
${grantApi('USAGE, SELECT', 'SEQUENCE journal_activite_id_seq')}
`,
  },
  {
    // TRM menu « Fournitures » (LIVA #1263, Nicolas + Vincent, 2026-10-07):
    // every material that is not yarn. Aiguilles and platines only for now
    // (Vincent, 2026-10-07); another type = one row in trm_fourniture_type.
    // Replaces Nicolas's Google sheet « Stock aiguille ».
    // TRM-only tables: nothing here touches ETM's Fils screens.
    //  - trm_fourniture_type: Aiguille, Platine (avec_position =
    //    the article sits on the cylindre or the plateau).
    //  - trm_fourniture_article: a reference (« Vo LS 83.41 G003 »), SHARED by the
    //    métiers that take it; trm_fourniture_article_constructeur = the
    //    constructeurs accepted for it (the same reference comes from Groz,
    //    Samsung, Neetex…).
    //  - trm_fourniture_article_metier: the references a métier takes — ALL mounted
    //    at once — with the quantity a montage takes (typed by Nicolas), the
    //    constructeur mounted now and since when.
    //  - trm_fourniture_montage (+ _ligne): one « set change » on a métier — one or
    //    several references replaced at once, taken out of stock then.
    //  - trm_fourniture_mouvement: the stock, as signed movements per article and
    //    constructeur (NULL = not split by constructeur): entree (+, an order
    //    received), sortie (−, a montage), inventaire (± the correction a count
    //    made). Stock = Σ quantite.
    //  - trm_fourniture_fournisseur (+ _type): who we buy from, by type.
    name: '0012_fournitures_trm',
    sql: `
CREATE TABLE trm_fourniture_type (
  idfourniture_type bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nom text NOT NULL,
  avec_position boolean NOT NULL DEFAULT false,
  rang integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX trm_fourniture_type_nom ON trm_fourniture_type (lower(nom));
INSERT INTO trm_fourniture_type (nom, avec_position, rang) VALUES
  ('Aiguille', true, 1), ('Platine', false, 2);

CREATE TABLE trm_fourniture_constructeur (
  idfourniture_constructeur bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nom text NOT NULL,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par bigint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX trm_fourniture_constructeur_nom ON trm_fourniture_constructeur (lower(nom));

CREATE TABLE trm_fourniture_fournisseur (
  idfourniture_fournisseur bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nom text NOT NULL,
  contact text,
  tel text,
  email text,
  commentaire text,
  archive boolean NOT NULL DEFAULT false,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par bigint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX trm_fourniture_fournisseur_nom ON trm_fourniture_fournisseur (lower(nom));
CREATE TABLE trm_fourniture_fournisseur_type (
  idfourniture_fournisseur bigint NOT NULL REFERENCES trm_fourniture_fournisseur ON DELETE CASCADE,
  idfourniture_type bigint NOT NULL REFERENCES trm_fourniture_type ON DELETE CASCADE,
  PRIMARY KEY (idfourniture_fournisseur, idfourniture_type)
);

CREATE TABLE trm_fourniture_article (
  idfourniture_article bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfourniture_type bigint NOT NULL REFERENCES trm_fourniture_type,
  reference text NOT NULL,
  position text CHECK (position IN ('cylindre', 'plateau')),
  commentaire text,
  archive boolean NOT NULL DEFAULT false,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par bigint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX trm_fourniture_article_reference ON trm_fourniture_article (idfourniture_type, lower(reference));
CREATE TABLE trm_fourniture_article_constructeur (
  idfourniture_article bigint NOT NULL REFERENCES trm_fourniture_article ON DELETE CASCADE,
  idfourniture_constructeur bigint NOT NULL REFERENCES trm_fourniture_constructeur ON DELETE CASCADE,
  PRIMARY KEY (idfourniture_article, idfourniture_constructeur)
);

CREATE TABLE trm_fourniture_article_metier (
  idmachine bigint NOT NULL,
  idfourniture_article bigint NOT NULL REFERENCES trm_fourniture_article ON DELETE CASCADE,
  rang integer NOT NULL DEFAULT 0,
  quantite integer CHECK (quantite > 0),
  idfourniture_constructeur bigint REFERENCES trm_fourniture_constructeur ON DELETE SET NULL,
  date_montage date,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (idmachine, idfourniture_article)
);

CREATE TABLE trm_fourniture_montage (
  idfourniture_montage bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idmachine bigint NOT NULL,
  date_montage date NOT NULL,
  commentaire text,
  saisi_le timestamptz NOT NULL DEFAULT now(),
  saisi_par bigint NOT NULL DEFAULT 0
);
CREATE INDEX trm_fourniture_montage_metier ON trm_fourniture_montage (idmachine, date_montage);
CREATE TABLE trm_fourniture_montage_ligne (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfourniture_montage bigint NOT NULL REFERENCES trm_fourniture_montage ON DELETE CASCADE,
  idfourniture_article bigint NOT NULL REFERENCES trm_fourniture_article,
  idfourniture_constructeur bigint REFERENCES trm_fourniture_constructeur,
  quantite integer NOT NULL CHECK (quantite > 0)
);

CREATE TABLE trm_fourniture_mouvement (
  idfourniture_mouvement bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfourniture_article bigint NOT NULL REFERENCES trm_fourniture_article,
  idfourniture_constructeur bigint REFERENCES trm_fourniture_constructeur,
  type text NOT NULL CHECK (type IN ('entree', 'sortie', 'inventaire')),
  quantite integer NOT NULL,
  date_mouvement date NOT NULL,
  idfourniture_fournisseur bigint REFERENCES trm_fourniture_fournisseur,
  idfourniture_montage bigint REFERENCES trm_fourniture_montage ON DELETE CASCADE,
  commentaire text,
  saisi_le timestamptz NOT NULL DEFAULT now(),
  saisi_par bigint NOT NULL DEFAULT 0
);
CREATE INDEX trm_fourniture_mouvement_article ON trm_fourniture_mouvement (idfourniture_article, date_mouvement);

${grantApi('SELECT, INSERT, UPDATE, DELETE', 'trm_fourniture_type, trm_fourniture_constructeur, trm_fourniture_fournisseur, trm_fourniture_fournisseur_type, trm_fourniture_article, trm_fourniture_article_constructeur, trm_fourniture_article_metier, trm_fourniture_montage, trm_fourniture_montage_ligne, trm_fourniture_mouvement')}
${grantApi('USAGE, SELECT', 'SEQUENCE trm_fourniture_type_idfourniture_type_seq, trm_fourniture_constructeur_idfourniture_constructeur_seq, trm_fourniture_fournisseur_idfourniture_fournisseur_seq, trm_fourniture_article_idfourniture_article_seq, trm_fourniture_montage_idfourniture_montage_seq, trm_fourniture_montage_ligne_id_seq, trm_fourniture_mouvement_idfourniture_mouvement_seq')}
`,
  },
  {
    // TRM Atelier › Maintenance — the history of every maintenance item
    // (2026-10-07, the régleurs). Until now each item kept only its LAST date
    // and comment (machine.date_maintenance / nett_platines / … and their
    // comm_*, operation_maintenance_metier, operation_maintenance.date_derniere),
    // each « Effectué ce jour » overwriting the previous one. One row per time
    // an item was done; the item's stored date + comment stay the copy of its
    // latest row (routes/maintenance-trm.ts keeps them in step).
    //  - idmachine NULL = an atelier item (operation_maintenance.portee = 'atelier').
    //  - item: 'rouloir', a garniture column name, or 'operation' (+ its id).
    //  - reprise: seeded here from the date each item carried — the only past
    //    fact the base held. No person, no earlier entries exist.
    name: '0013_maintenance_journal_trm',
    sql: `
CREATE TABLE trm_maintenance_journal (
  idjournal bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idmachine bigint,
  item text NOT NULL CHECK (item IN ('rouloir', 'nett_platines', 'nett_cylindre', 'nett_plateau', 'chg_aiguilles', 'chg_platines', 'pulsonique', 'operation')),
  idoperation_maintenance bigint,
  date_fait date NOT NULL,
  commentaire text,
  reprise boolean NOT NULL DEFAULT false,
  saisi_le timestamptz NOT NULL DEFAULT now(),
  saisi_par bigint NOT NULL DEFAULT 0,
  CHECK ((item = 'operation') = (idoperation_maintenance IS NOT NULL))
);
CREATE INDEX trm_maintenance_journal_item ON trm_maintenance_journal (idmachine, item, idoperation_maintenance, date_fait);
INSERT INTO trm_maintenance_journal (idmachine, item, date_fait, commentaire, reprise)
  SELECT idmachine, 'rouloir', date_maintenance, NULLIF(trim(observation_maintenace::text), ''), true
  FROM machine WHERE date_maintenance > DATE '1900-01-01';
${[
  ['nett_platines', 'comm_nett_platines'],
  ['nett_cylindre', 'comm_nett_cylindre'],
  ['nett_plateau', 'comm_nett_plateau'],
  ['chg_aiguilles', 'comm_chg_aiguilles'],
  ['chg_platines', 'comm_chg_platines'],
  ['pulsonique', 'comm_pulsonque'],
].map(([d, c]) => `INSERT INTO trm_maintenance_journal (idmachine, item, date_fait, commentaire, reprise)
  SELECT idmachine, '${d}', ${d}, NULLIF(trim(${c}::text), ''), true
  FROM machine WHERE ${d} > DATE '1900-01-01';`).join('\n')}
INSERT INTO trm_maintenance_journal (idmachine, item, idoperation_maintenance, date_fait, commentaire, reprise)
  SELECT idmachine, 'operation', idoperation_maintenance, date_derniere, NULLIF(trim(commentaire), ''), true
  FROM operation_maintenance_metier WHERE date_derniere > DATE '1900-01-01';
INSERT INTO trm_maintenance_journal (idmachine, item, idoperation_maintenance, date_fait, reprise)
  SELECT NULL, 'operation', idoperation_maintenance, date_derniere, true
  FROM operation_maintenance WHERE portee = 'atelier' AND date_derniere > DATE '1900-01-01';
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'trm_maintenance_journal')}
${grantApi('USAGE, SELECT', 'SEQUENCE trm_maintenance_journal_idjournal_seq')}
`,
  },
  {
    // Fils › Références — the supplier's delivery time of a yarn coloris, in
    // WEEKS (2026-10-07, Vincent: 730 PES/CU and 280/48/1 PES HT take months to
    // arrive). With the measured consumption it turns « stock mini » into a
    // reasoned figure: mini ≈ kg per week × (délai + safety margin), see
    // lib/fil-consommation.ts. Per coloris because colori_fil is already per
    // supplier variant. 0 = not filled in (numeric columns default 0, R17).
    name: '0014_colori_fil_delai_appro',
    sql: `ALTER TABLE colori_fil ADD COLUMN delai_appro integer NOT NULL DEFAULT 0;`,
  },
  {
    // Sous-traitants › Commandes split into Ennoblissement and Tricotage
    // (2026-10-11): whoever had « Commandes » hidden keeps both hidden. The
    // old key is left in place, unused and harmless.
    name: '0015_ecrans_sst_ennoblissement_tricotage',
    sql: `INSERT INTO permission (idutilisateur, app, cle)
SELECT p.idutilisateur, p.app, n.cle
FROM permission p
CROSS JOIN (VALUES ('hide_sous_traitants_ennoblissement'), ('hide_sous_traitants_tricotage')) AS n (cle)
WHERE p.app = 'etm' AND p.cle = 'hide_sous_traitants_commandes'
ON CONFLICT DO NOTHING;`,
  },
  {
    // Clients › Commandes — when a READY line leaves is the client's call, not
    // the délai's (2026-10-11, Isabelle's review of the order colours): the
    // délai (date_livraison) stays the end of production, the line now says how
    // it ships. 0 = dès que prête, 1 = à la date convenue avec le client
    // (date_expedition_prevue), 2 = sur appel du client. Read by
    // lib/urgence-commande-client.ts. The first délai ever given goes in the
    // legacy column delai_annonce, empty on every line until now (1 row of
    // ~9 000, 2021): written by the API, never backfilled — NULL = unknown.
    name: '0016_ligne_client_mode_livraison',
    sql: `
ALTER TABLE ligne_commande_client
  ADD COLUMN mode_livraison smallint NOT NULL DEFAULT 0,
  ADD COLUMN date_expedition_prevue date,
  ADD CONSTRAINT ligne_commande_client_mode_livraison_check CHECK (mode_livraison IN (0, 1, 2));
`,
  },
  {
    // Fournitures › Stock (LIVA #1285, Mickaël + Vincent, 2026-10-12): the
    // régleur moves needles from the stock to the atelier's buffer stock
    // (« stock tampon », where the bonnetiers help themselves; its refill is
    // the physical orange / red markers, not tracked here). A fourth movement
    // type, negative like a montage's sortie but with no métier.
    name: '0017_fourniture_mouvement_tampon',
    sql: `
ALTER TABLE trm_fourniture_mouvement
  DROP CONSTRAINT trm_fourniture_mouvement_type_check,
  ADD CONSTRAINT trm_fourniture_mouvement_type_check CHECK (type IN ('entree', 'sortie', 'inventaire', 'tampon'));
`,
  },
  {
    // A reprise is DATA, no longer an « R » typed onto the lot (decision Vincent
    // 2026-10-12, lib/reprises.ts): the lot keeps the dyer's number, each
    // episode is a row — sent back (who, when, why), returned (who, when, which
    // BL) — with one row per roll it covers (a reprise can take part of a lot).
    // `lot_avant` keeps the lot's measures before the rework; `origine =
    // 'historique'` rows come from the old suffixes (undated, the suffixed text
    // kept in `lot_saisi`). Never deleted: the API role may not DELETE.
    name: '0018_reprise_lots',
    sql: `
CREATE TABLE reprise (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idligne_commande_sous_traitant bigint NOT NULL,
  lot text NOT NULL,
  rang int NOT NULL CHECK (rang > 0),
  statut text NOT NULL CHECK (statut IN ('ouverte', 'close')),
  origine text NOT NULL CHECK (origine IN ('geste', 'historique')),
  motif text,
  envoye_le timestamptz,
  envoye_par_id bigint,
  envoye_par text,
  retour_le timestamptz,
  retour_par_id bigint,
  retour_par text,
  idged_retour bigint,
  run_retour text,
  lot_avant jsonb,
  lot_saisi text,
  UNIQUE (idligne_commande_sous_traitant, lot, rang)
);
CREATE UNIQUE INDEX reprise_une_ouverte ON reprise (idligne_commande_sous_traitant, lot) WHERE statut = 'ouverte';
CREATE TABLE reprise_piece (
  idreprise bigint NOT NULL REFERENCES reprise (id),
  idstock_fini bigint NOT NULL,
  poids_avant double precision,
  metrage_avant double precision,
  poids_apres double precision,
  metrage_apres double precision,
  revenu_le timestamptz,
  PRIMARY KEY (idreprise, idstock_fini)
);
CREATE INDEX reprise_piece_rouleau ON reprise_piece (idstock_fini);
${grantApi('SELECT, INSERT, UPDATE', 'reprise, reprise_piece')}
${grantApi('USAGE, SELECT', 'SEQUENCE reprise_id_seq')}
`,
  },
  {
    // Clients › Commandes — a 4th mode de livraison (2026-10-13, Vincent): 3 = « commande
    // complète », a ready line ships with the whole order, once no other line of the order
    // is still in production (lib/urgence-commande-client.ts).
    name: '0019_ligne_client_mode_commande_complete',
    sql: `
ALTER TABLE ligne_commande_client
  DROP CONSTRAINT ligne_commande_client_mode_livraison_check,
  ADD CONSTRAINT ligne_commande_client_mode_livraison_check CHECK (mode_livraison IN (0, 1, 2, 3));
`,
  },
  {
    // Fils › Commandes — a yarn supplier's invoice is ticked « réglée » on its
    // document card (LIVA #1292, Pierre-Emmanuel, 2026-10-13): who ticked it and
    // when, on the ged row itself (only `IDtype_doc = 1` facture fil uses it,
    // lib/facture-fil-reglement.ts). NULL = à régler. Every invoice already
    // filed on 2026-10-13 (prod max IDged = 10887 that day) starts réglée, by
    // decision Vincent, so the list does not open on years of false « à régler ».
    name: '0020_ged_facture_fil_reglee',
    sql: `
ALTER TABLE ged
  ADD COLUMN regle_le timestamptz,
  ADD COLUMN regle_par_id bigint,
  ADD COLUMN regle_par text;
UPDATE ged SET regle_le = TIMESTAMPTZ '2026-10-13 00:00:00 Europe/Paris',
               regle_par = 'Reprise : factures antérieures au 13/10/2026'
  WHERE idtype_doc = 1 AND idged <= 10887;
`,
  },
  {
    // Fils › Commandes — « Clôturer quand même » (decision Vincent 2026-10-13,
    // lib/cycle-commande-fil.ts): a received yarn order is terminée only once
    // its organic lots are GOTS-certified and its invoices attached and paid;
    // a person holding `cloturer_commande_fil` may close it anyway, with a
    // reason. Append-only: the latest row of an order says whether it is
    // forced closed ('cloture') or no longer ('annulation').
    name: '0021_commande_fil_cloture',
    sql: `
CREATE TABLE commande_fil_cloture (
  id bigserial PRIMARY KEY,
  idcommande_fil bigint NOT NULL,
  action text NOT NULL CHECK (action IN ('cloture', 'annulation')),
  le timestamptz NOT NULL DEFAULT now(),
  par_id bigint,
  par text,
  motif text NOT NULL DEFAULT ''
);
CREATE INDEX commande_fil_cloture_commande ON commande_fil_cloture (idcommande_fil, le DESC);
${grantApi('SELECT, INSERT', 'commande_fil_cloture')}
${grantApi('USAGE, SELECT', 'SEQUENCE commande_fil_cloture_id_seq')}
`,
  },
  {
    // Fils › Stock — which yarn lots ETM sees (LIVA #1293, Isabelle, decision
    // Vincent 2026-10-13). stock_fil holds every lot stored at TRM: ETM's own
    // (IDclient 1 « Ets Malterre ») and its clients' consigned yarn. Most of the
    // latter is none of ETM's business (Sofileta, Hermès…), but a few clients
    // consign yarn that TRM knits on ETM orders — Sigvaris' PA66 for 180102,
    // all of La Gentle Factory's, Gant Maille's thermosoie — and ETM must see
    // those to affect them on the sst line (#1159). `gere_par_etm` is decided
    // per lot, at entry, from the client's list below; idref_fil 0 = every yarn
    // of that client. lib/fil-gere-etm.ts reads both. Backfill: the three
    // clients measured on 2026-10-13 (every one of their lots knitted so far
    // went into an ETM order), guarded so a database without them runs too.
    name: '0022_stock_fil_gere_par_etm',
    sql: `
ALTER TABLE stock_fil ADD COLUMN gere_par_etm smallint NOT NULL DEFAULT 0;
CREATE TABLE fil_gere_par_etm (
  idclient bigint NOT NULL,
  idref_fil bigint NOT NULL DEFAULT 0,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par text,
  PRIMARY KEY (idclient, idref_fil)
);
${grantApi('SELECT, INSERT, DELETE', 'fil_gere_par_etm')}
INSERT INTO fil_gere_par_etm (idclient, idref_fil, cree_par)
SELECT v.idclient, v.idref_fil, 'Reprise #1293'
FROM (VALUES (8, 0), (524, 64), (1023, 68)) AS v (idclient, idref_fil)
WHERE EXISTS (SELECT 1 FROM client c WHERE c.idclient = v.idclient AND c.idsociete = 2);
UPDATE stock_fil sf SET gere_par_etm = 1
WHERE EXISTS (SELECT 1 FROM fil_gere_par_etm g
              WHERE g.idclient = sf.idclient AND g.idref_fil IN (0, sf.idref_fil));
`,
  },
  {
    // Clients › Gestion — « Relance sur appel » per client (Vincent, 2026-10-14): a ready line
    // « sur appel » turns red this many days after its délai (lib/urgence-commande-client.ts).
    // 0 = the default (SEUILS_URGENCE.relanceAppel, 120 j); some clients call much later by
    // design. ETM's fiche only — TRM's never names it.
    name: '0023_client_relance_sur_appel',
    sql: `
ALTER TABLE client ADD COLUMN relance_sur_appel integer NOT NULL DEFAULT 0
  CHECK (relance_sur_appel >= 0);
`,
  },
  {
    // Journal d'activité — what a save really changed (2026-10-14): the order
    // screens send their whole form on « Enregistrer », so the body alone
    // cannot say what moved. { colonne: [avant, après] } of the row, read
    // before and after the request (lib/journal-activite.ts SUIVIS).
    name: '0024_journal_activite_changements',
    sql: `
ALTER TABLE journal_activite ADD COLUMN changements jsonb;
`,
  },
  {
    // Tombé Métier › Échantillons (claude_doc/echantillons_plan.md): the écru
    // reference a sample became. 0 = none — the legacy had no link at all, the
    // three known passages were written by hand in the comment and are linked
    // here (7 → 316, 12 → 027, 52 → 328; Vincent 2026-10-21). A passage closes
    // the sample, so they are archived too.
    name: '0025_ref_echantillon_idref_ecru',
    sql: `
ALTER TABLE ref_echantillon ADD COLUMN idref_ecru bigint DEFAULT 0;
UPDATE ref_echantillon e
   SET idref_ecru = r.idref_ecru, archive = 1
  FROM (VALUES (7::bigint, '316'), (12::bigint, '027'), (52::bigint, '328')) AS h(idref_echantillon, reference)
  JOIN ref_ecru r ON r.reference = h.reference
 WHERE e.idref_echantillon = h.idref_echantillon
   AND COALESCE(e.idref_ecru, 0) = 0;
`,
  },
  {
    // Tombé Métier › Échantillons: the fabric's measures, typed by Nico until
    // now in the comment. Off the machine (tombé métier — what ref_ecru calls
    // laize_tbm / poids_m2_tbm, copied there by « Créer la référence ») and
    // after the internal wash every sample gets (« pré-industriel », the
    // finished-fabric estimate; Vincent 2026-10-21). cm and g/m², 0 = not
    // measured. Numeric columns get DEFAULT 0 (CLAUDE.md § PostgreSQL).
    name: '0026_ref_echantillon_mesures',
    sql: `
ALTER TABLE ref_echantillon
  ADD COLUMN laize_tbm double precision DEFAULT 0,
  ADD COLUMN poids_m2_tbm double precision DEFAULT 0,
  ADD COLUMN laize_lave double precision DEFAULT 0,
  ADD COLUMN poids_m2_lave double precision DEFAULT 0;
`,
  },
  {
    // Tombé Métier › Échantillons: follow-up of the research (Vincent
    // 2026-10-21) — every open sample carries its next relance date (amber 7
    // days before, red from it, lib/echantillons.ts), set at creation and on
    // each relance to +30 days; the samples open at deploy start from today
    // + 30 rather than all red at once. Each relance done is journaled with
    // who and a note — append-only by use (the API only INSERTs and SELECTs).
    // `auteur` is the name at the time, like stock_fini_mesure_journal.
    name: '0027_echantillon_relance',
    sql: `
ALTER TABLE ref_echantillon ADD COLUMN date_relance date;
UPDATE ref_echantillon SET date_relance = CURRENT_DATE + 30
 WHERE COALESCE(archive, 0) = 0 AND COALESCE(idref_ecru, 0) = 0;
CREATE TABLE echantillon_relance (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idref_echantillon bigint NOT NULL,
  le timestamptz NOT NULL DEFAULT now(),
  idutilisateur bigint NOT NULL,
  auteur text NOT NULL,
  note text NOT NULL DEFAULT '',
  prochaine_relance date
);
CREATE INDEX echantillon_relance_echantillon ON echantillon_relance (idref_echantillon, le);
${grantApi('SELECT, INSERT', 'echantillon_relance')}
${grantApi('USAGE, SELECT', 'SEQUENCE echantillon_relance_id_seq')}
`,
  },
  {
    // Finis › Tarifs rework (LIVA #1298, Vincent 2026-10-21).
    // • A simulation remembers where it came from — a sample
    //   (idref_echantillon) or a client's reference (idref_fini + its coloris
    //   + idclient) — so it can be compared with the reference's catalogue
    //   price and the client's real price.
    // • mult_auto = 1: the ennoblissement uplift is MATEL's rendement grid,
    //   like the catalogue price (Isabelle's ticket: it was missing). Rows
    //   that carried a hand-typed multiplicateur keep it (mult_auto = 0).
    // • gots / ajust_ennoblissement (%, e.g. -10 for a negotiated dyer price)
    //   / frais_gestion_fil (%) are levers of the simulation.
    // • asso_fil_tarif.prix_achat: the yarn's PURCHASE price; the line's
    //   €/Kg is prix_achat × (1 + frais_gestion_fil). The old `prix` already
    //   held the 5 % (ref_fil.prix_kg = selected offer × 1.05), hence ÷ 1.05.
    // • ref_fil / colori_fil.idoffre_retenue: the supplier offer the base
    //   price was set from (Fils › Références, « Retenir »), 0 = typed by hand.
    name: '0028_tarif_simulation_leviers',
    sql: `
ALTER TABLE ref_tarif
  ADD COLUMN idref_fini bigint DEFAULT 0,
  ADD COLUMN idcoloris bigint DEFAULT 0,
  ADD COLUMN idclient bigint DEFAULT 0,
  ADD COLUMN idref_echantillon bigint DEFAULT 0,
  ADD COLUMN date_creation date,
  ADD COLUMN mult_auto smallint DEFAULT 1,
  ADD COLUMN gots smallint DEFAULT 0,
  ADD COLUMN ajust_ennoblissement double precision DEFAULT 0,
  ADD COLUMN frais_gestion_fil double precision DEFAULT 5;
UPDATE ref_tarif SET mult_auto = 0 WHERE COALESCE(multiplicateur, 0) <> 0;
ALTER TABLE asso_fil_tarif ADD COLUMN prix_achat double precision DEFAULT 0;
UPDATE asso_fil_tarif SET prix_achat = COALESCE(prix, 0) / 1.05;
ALTER TABLE ref_fil ADD COLUMN idoffre_retenue bigint DEFAULT 0;
ALTER TABLE colori_fil ADD COLUMN idoffre_retenue bigint DEFAULT 0;
`,
  },
  {
    // Qualité › Suivi lots owns the lot's cycle (LIVA #1304, decision Vincent
    // 2026-10-22, lib/rapport-controle-lot.ts):
    // • the rapport de contrôle leaves per lot and per client from Suivi lots,
    //   no longer on the BL email — one row per send, never updated or deleted;
    //   `pieces` = the client's rolls the report listed.
    // • the client's answer to a soumission is recorded there too, on the
    //   legacy reponse_soumission (empty since 2026-01: nobody recorded it),
    //   with the why of a refusal and who typed it.
    name: '0029_rapport_controle_lot',
    sql: `
CREATE TABLE rapport_controle_envoi (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idsuivilot bigint NOT NULL,
  idligne_commande_sous_traitant bigint NOT NULL,
  lot text NOT NULL,
  idclient bigint NOT NULL,
  envoye_le timestamptz NOT NULL DEFAULT now(),
  envoye_par_id bigint NOT NULL DEFAULT 0,
  envoye_par text,
  destinataires text,
  pieces bigint[] NOT NULL DEFAULT '{}'
);
CREATE INDEX rapport_controle_envoi_lot ON rapport_controle_envoi (idligne_commande_sous_traitant, lot);
${grantApi('SELECT, INSERT', 'rapport_controle_envoi')}
${grantApi('USAGE, SELECT', 'SEQUENCE rapport_controle_envoi_id_seq')}
ALTER TABLE reponse_soumission
  ADD COLUMN commentaire text,
  ADD COLUMN saisi_le timestamptz,
  ADD COLUMN saisi_par_id bigint DEFAULT 0,
  ADD COLUMN saisi_par text,
  ADD COLUMN idsuivilot bigint DEFAULT 0;
`,
  },
  {
    // The délai question of a sous-traitant order (LIVA #1314, lib/delai-sst.ts):
    // « Relancer » (e-mail / phone — a Point sent is read from point_sst, never
    // copied here), « Repousser » (new échéance + motif + who the wait is
    // imputable to) and each line's délai received. Append-only: the API role
    // may SELECT and INSERT, never UPDATE or DELETE.
    name: '0030_delai_sst_evenement',
    sql: `
CREATE TABLE delai_sst_evenement (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idcommande_sous_traitant bigint NOT NULL,
  idligne_commande_sous_traitant bigint NOT NULL DEFAULT 0,
  type text NOT NULL CHECK (type IN ('relance', 'report', 'delai_recu')),
  le timestamptz NOT NULL DEFAULT now(),
  canal text CHECK (canal IN ('email', 'telephone')),
  note text,
  echeance date,
  motif text,
  imputable text CHECK (imputable IN ('sous_traitant', 'malterre')),
  delai_donne date,
  origine text NOT NULL DEFAULT 'geste' CHECK (origine IN ('geste', 'historique')),
  par_id bigint NOT NULL DEFAULT 0,
  par text,
  CHECK (type <> 'report' OR (echeance IS NOT NULL AND motif IS NOT NULL AND imputable IS NOT NULL)),
  CHECK (type <> 'relance' OR canal IS NOT NULL)
);
CREATE INDEX delai_sst_evenement_commande ON delai_sst_evenement (idcommande_sous_traitant, le);
${grantApi('SELECT, INSERT', 'delai_sst_evenement')}
${grantApi('USAGE, SELECT', 'SEQUENCE delai_sst_evenement_id_seq')}
`,
  },
  {
    // Two soumissions, at two moments of the dye (LIVA #1313, decision Vincent
    // 2026-10-22, lib/soumission-lot.ts):
    // • designation_client.soumettre becomes a bit set: 1 = stabilités (the
    //   rolls, before shipping — what it meant so far), 2 = coloris (a sample
    //   after the dye, before the stenter: the client answers « coloris validé »).
    //   The clients who only ever submitted before the reception (prod, 2025 →
    //   2026-10: Empreinte 32 lots, Simone Pérèle 20, Agape 18, Allande 11,
    //   Séduction Santoul 3 — never after) switch to coloris; Allande had no
    //   reference ticked, its 228/122 (the one it was submitted) is.
    // • soumission_lot: what each send was (the envoi_email type 15 row stays
    //   the mail log, it cannot tell the two apart); history is inferred by
    //   date against the lot's reception.
    // • ok_a_ramer_envoi: the mail telling the dyer to put the lot on the
    //   stenter once the client accepted the coloris.
    // • reponse_soumission.nature: which soumission the client answered.
    // • reprise.nature: a reprise re-dyes (asks the coloris again) or only
    //   goes back on the stenter.
    name: '0031_soumission_coloris',
    sql: `
UPDATE designation_client SET soumettre = 2
WHERE COALESCE(archive, 0) = 0
  AND ((idclient IN (22, 31, 48, 234) AND soumettre = 1) OR (idclient = 28 AND idref_fini = 2));
CREATE TABLE soumission_lot (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nature text NOT NULL CHECK (nature IN ('coloris', 'stabilites')),
  idcommande_sous_traitant bigint NOT NULL,
  idligne_commande_sous_traitant bigint NOT NULL DEFAULT 0,
  idsuivilot bigint NOT NULL DEFAULT 0,
  lot text NOT NULL,
  idcommande_client bigint NOT NULL DEFAULT 0,
  envoyee_le timestamptz NOT NULL DEFAULT now(),
  envoyee_par_id bigint NOT NULL DEFAULT 0,
  envoyee_par text,
  destinataires text
);
CREATE INDEX soumission_lot_commande ON soumission_lot (idcommande_sous_traitant);
CREATE TABLE ok_a_ramer_envoi (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idsuivilot bigint NOT NULL,
  idcommande_sous_traitant bigint NOT NULL,
  lot text NOT NULL,
  envoye_le timestamptz NOT NULL DEFAULT now(),
  envoye_par_id bigint NOT NULL DEFAULT 0,
  envoye_par text,
  destinataires text
);
CREATE INDEX ok_a_ramer_envoi_commande ON ok_a_ramer_envoi (idcommande_sous_traitant);
${grantApi('SELECT, INSERT', 'soumission_lot, ok_a_ramer_envoi')}
${grantApi('USAGE, SELECT', 'SEQUENCE soumission_lot_id_seq, ok_a_ramer_envoi_id_seq')}
ALTER TABLE reponse_soumission ADD COLUMN nature text CHECK (nature IN ('coloris', 'stabilites'));
ALTER TABLE reprise ADD COLUMN nature text NOT NULL DEFAULT 'rame' CHECK (nature IN ('rame', 'teinture'));
`,
  },
  {
    // Clients › Gestion — « Facturation douanière » per client (LIVA #1311,
    // 2026-10-22): the invoice prints the origin declaration and, per avis,
    // HS code + EXW + gross / net weights (lib/facture-douane.ts). ETM's fiche
    // only — TRM's never names it. 0032: 0031 is taken on another branch.
    name: '0032_client_facturation_douaniere',
    sql: `
ALTER TABLE client ADD COLUMN facturation_douaniere integer NOT NULL DEFAULT 0
  CHECK (facturation_douaniere IN (0, 1));
`,
  },
  {
    // Clients › Commandes — a line confirmed while its coloris is still being
    // studied (decision Vincent + Isabelle 2026-10-22, lib/etude-ligne-client.ts):
    // the line points at ITS étude (one line = one étude) instead of a fictive
    // « coloris à étudier » coloris; the étude's acceptance writes the new
    // coloris on the line. While it waits, the line asks no délai, only a
    // relance: etude_col_relance keeps each one as a fact (append-only), so
    // the relance clock restarts from it.
    name: '0033_ligne_client_etude',
    sql: `
ALTER TABLE ligne_commande_client ADD COLUMN idetude_col bigint NOT NULL DEFAULT 0;
CREATE INDEX ligne_commande_client_etude ON ligne_commande_client (idetude_col) WHERE idetude_col > 0;
CREATE TABLE etude_col_relance (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idetude_col bigint NOT NULL,
  cible text NOT NULL CHECK (cible IN ('labo', 'client')),
  relancee_le timestamptz NOT NULL DEFAULT now(),
  par_id bigint NOT NULL DEFAULT 0,
  par text,
  idligne_commande_client bigint NOT NULL DEFAULT 0
);
CREATE INDEX etude_col_relance_etude ON etude_col_relance (idetude_col);
${grantApi('SELECT, INSERT', 'etude_col_relance')}
${grantApi('USAGE, SELECT', 'SEQUENCE etude_col_relance_id_seq')}
`,
  },
  {
    // A client may be DISPENSED of a lot's rapport de contrôle (decision
    // Vincent 2026-10-23): Le teeshirt propre's lots validated before it asked
    // for RCs owed one after the #1304 switch, and receiving it months later
    // would puzzle the client. One row per (sst line, lot, client), with its
    // why; the lot then owes that client nothing (lib/rapport-controle-lot.ts).
    // Append-only, written by scripts/rc-dispense.ts.
    name: '0034_rapport_controle_dispense',
    sql: `
CREATE TABLE rapport_controle_dispense (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idligne_commande_sous_traitant bigint NOT NULL,
  lot text NOT NULL,
  idclient bigint NOT NULL,
  motif text NOT NULL,
  saisi_le timestamptz NOT NULL DEFAULT now(),
  saisi_par text
);
CREATE INDEX rapport_controle_dispense_lot ON rapport_controle_dispense (idligne_commande_sous_traitant, lot);
${grantApi('SELECT, INSERT', 'rapport_controle_dispense')}
${grantApi('USAGE, SELECT', 'SEQUENCE rapport_controle_dispense_id_seq')}
`,
  },
  {
    // Yarn reserved for a client order line (decision Vincent 2026-10-23,
    // lib/reservation-fil.ts): first on a yarn ORDER line still to receive,
    // moved onto the lot when that lot is created from (or linked to) the
    // order line, then taken by the knitting order launched from the client
    // line, which writes the usual asso_fil_lignecmdsst row. State is derived
    // from the columns (etatReservation); a remainder never received is
    // released (liberee_le + motif), kept for the line's history.
    name: '0035_reservation_fil',
    sql: `
CREATE TABLE reservation_fil (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idligne_commande_client bigint NOT NULL,
  idref_fil bigint NOT NULL,
  idcolori_fil bigint NOT NULL DEFAULT 0,
  quantite numeric(12, 2) NOT NULL CHECK (quantite > 0),
  idref_fil_commande bigint NOT NULL DEFAULT 0,
  idstock_fil bigint NOT NULL DEFAULT 0,
  idligne_commande_sous_traitant bigint NOT NULL DEFAULT 0,
  idasso_fil_lignecmdsst bigint NOT NULL DEFAULT 0,
  liberee_le timestamptz,
  motif_liberation text,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text
);
CREATE INDEX reservation_fil_ligne ON reservation_fil (idligne_commande_client);
CREATE INDEX reservation_fil_commande_fil ON reservation_fil (idref_fil_commande) WHERE idref_fil_commande > 0;
CREATE INDEX reservation_fil_lot ON reservation_fil (idstock_fil) WHERE idstock_fil > 0;
CREATE INDEX reservation_fil_fil ON reservation_fil (idref_fil, idcolori_fil);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'reservation_fil')}
${grantApi('USAGE, SELECT', 'SEQUENCE reservation_fil_id_seq')}
`,
  },  {
    // Finis › Références — the two controls of a received dye lot, per finished
    // reference (decision Vincent 2026-10-26, order 3885: the fencing-piste
    // matter 119B is measured by nobody, by agreement). 1 = asked IN FULL
    // (laize, poids, stabilités), 0 = never asked by the lot cycle, the Point
    // to the dyer nor Qualité › Analyse (lib/controles-lot.ts). Both on by
    // default: no change for the existing references.
    name: '0036_ref_fini_controles',
    sql: `
ALTER TABLE ref_fini
  ADD COLUMN controle_ennoblisseur smallint NOT NULL DEFAULT 1,
  ADD COLUMN controle_malterre smallint NOT NULL DEFAULT 1,
  ADD CONSTRAINT ref_fini_controle_ennoblisseur_check CHECK (controle_ennoblisseur IN (0, 1)),
  ADD CONSTRAINT ref_fini_controle_malterre_check CHECK (controle_malterre IN (0, 1));
`,
  },
  {
    // Tombé Métier — the freinte de tricotage typed on the fiche when the
    // measured one must not be used (decision Vincent 2026-10-26,
    // lib/freinte-tricotage.ts). NULL on purpose, not the usual DEFAULT 0:
    // NULL = not forced (measured, else the matière default), 0 = forced to 0 %.
    // ref_ecru.rendement stays in place but nothing reads or writes it any more.
    name: '0037_ref_ecru_freinte_tricotage',
    sql: `
ALTER TABLE ref_ecru
  ADD COLUMN freinte_tricotage numeric(6, 4),
  ADD CONSTRAINT ref_ecru_freinte_tricotage_check CHECK (freinte_tricotage IS NULL OR (freinte_tricotage >= 0 AND freinte_tricotage < 0.5));
`,
  },
  {
    // Console Administration (admin.intra.etsmalterre.com, 2026-10-27): a third
    // membership beside the two companies, the console's gate
    // (lib/utilisateur-apps.ts). It carries no permission store: inside, each
    // section keeps its company's rights. Vincent and Isabelle at first.
    name: '0038_console_admin',
    sql: `
ALTER TABLE utilisateur_app
  DROP CONSTRAINT utilisateur_app_app_check,
  ADD CONSTRAINT utilisateur_app_app_check CHECK (app IN ('etm', 'trm', 'admin'));

INSERT INTO utilisateur_app (idutilisateur, app)
SELECT idutilisateur, 'admin' FROM utilisateur
WHERE type_compte = 'personne'
  AND (est_admin
   OR translate(lower(trim(coalesce(prenom, '')) || '|' || trim(coalesce(nom, ''))), 'àâäéèêëîïôöùûüç', 'aaaeeeeiioouuuc') IN (
        'vincent|malterre', 'isabelle|malterre'))
ON CONFLICT DO NOTHING;
`,
  },
  {
    // Clients › Commandes — the launch date of a line's next step (doctrine des
    // délais §5, decision Vincent 2026-10-28, lib/lancement-ligne.ts): the only
    // way to hold a line « à lancer » on purpose. Before the date the line is
    // neutral, from it red. NULL = no date (the line is red as before). Every
    // change is kept in lancement_ligne_client (append-only), the column holds
    // the latest value for the list's colour.
    name: '0039_ligne_client_lancement',
    sql: `
ALTER TABLE ligne_commande_client ADD COLUMN date_lancement date;
CREATE TABLE lancement_ligne_client (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idligne_commande_client bigint NOT NULL,
  date_lancement date,
  motif text,
  saisi_le timestamptz NOT NULL DEFAULT now(),
  saisi_par_id bigint NOT NULL DEFAULT 0,
  saisi_par text
);
CREATE INDEX lancement_ligne_client_ligne ON lancement_ligne_client (idligne_commande_client);
${grantApi('SELECT, INSERT', 'lancement_ligne_client')}
${grantApi('USAGE, SELECT', 'SEQUENCE lancement_ligne_client_id_seq')}
`,
  },
  {
    // The step a launch date holds (Vincent 2026-10-28): the tab where « Planifier » was clicked says
    // what waits — commander le fil, tricoter, ennoblir — so no free-text why is asked any more
    // (lancement_ligne_client.motif stays, unused). NULL = a date set before the step was kept.
    name: '0040_ligne_client_lancement_etape',
    sql: `
ALTER TABLE ligne_commande_client
  ADD COLUMN etape_lancement text,
  ADD CONSTRAINT ligne_commande_client_etape_lancement_check CHECK (etape_lancement IS NULL OR etape_lancement IN ('fil', 'tricotage', 'ennoblissement'));
ALTER TABLE lancement_ligne_client
  ADD COLUMN etape text,
  ADD CONSTRAINT lancement_ligne_client_etape_check CHECK (etape IS NULL OR etape IN ('fil', 'tricotage', 'ennoblissement'));
`,
  },
  {
    // ONE date per client line (Vincent 2026-10-28, doctrine des délais §8): date_livraison = « the line is
    // ready to ship on D », whatever the mode de livraison; the mode only says what follows « ready ». A
    // « date convenue » line's client date (date_expedition_prevue) becomes that D; the column stays,
    // no longer read nor written. delai_annonce keeps the first D = the engagement, never moved.
    // Moving D afterwards is a « report », journaled with its why and who it is due to (the QS reads
    // it: a client moving his own date is not a Malterre delay), append-only like the other journals.
    name: '0041_ligne_client_date_unique_reports',
    sql: `
UPDATE ligne_commande_client SET date_livraison = date_expedition_prevue
 WHERE mode_livraison = 1 AND date_expedition_prevue IS NOT NULL;
CREATE TABLE report_ligne_client (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idligne_commande_client bigint NOT NULL,
  ancienne_date date,
  nouvelle_date date,
  motif text NOT NULL,
  imputable text NOT NULL CHECK (imputable IN ('malterre', 'client', 'partenaire')),
  saisi_le timestamptz NOT NULL DEFAULT now(),
  saisi_par_id bigint NOT NULL DEFAULT 0,
  saisi_par text
);
CREATE INDEX report_ligne_client_ligne ON report_ligne_client (idligne_commande_client);
${grantApi('SELECT, INSERT', 'report_ligne_client')}
${grantApi('USAGE, SELECT', 'SEQUENCE report_ligne_client_id_seq')}
`,
  },
  {
    // « Commande complète » is a property of the ORDER, not of a line (Vincent 2026-10-28, doctrine
    // des délais §5 bis): the order ships in one go once every line is ready, around the latest D of
    // its lines. It was a line mode (3, migration 0019): an order mixing it with « dès que prête » lines
    // read both ways. Orders holding such a line switch to the flag; their lines go back to « dès que
    // prête » (mode 0), the only line mode meaningful under the flag.
    name: '0042_commande_client_expedition_complete',
    sql: `
ALTER TABLE commande_client ADD COLUMN expedition_complete boolean NOT NULL DEFAULT false;
UPDATE commande_client SET expedition_complete = true
 WHERE idcommande_client IN (SELECT idcommande_client FROM ligne_commande_client WHERE mode_livraison = 3);
UPDATE ligne_commande_client SET mode_livraison = 0 WHERE mode_livraison = 3;
`,
  },
  {
    // The mode d'expédition belongs to the ORDER (Vincent 2026-10-28, doctrine des délais §5 bis): one
    // choice in the Info tab — 0 dès que prête, 1 date convenue, 2 sur appel, 3 en une fois (same codes
    // as the line modes), 4 par ligne (only then each line's mode_livraison counts). Replaces the
    // expedition_complete flag of 0042. Existing orders: en une fois when flagged; else the mode all
    // their lines share, « par ligne » when they differ; dès que prête without lines.
    name: '0043_commande_client_mode_expedition',
    sql: `
ALTER TABLE commande_client ADD COLUMN mode_expedition smallint NOT NULL DEFAULT 0
  CHECK (mode_expedition BETWEEN 0 AND 4);
UPDATE commande_client c SET mode_expedition = CASE
    WHEN c.expedition_complete THEN 3
    WHEN m.n = 1 THEN m.mode
    ELSE 4 END
  FROM (SELECT idcommande_client, count(DISTINCT mode_livraison) AS n, min(mode_livraison) AS mode
          FROM ligne_commande_client GROUP BY idcommande_client) m
 WHERE m.idcommande_client = c.idcommande_client;
UPDATE commande_client SET mode_expedition = 3 WHERE expedition_complete;
ALTER TABLE commande_client DROP COLUMN expedition_complete;
`,
  },
  {
    // Two simple questions instead of one list mixing three (Vincent 2026-10-28, doctrine des délais §5 bis):
    // « Départ » = who triggers the shipment — 0 dès que prête (us), 1 date demandée par le client
    // (date_expedition_client), 2 sur appel du client — and « expédier toutes les lignes ensemble »
    // (expedition_groupee), which combines with any of them. « Par ligne » is gone: every line has ONE date,
    // « Prête le » (date_livraison), and follows its order. En une fois (3) → dès que prête + ensemble;
    // par ligne (4) → sur appel if a line was, else date convenue if a line was, else dès que prête;
    // a date convenue order takes the latest date of its lines.
    name: '0044_commande_client_depart_groupee',
    sql: `
ALTER TABLE commande_client
  ADD COLUMN expedition_groupee boolean NOT NULL DEFAULT false,
  ADD COLUMN date_expedition_client date;
UPDATE commande_client SET expedition_groupee = true WHERE mode_expedition = 3;
UPDATE commande_client c SET date_expedition_client = m.d
  FROM (SELECT idcommande_client, max(date_livraison) AS d FROM ligne_commande_client GROUP BY idcommande_client) m
 WHERE m.idcommande_client = c.idcommande_client AND c.mode_expedition = 1;
-- « par ligne »: the client decides if any line waited for him (sur appel, else a date convenue).
UPDATE commande_client c SET mode_expedition = CASE WHEN m.appel THEN 2 WHEN m.convenue THEN 1 ELSE 0 END,
       date_expedition_client = CASE WHEN NOT m.appel AND m.convenue THEN m.d END
  FROM (SELECT idcommande_client, bool_or(mode_livraison = 2) AS appel, bool_or(mode_livraison = 1) AS convenue,
               max(date_livraison) FILTER (WHERE mode_livraison = 1) AS d
          FROM ligne_commande_client GROUP BY idcommande_client) m
 WHERE m.idcommande_client = c.idcommande_client AND c.mode_expedition = 4;
UPDATE commande_client SET mode_expedition = 0 WHERE mode_expedition IN (3, 4);
ALTER TABLE commande_client DROP CONSTRAINT IF EXISTS commande_client_mode_expedition_check;
ALTER TABLE commande_client ADD CONSTRAINT commande_client_mode_expedition_check CHECK (mode_expedition BETWEEN 0 AND 2);
`,
  },
  {
    // « En préparation » → « Valider la commande » (Vincent 2026-10-28, doctrine des délais §5 ter):
    // validee_le NULL = an ETM order still being prepared (lines, matter, dates, freely); the ETM create
    // routes write NULL, every other writer (TRM, the sst mirror, legacy) gets the DEFAULT now(), and
    // every existing order is validated by this ALTER. Validation freezes the engagements (delai_annonce).
    name: '0045_commande_client_validation',
    sql: `
ALTER TABLE commande_client
  ADD COLUMN validee_le timestamptz DEFAULT now(),
  ADD COLUMN validee_par_id bigint NOT NULL DEFAULT 0,
  ADD COLUMN validee_par text;
-- An order from before the validation existed counts as validated on its own order date, never « today ».
UPDATE commande_client SET validee_le = date_commande::timestamptz WHERE date_commande IS NOT NULL;
`,
  },
  {
    // Partner délai standards and closures (doctrine des délais §1-§2, Vincent 2026-10-29), set per
    // sous-traitant in Sous-traitants › Gestion; they feed the earliest date of a client line (§5 ter).
    // A NULL column = the doctrine's default (lib/delais-standards.ts), so a partner never set reads the
    // doctrine. Closures: one or two periods a year, counted out of its working days.
    name: '0046_delais_standards_sst',
    sql: `
CREATE TABLE delai_standard_sst (
  idsous_traitant bigint PRIMARY KEY,
  ennoblissement_sem numeric(4,1),
  tricot_seuil1_kg integer,
  tricot_seuil2_kg integer,
  tricot_sem1 numeric(4,1),
  tricot_sem2 numeric(4,1),
  tricot_sem3 numeric(4,1),
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par text
);
CREATE TABLE fermeture_sst (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idsous_traitant bigint NOT NULL,
  du date NOT NULL,
  au date NOT NULL CHECK (au >= du),
  motif text,
  saisi_le timestamptz NOT NULL DEFAULT now(),
  saisi_par text
);
CREATE INDEX fermeture_sst_sst ON fermeture_sst (idsous_traitant, au);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'delai_standard_sst, fermeture_sst')}
${grantApi('USAGE, SELECT', 'SEQUENCE fermeture_sst_id_seq')}
`,
  },
  {
    // Délai standards in WORKING DAYS, not weeks (Vincent 2026-10-29): the unit of the doctrine (§1), and
    // what a partner's closures are counted against. Weeks × 5.
    name: '0047_delais_standards_jours',
    sql: `
ALTER TABLE delai_standard_sst RENAME COLUMN ennoblissement_sem TO ennoblissement_jours;
ALTER TABLE delai_standard_sst RENAME COLUMN tricot_sem1 TO tricot_jours1;
ALTER TABLE delai_standard_sst RENAME COLUMN tricot_sem2 TO tricot_jours2;
ALTER TABLE delai_standard_sst RENAME COLUMN tricot_sem3 TO tricot_jours3;
ALTER TABLE delai_standard_sst
  ALTER COLUMN ennoblissement_jours TYPE integer USING round(ennoblissement_jours * 5),
  ALTER COLUMN tricot_jours1 TYPE integer USING round(tricot_jours1 * 5),
  ALTER COLUMN tricot_jours2 TYPE integer USING round(tricot_jours2 * 5),
  ALTER COLUMN tricot_jours3 TYPE integer USING round(tricot_jours3 * 5);
`,
  },
  {
    // The date WE ask a partner for on an order line (doctrine des délais §4, Vincent 2026-10-29): the
    // knitter's standard + its share of the line's margin, proposed at the launch. Never the partner's
    // answer: date_livraison stays its délai (writing it flips Attente_Delai → En_Cours, sstDelaiSets),
    // so the confirmation circuit (relances, qualité de service) is unchanged.
    name: '0048_ligne_sst_date_demandee',
    sql: `
ALTER TABLE ligne_commande_sous_traitant ADD COLUMN IF NOT EXISTS date_demandee date;
`,
  },
  {
    // A yarn order line received short of what client lines reserved on it needs a person's say
    // (Vincent 2026-10-30): the reception splits the yarn by client délai, someone at Malterre checks
    // it or changes it before the order ends (lib/arbitrage-fil.ts). One row per check, append-only:
    // valid while the line's received kg (recu_kg) is unchanged — a new lot asks again.
    name: '0049_arbitrage_fil',
    sql: `
CREATE TABLE arbitrage_fil (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idref_fil_commande bigint NOT NULL,
  recu_kg numeric(12, 2) NOT NULL,
  modifie boolean NOT NULL DEFAULT false,
  le timestamptz NOT NULL DEFAULT now(),
  par_id bigint NOT NULL DEFAULT 0,
  par text
);
CREATE INDEX arbitrage_fil_ligne ON arbitrage_fil (idref_fil_commande);
${grantApi('SELECT, INSERT', 'arbitrage_fil')}
${grantApi('USAGE, SELECT', 'SEQUENCE arbitrage_fil_id_seq')}
`,
  },
  {
    // The départ goes back to each LINE (Vincent 2026-10-30): dès que prête (0) or sur appel (2). The order
    // keeps only « expédier toutes les lignes ensemble » + one date written on its lines; « date demandée
    // par le client » is that date. A line's legacy « date convenue » (1) and « commande complète » (3) leave
    // as soon as ready; the order's own départ (mode_expedition, 0043/0044) is no longer read.
    name: '0050_depart_par_ligne',
    sql: `
UPDATE ligne_commande_client SET mode_livraison = 0 WHERE mode_livraison IN (1, 3);
ALTER TABLE commande_client DROP COLUMN date_expedition_client;
`,
  },
  {
    // Vrillage of a lot (LIVA #1332, lib/vrillage.ts): columns and rows, the dyer's and our tirelle's.
    // NULL = not measured — deliberately no DEFAULT 0: 0 % is a real measure, and only the new code
    // reads these columns. An action qualité can be followed by the vrillage (controle = 'vrillage'):
    // its conformité per sst line is then computed from the lots, never typed.
    name: '0051_vrillage_lot',
    sql: `
ALTER TABLE suivilot
  ADD COLUMN vrillage_colonnes_sst double precision CHECK (vrillage_colonnes_sst >= 0),
  ADD COLUMN vrillage_rangs_sst double precision CHECK (vrillage_rangs_sst >= 0),
  ADD COLUMN vrillage_colonnes_tirelle double precision CHECK (vrillage_colonnes_tirelle >= 0),
  ADD COLUMN vrillage_rangs_tirelle double precision CHECK (vrillage_rangs_tirelle >= 0);
ALTER TABLE action_qualite ADD COLUMN controle text CHECK (controle IN ('vrillage'));
`,
  },
  {
    // Malterre's coloris control of a dyed lot (LIVA #1332, lib/coloris-lot.ts): the tirelle's round
    // against the « rond 0 » of the ref + coloris. NULL = not done yet.
    name: '0052_coloris_tirelle',
    sql: `
ALTER TABLE suivilot ADD COLUMN coloris_tirelle text CHECK (coloris_tirelle IN ('conforme', 'ecart'));
`,
  },
  {
    // ONE vrillage per side (Vincent 2026-11-02, the day after 0051): the « rangs » measure is dropped,
    // the columns' becomes « vrillage ». A rangs value typed meanwhile is kept as the worst of the two.
    name: '0053_vrillage_une_mesure',
    sql: `
UPDATE suivilot SET
  vrillage_colonnes_sst = GREATEST(vrillage_colonnes_sst, vrillage_rangs_sst),
  vrillage_colonnes_tirelle = GREATEST(vrillage_colonnes_tirelle, vrillage_rangs_tirelle)
WHERE vrillage_rangs_sst IS NOT NULL OR vrillage_rangs_tirelle IS NOT NULL;
ALTER TABLE suivilot DROP COLUMN vrillage_rangs_sst, DROP COLUMN vrillage_rangs_tirelle;
ALTER TABLE suivilot RENAME COLUMN vrillage_colonnes_sst TO vrillage_sst;
ALTER TABLE suivilot RENAME COLUMN vrillage_colonnes_tirelle TO vrillage_tirelle;
`,
  },  {
    // Contrôles des lots per MEASURE (#1345, 2026-11-02, lib/controles-lot.ts): the
    // reference says which of laize / poids / stabilités / vrillage each side owes
    // (Pierrot: Malterre never measured the stabs of the bords côtes). DEFAULT 1,
    // not the usual 0: on is the rule, off the exception. Each starts from its
    // side's switch. The vrillage is NEW as a requirement (Vincent: asked everywhere
    // by default), so lots without one now wait for it.
    name: '0054_ref_fini_controles_mesures',
    sql: `
ALTER TABLE ref_fini
  ADD COLUMN controle_ennoblisseur_laize smallint NOT NULL DEFAULT 1 CHECK (controle_ennoblisseur_laize IN (0, 1)),
  ADD COLUMN controle_ennoblisseur_poids smallint NOT NULL DEFAULT 1 CHECK (controle_ennoblisseur_poids IN (0, 1)),
  ADD COLUMN controle_ennoblisseur_stab smallint NOT NULL DEFAULT 1 CHECK (controle_ennoblisseur_stab IN (0, 1)),
  ADD COLUMN controle_malterre_laize smallint NOT NULL DEFAULT 1 CHECK (controle_malterre_laize IN (0, 1)),
  ADD COLUMN controle_malterre_poids smallint NOT NULL DEFAULT 1 CHECK (controle_malterre_poids IN (0, 1)),
  ADD COLUMN controle_malterre_stab smallint NOT NULL DEFAULT 1 CHECK (controle_malterre_stab IN (0, 1)),
  ADD COLUMN controle_ennoblisseur_vrillage smallint NOT NULL DEFAULT 1 CHECK (controle_ennoblisseur_vrillage IN (0, 1)),
  ADD COLUMN controle_malterre_vrillage smallint NOT NULL DEFAULT 1 CHECK (controle_malterre_vrillage IN (0, 1));
UPDATE ref_fini SET
  controle_ennoblisseur_laize = controle_ennoblisseur, controle_ennoblisseur_poids = controle_ennoblisseur,
  controle_ennoblisseur_stab = controle_ennoblisseur, controle_ennoblisseur_vrillage = controle_ennoblisseur,
  controle_malterre_laize = controle_malterre, controle_malterre_poids = controle_malterre,
  controle_malterre_stab = controle_malterre, controle_malterre_vrillage = controle_malterre
WHERE controle_ennoblisseur = 0 OR controle_malterre = 0;
`,
  },
  {
    // Qualité › Actions: the « vérifiée par le vrillage » option (0051, #1332) is
    // removed (Vincent 2026-11-03: never intended). An action is always judged by
    // a person, Conforme / Non conforme, before « Valider le lot » (lib/actions-lot.ts).
    // Nothing was stored from it: its verdicts were computed at read time.
    name: '0055_action_qualite_sans_controle',
    sql: `
ALTER TABLE action_qualite DROP COLUMN controle;
`,
  },
  {
    // Qualité › Actions judged PER LOT (Vincent 2026-11-03, lib/conformite-lot.ts):
    // the legacy conformite_action holds one verdict per sst line, so the 2nd..5th
    // lot of a dye line (21 % of 2026 lines) passed on the 1st one's verdict. Two
    // answers only, a person's: no row = « à juger ». The legacy Conforme /
    // Non conforme verdicts of dye lines are copied onto every lot of their line;
    // « Aucun » and « Non contrôlé » are not answers and are not copied.
    // conformite_action stays for the knitting lines (no lot yet, decision pending).
    name: '0056_conformite_lot',
    sql: `
CREATE TABLE conformite_lot (
  idsuivilot bigint NOT NULL,
  idmention_qualite bigint NOT NULL,
  conformite text NOT NULL CHECK (conformite IN ('conforme', 'non_conforme')),
  par_id bigint NOT NULL DEFAULT 0,
  par text NOT NULL DEFAULT '',
  le timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (idsuivilot, idmention_qualite)
);
INSERT INTO conformite_lot (idsuivilot, idmention_qualite, conformite, par)
SELECT s.idsuivilot, c.idmention_qualite,
       CASE WHEN c.sconformite::text ILIKE 'conforme' THEN 'conforme' ELSE 'non_conforme' END,
       'reprise WinDev'
FROM conformite_action c
JOIN suivilot s ON s.idligne_commande_sous_traitant = c.idligne_commande_sous_traitant
WHERE c.idligne_commande_sous_traitant > 0
  AND (c.sconformite::text ILIKE 'conforme' OR c.sconformite::text ILIKE 'non_conf%')
ON CONFLICT DO NOTHING;
`,
  },
  {
    // The lab tablet « Tirelle » (apps/tirelle, lib/tirelle-labo.ts, 2026-11-03):
    // the MEASURES stay on suivilot (*_tirelle, coloris_tirelle,
    // emplacement_tirelle); this row only says the lab is done with the lot
    // (`termine_le`) and, after a reprise (lib/reprises.ts), that its round,
    // square and tirelle must be thrown away (`a_jeter_*`, cleared by « Jetés »).
    name: '0057_tirelle_labo',
    sql: `
CREATE TABLE tirelle_labo (
  idsuivilot bigint PRIMARY KEY,
  termine_le timestamptz,
  a_jeter_depuis timestamptz,
  a_jeter_motif text,
  a_jeter_casier text,
  jete_le timestamptz,
  maj_le timestamptz NOT NULL DEFAULT now()
);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'tirelle_labo')}
`,
  },
  {
    // How a client line's reservation on a knitting order is meant (LIVA #1350,
    // lib/repartition-tricotage.ts, decision Vincent 2026-11-05): 0 = « Quantité
    // exacte » (the line takes its kg, what is knitted beyond goes to stock),
    // 1 = « Toute la commande » (every knitted piece goes to the line; only when
    // no other client line reserved on the same knitting line). Existing rows
    // stay exact.
    name: '0058_affectation_tricotage_toute_commande',
    sql: `
ALTER TABLE affectation_cmd_tricotage ADD COLUMN toute_commande smallint NOT NULL DEFAULT 0;
`,
  },
  {
    // « Expédier dès la réception » (#1351, decision Vincent 2026-11-05,
    // lib/fini-expediable.ts): a reference Malterre masters (228/122) ships its
    // rolls « En Contrôle » without waiting for « Valider le lot »; the lot keeps
    // its control cycle afterwards. Off by default: the controls come first.
    name: '0059_ref_fini_expedier_des_reception',
    sql: `
ALTER TABLE ref_fini
  ADD COLUMN expedier_des_reception smallint NOT NULL DEFAULT 0 CHECK (expedier_des_reception IN (0, 1));
`,
  },
  {
    // Tâches d'atelier (decision Vincent 2026-11-05, lib/taches-atelier.ts): the
    // general jobs of the factory (cobwebs in the stock, the workshop floors…)
    // the bonnetiers do when few métiers run. A task is a STANDING item: « Fait »
    // adds a dated réalisation with its team, the task stays on the list.
    // Régleurs create / edit / archive from the atelier phone; « Supprimer »
    // archives, so the history of who did what is kept. Hour only, no duration,
    // no frequency (2026-11-05).
    name: '0061_taches_atelier',
    sql: `
CREATE TABLE tache_atelier (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  libelle text NOT NULL,
  description text NOT NULL DEFAULT '',
  cree_par bigint NOT NULL,
  cree_le timestamptz NOT NULL DEFAULT now(),
  modifie_le timestamptz,
  archivee_le timestamptz,
  archivee_par bigint
);
CREATE TABLE tache_atelier_realisation (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idtache bigint NOT NULL REFERENCES tache_atelier(id),
  fait_le timestamptz NOT NULL DEFAULT now(),
  declare_par bigint NOT NULL
);
CREATE INDEX tache_atelier_realisation_tache ON tache_atelier_realisation (idtache, fait_le DESC);
CREATE TABLE tache_atelier_participant (
  idrealisation bigint NOT NULL REFERENCES tache_atelier_realisation(id) ON DELETE CASCADE,
  idbonnetier bigint NOT NULL,
  PRIMARY KEY (idrealisation, idbonnetier)
);
${grantApi('SELECT, INSERT, UPDATE', 'tache_atelier')}
${grantApi('SELECT, INSERT, DELETE', 'tache_atelier_realisation, tache_atelier_participant')}
${grantApi('USAGE, SELECT', 'SEQUENCE tache_atelier_id_seq, tache_atelier_realisation_id_seq')}
`,
  },
  {
    // A task's frequency in days, set by the régleur (decision Vincent
    // 2026-11-05, lib/taches-atelier.ts `niveauTache`): red from F days since
    // the last réalisation, amber from F minus 10 %, green below. NULL = no
    // frequency, the « il y a N j » tag stays grey.
    name: '0062_tache_atelier_frequence',
    sql: `
ALTER TABLE tache_atelier
  ADD COLUMN frequence_jours integer CHECK (frequence_jours IS NULL OR frequence_jours BETWEEN 1 AND 365);
`,
  },
  {
    // What an AI agent wrote or decided, point by point, and what a person said
    // of it (claude_doc/agents_autonomie.md, decision Vincent 2026-11-05). First
    // writer: Flux Ennoblisseur › Délais (a dyer's délai on a sst line). One row
    // = one point: a « saisie » (the agent wrote a value), a « rien » (it read the
    // mail and found nothing to write — judged too, an omission is its échec) or
    // an « aide » (it asked a person, with the value it would have written).
    // The three measures (fiabilité, autonomie, discernement) are read from here.
    // UPDATE only moves statut / valeur_finale / commentaire / revu_* — never
    // what the agent decided.
    name: '0063_saisie_agent',
    sql: `
CREATE TABLE saisie_agent (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  agent text NOT NULL,
  competence text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  run_id text NOT NULL,
  message_id text,
  thread_id text,
  cree_le timestamptz NOT NULL DEFAULT now(),
  mode text NOT NULL CHECK (mode IN ('supervise', 'autonome')),
  decision text NOT NULL CHECK (decision IN ('saisie', 'rien', 'aide')),
  idsous_traitant bigint NOT NULL DEFAULT 0,
  idcommande_sous_traitant bigint NOT NULL DEFAULT 0,
  idligne_commande_sous_traitant bigint NOT NULL DEFAULT 0,
  -- Contrôles: the lot whose dyer measures were written (suivilot).
  idsuivilot bigint NOT NULL DEFAULT 0,
  champ text,
  valeur_avant text,
  -- The row's fields before the agent wrote (to undo a « Supprimer »): for a
  -- délai, { date_livraison, date_delai, sstatut } of the line.
  etat_avant jsonb,
  proposition text,
  ecrit boolean NOT NULL DEFAULT false,
  explication text NOT NULL DEFAULT '',
  citation text NOT NULL DEFAULT '',
  statut text NOT NULL CHECK (statut IN ('a_revoir', 'autonome', 'validee', 'corrigee', 'supprimee', 'omission', 'resolue')),
  valeur_finale text,
  commentaire text,
  -- An aide settled: did the person think asking was right? (the Discernement
  -- measure — never inferred from the value kept, Vincent 2026-11-05)
  doute_justifie boolean,
  doute_commentaire text,
  revu_par_id bigint,
  revu_par text,
  revu_le timestamptz,
  CHECK (decision <> 'saisie' OR (champ IS NOT NULL AND proposition IS NOT NULL))
);
CREATE INDEX saisie_agent_commande ON saisie_agent (idcommande_sous_traitant) WHERE statut IN ('a_revoir', 'autonome');
CREATE INDEX saisie_agent_ligne ON saisie_agent (idligne_commande_sous_traitant, cree_le);
CREATE INDEX saisie_agent_lot ON saisie_agent (idsuivilot) WHERE statut IN ('a_revoir', 'autonome');
CREATE INDEX saisie_agent_competence ON saisie_agent (agent, competence, version, cree_le);
${grantApi('SELECT, INSERT, UPDATE', 'saisie_agent')}
${grantApi('USAGE, SELECT', 'SEQUENCE saisie_agent_id_seq')}
`,
  },
  {
    // A skill in « observation » (ex-essai, Vincent 2026-11-05): Tricobot records
    // what he would have done, invisible to everyone (mode and statut
    // 'observation'), and the value a person types afterwards on the line or
    // the lot judges it. ETM's screens read 'a_revoir' / 'autonome' only.
    name: '0064_saisie_agent_observation',
    sql: `
ALTER TABLE saisie_agent DROP CONSTRAINT saisie_agent_mode_check;
ALTER TABLE saisie_agent ADD CONSTRAINT saisie_agent_mode_check CHECK (mode IN ('supervise', 'autonome', 'observation'));
ALTER TABLE saisie_agent DROP CONSTRAINT saisie_agent_statut_check;
ALTER TABLE saisie_agent ADD CONSTRAINT saisie_agent_statut_check
  CHECK (statut IN ('a_revoir', 'autonome', 'validee', 'corrigee', 'supprimee', 'omission', 'resolue', 'observation'));
CREATE INDEX saisie_agent_observation ON saisie_agent (idligne_commande_sous_traitant, idsuivilot) WHERE statut = 'observation';
`,
  },
  {
    // Stabilités: NULL = not measured, 0 is a real measure — an ultra-stable matter
    // (LIVA #1358, Laetitia, decision Vincent 2026-11-09; lib/stabilites.ts). A
    // stored 0 / 0 pair was what ETM read as « non mesuré »: it becomes NULL / NULL,
    // so nothing read today changes. A single 0 beside a non-zero side stays a 0.
    // The *_demandee columns (what the client asks) keep 0 = nothing asked.
    name: '0065_stabilites_null_non_mesure',
    sql: `
ALTER TABLE suivilot
  ALTER COLUMN stabh_sst DROP DEFAULT, ALTER COLUMN stabl_sst DROP DEFAULT,
  ALTER COLUMN stabh_tirelle DROP DEFAULT, ALTER COLUMN stabl_tirelle DROP DEFAULT;
UPDATE suivilot SET stabh_sst = NULL, stabl_sst = NULL
WHERE COALESCE(stabh_sst, 0) = 0 AND COALESCE(stabl_sst, 0) = 0 AND (stabh_sst IS NOT NULL OR stabl_sst IS NOT NULL);
UPDATE suivilot SET stabh_tirelle = NULL, stabl_tirelle = NULL
WHERE COALESCE(stabh_tirelle, 0) = 0 AND COALESCE(stabl_tirelle, 0) = 0 AND (stabh_tirelle IS NOT NULL OR stabl_tirelle IS NOT NULL);
`,
  },
  {
    // Observation driven by people (Vincent 2026-11-09): a skill in observation
    // no longer reads a mail when it arrives. The mail waits (observation_mail);
    // what a person types on a line or a lot of that dyer is kept
    // (observation_saisie); once an hour, every waiting mail a person reacted
    // to is read as it was on arrival and compared with what was typed. A
    // saisie no mail explains is « hors de portée » (phone, another mailbox).
    name: '0066_observation_flux',
    sql: `
CREATE TABLE observation_mail (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  agent text NOT NULL,
  competence text NOT NULL,
  message_id text NOT NULL,
  thread_id text,
  idsous_traitant bigint NOT NULL DEFAULT 0,
  idpoint_sst bigint NOT NULL DEFAULT 0,
  jour_point date,
  date_mail timestamptz NOT NULL,
  recu_le timestamptz NOT NULL DEFAULT now(),
  statut text NOT NULL DEFAULT 'attente' CHECK (statut IN ('attente', 'lu', 'expire')),
  lu_le timestamptz,
  run_id text,
  -- Once read: the lines (délais) or lots (contrôles) the mail was about. A
  -- value typed on one later, that the reading missed, is an omission.
  cibles bigint[] NOT NULL DEFAULT '{}',
  essais integer NOT NULL DEFAULT 0,
  erreur text,
  UNIQUE (agent, competence, message_id)
);
CREATE INDEX observation_mail_attente ON observation_mail (agent, competence, idsous_traitant) WHERE statut = 'attente';
${grantApi('SELECT, INSERT, UPDATE', 'observation_mail')}
${grantApi('USAGE, SELECT', 'SEQUENCE observation_mail_id_seq')}

CREATE TABLE observation_saisie (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  agent text NOT NULL,
  competence text NOT NULL,
  idsous_traitant bigint NOT NULL DEFAULT 0,
  idcommande_sous_traitant bigint NOT NULL DEFAULT 0,
  idligne_commande_sous_traitant bigint NOT NULL DEFAULT 0,
  idsuivilot bigint NOT NULL DEFAULT 0,
  -- 'YYYY-MM-DD' (délai) or texteMesures() (contrôles): what saisie_agent compares.
  valeur text NOT NULL,
  -- The line or the lot before the person typed: the mail is read against it.
  avant jsonb,
  le timestamptz NOT NULL DEFAULT now(),
  par_id bigint NOT NULL DEFAULT 0,
  par text,
  statut text NOT NULL DEFAULT 'libre' CHECK (statut IN ('libre', 'rattachee', 'hors_portee')),
  idobservation_mail bigint
);
CREATE INDEX observation_saisie_libre ON observation_saisie (agent, competence, idsous_traitant) WHERE statut = 'libre';
CREATE INDEX observation_saisie_competence ON observation_saisie (agent, competence, le);
${grantApi('SELECT, INSERT, UPDATE', 'observation_saisie')}
${grantApi('USAGE, SELECT', 'SEQUENCE observation_saisie_id_seq')}
`,
  },
  {
    // Écru sold by the metre (LIVA #1355, Vincent 2026-11-09): a few historical
    // clients still buy some tombé de métier in Ml. The fiche opens it with
    // « Vente au mètre » and its own Ml-per-kg conversion — never the retired
    // ref_ecru.rendement, which still holds stale values (lib/unite-ecru.ts).
    // 0066 is taken by feat/flux-ennoblisseur (0066_observation_flux).
    name: '0067_ref_ecru_vente_au_metre',
    sql: `
ALTER TABLE ref_ecru ADD COLUMN vente_au_metre smallint NOT NULL DEFAULT 0;
ALTER TABLE ref_ecru ADD COLUMN rendement_metre double precision NOT NULL DEFAULT 0;
`,
  },
  {
    // Qualité › Suivi lots « Journal » tab (Vincent 2026-11-10): who did what on
    // a lot and when. Only the gestures with no trace of their own land here
    // (reception, dyer / Malterre measures, the lab tablet, état changes); the
    // soumissions, answers, RC, reprises… are read from their own tables
    // (lib/journal-lot.ts). Append-only: never an UPDATE nor a DELETE.
    name: '0068_journal_lot',
    sql: `
CREATE TABLE journal_lot (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idsuivilot bigint NOT NULL,
  evenement text NOT NULL,
  detail text,
  par_id bigint NOT NULL DEFAULT 0,
  par text,
  le timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'geste' CHECK (source IN ('geste', 'historique'))
);
CREATE INDEX journal_lot_suivilot ON journal_lot (idsuivilot, le);
${grantApi('SELECT, INSERT', 'journal_lot')}
${grantApi('USAGE, SELECT', 'SEQUENCE journal_lot_id_seq')}
`,
  },
  {
    // Sous-traitants › Ennoblissement « Journal » tab (Vincent 2026-11-10,
    // lib/journal-commande-sst.ts): who created the order, sent the bon de
    // commande, closed or reopened it — the order's gestures that had no author
    // anywhere (envoi_email has none). Append-only, like journal_lot.
    name: '0069_journal_commande_sst',
    sql: `
CREATE TABLE journal_commande_sst (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idcommande_sous_traitant bigint NOT NULL,
  evenement text NOT NULL,
  detail text,
  par_id bigint NOT NULL DEFAULT 0,
  par text,
  le timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'geste' CHECK (source IN ('geste', 'historique'))
);
CREATE INDEX journal_commande_sst_commande ON journal_commande_sst (idcommande_sous_traitant, le);
${grantApi('SELECT, INSERT', 'journal_commande_sst')}
${grantApi('USAGE, SELECT', 'SEQUENCE journal_commande_sst_id_seq')}
`,
  },
  {
    // Allongement H / L on the tirelle (Vincent 2026-11-10, lib/allongement.ts):
    // Laetitia stretches a 10 cm strip beside a ruler, both ways, and notes the %
    // (19 cm = 90 %). Malterre side only, measured before the wash. OFF by default,
    // unlike the other measures (0054): only a few references ask it (1731, 1732,
    // EDF85/55). NULL = not measured, 0 is a measure, like the stabilités (0065).
    name: '0070_allongement_tirelle',
    sql: `
ALTER TABLE ref_fini
  ADD COLUMN controle_malterre_allongement smallint NOT NULL DEFAULT 0 CHECK (controle_malterre_allongement IN (0, 1));
ALTER TABLE suivilot
  ADD COLUMN allongementh_tirelle double precision,
  ADD COLUMN allongementl_tirelle double precision;
`,
  },
  {
    // Reprendre un coloris (LIVA #1359, Vincent + Isabelle 2026-11-10,
    // lib/familles-fibres.ts): a dyer's recipe holds on another finished
    // reference whose fibres are of the same FAMILIES (végétales, artificielles,
    // polyester…). The family belongs to the matière (one per row, NULL = not
    // classified yet), never to a yarn: a yarn's family follows from its
    // matières. Seeded from the decision of the day, by label.
    // coloris_fini_reprise keeps where a copied coloris came from — append-only.
    name: '0071_familles_fibres_coloris_repris',
    sql: `
ALTER TABLE matiere_premiere
  ADD COLUMN famille text CHECK (famille IN ('vegetale', 'artificielle', 'animale', 'polyester', 'polyamide', 'elasthanne', 'metallique', 'autre'));
UPDATE matiere_premiere SET famille = CASE
  WHEN lower(libelle) IN ('coton', 'coton bio', 'coton recyclé', 'lin', 'chanvre') THEN 'vegetale'
  WHEN lower(libelle) IN ('viscose', 'tencel', 'lyocell', 'modal', 'bambou') THEN 'artificielle'
  WHEN lower(libelle) IN ('laine', 'merinos', 'mérinos', 'soie') THEN 'animale'
  WHEN lower(libelle) IN ('polyester', 'polyester recyclé') THEN 'polyester'
  WHEN lower(libelle) IN ('polyamide', 'polyamide recyclé') THEN 'polyamide'
  WHEN lower(libelle) IN ('elasthanne', 'élasthanne', 'elasthanne recyclé', 'élasthanne recyclé') THEN 'elasthanne'
  WHEN lower(libelle) IN ('cuivre', 'inox', 'nickel', 'argent') THEN 'metallique'
  WHEN lower(libelle) IN ('nomex', 'kevlar', 'modacrylique', 'protex', 'acrylique', 'polypropylène', 'maïs') THEN 'autre'
END;
CREATE TABLE coloris_fini_reprise (
  idref_fini_colori bigint PRIMARY KEY,
  idref_fini bigint NOT NULL,
  idref_fini_colori_source bigint NOT NULL,
  idref_fini_source bigint NOT NULL,
  reference_source text NOT NULL,
  par_id bigint NOT NULL DEFAULT 0,
  par text,
  le timestamptz NOT NULL DEFAULT now()
);
${grantApi('SELECT, INSERT', 'coloris_fini_reprise')}
`,
  },
  {
    // A sous-traitant's délai is an engagement (LIVA #1364, Vincent 2026-11-10,
    // lib/report-delai-sst.ts): the first date a line gets is frozen in
    // ligne_commande_sous_traitant.date_delai, and every later date is a
    // « report_delai » event with its motif and who it is due to (old date in
    // ancien_delai, new one in delai_donne). The capture-once rule only froze a
    // date typed at creation, so every line born without one (all 216 dyer
    // lines since June) had no engagement: backfilled from the first délai
    // received (#1314), else the current date (no history before it).
    name: '0073_report_delai_sst',
    sql: `
ALTER TABLE delai_sst_evenement DROP CONSTRAINT delai_sst_evenement_type_check;
ALTER TABLE delai_sst_evenement ADD CONSTRAINT delai_sst_evenement_type_check
  CHECK (type IN ('relance', 'report', 'delai_recu', 'report_delai'));
ALTER TABLE delai_sst_evenement ADD COLUMN ancien_delai date;
ALTER TABLE delai_sst_evenement ADD CONSTRAINT delai_sst_evenement_report_delai_check
  CHECK (type <> 'report_delai' OR (idligne_commande_sous_traitant > 0 AND delai_donne IS NOT NULL
    AND ancien_delai IS NOT NULL AND motif IS NOT NULL AND imputable IS NOT NULL));
CREATE INDEX delai_sst_evenement_ligne ON delai_sst_evenement (idligne_commande_sous_traitant, le)
  WHERE idligne_commande_sous_traitant > 0;
UPDATE ligne_commande_sous_traitant l
   SET date_delai = COALESCE((
         SELECT e.delai_donne FROM delai_sst_evenement e
          WHERE e.idligne_commande_sous_traitant = l.idligne_commande_sous_traitant
            AND e.type = 'delai_recu' AND e.delai_donne IS NOT NULL
          ORDER BY e.le, e.id LIMIT 1), l.date_livraison)
 WHERE l.date_delai IS NULL AND l.date_livraison IS NOT NULL;
`,
  },
  {
    // Tâches ponctuelles (decision Vincent 2026-11-10, lib/taches-atelier.ts):
    // beside the standing tasks, one-off requests addressed to a group
    // (« bonnetiers » or « régleurs »), with a due date (NULL = a bonnetier's
    // request to the régleurs, not dated yet), closed by « Fait » or
    // « Abandonner ». Every dating, postponement and abandonment is an event
    // with its motif, kept to improve the system later.
    name: '0072_taches_ponctuelles',
    sql: `
ALTER TABLE tache_atelier
  ADD COLUMN categorie text NOT NULL DEFAULT 'recurrente' CHECK (categorie IN ('recurrente', 'ponctuelle')),
  ADD COLUMN groupe text CHECK (groupe IN ('bonnetiers', 'regleurs')),
  ADD COLUMN echeance date,
  ADD COLUMN cloture text CHECK (cloture IN ('faite', 'abandonnee')),
  ADD COLUMN cloturee_le timestamptz,
  ADD COLUMN cloturee_par bigint,
  ADD CONSTRAINT tache_atelier_ponctuelle_groupe CHECK ((categorie = 'ponctuelle') = (groupe IS NOT NULL));
CREATE TABLE tache_atelier_evenement (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idtache bigint NOT NULL REFERENCES tache_atelier(id),
  le timestamptz NOT NULL DEFAULT now(),
  par bigint NOT NULL,
  type text NOT NULL CHECK (type IN ('echeance', 'report', 'abandon')),
  echeance_avant date,
  echeance_apres date,
  motif_code text,
  motif text NOT NULL DEFAULT ''
);
CREATE INDEX tache_atelier_evenement_tache ON tache_atelier_evenement (idtache, le);
${grantApi('SELECT, INSERT', 'tache_atelier_evenement')}
${grantApi('USAGE, SELECT', 'SEQUENCE tache_atelier_evenement_id_seq')}
`,
  },
  {
    // « Supprimer ma dernière action » on the atelier poste (Vincent
    // 2026-11-10, lib/annulation-atelier.ts). One row per deletion: who, what,
    // and the highest evenement / defaut ids the piece held at that moment —
    // an action at or under them is never deletable again, which is what stops
    // « the last, then the new last, then… ». Also the trace of who undoes what.
    name: '0073_atelier_annulation',
    sql: `
CREATE TABLE atelier_annulation (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  le timestamptz NOT NULL DEFAULT now(),
  idbonnetier bigint NOT NULL,
  idordre_fabrication bigint NOT NULL,
  idpiece_production bigint NOT NULL,
  source text NOT NULL CHECK (source IN ('evenement', 'defaut')),
  ref_id bigint NOT NULL,
  evenement text NOT NULL,
  detail text NOT NULL DEFAULT '',
  max_evenement bigint NOT NULL,
  max_defaut bigint NOT NULL
);
CREATE INDEX atelier_annulation_piece ON atelier_annulation (idpiece_production, le DESC);
${grantApi('SELECT, INSERT', 'atelier_annulation')}
${grantApi('USAGE, SELECT', 'SEQUENCE atelier_annulation_id_seq')}
`,
  },
  {
    // A sous-traitant line's report may be due to the CLIENT (Vincent
    // 2026-11-11, lib/report-delai-sst.ts): its answer to a coloris soumission
    // took more than its 5 working days while the dyed matter waited at the
    // dyer. Until now such a report had to blame the dyer or Malterre.
    name: '0074_report_delai_client',
    sql: `
ALTER TABLE delai_sst_evenement DROP CONSTRAINT delai_sst_evenement_imputable_check;
ALTER TABLE delai_sst_evenement ADD CONSTRAINT delai_sst_evenement_imputable_check
  CHECK (imputable IN ('sous_traitant', 'malterre', 'client'));
`,
  },
  {
    // A yarn supplier's delivery date is an engagement too (Vincent 2026-11-16,
    // lib/report-delai-fil.ts): the first date a yarn order line gets is frozen
    // in ref_fil_commande.date_delai (delai_donne_le = when, a typo is still
    // corrected the same day), and pushing it later is a report with its motif
    // and who it is due to, append-only. No history before today: every line
    // already dated takes its current date as the engagement.
    name: '0075_report_delai_fil',
    sql: `
ALTER TABLE ref_fil_commande ADD COLUMN date_delai date, ADD COLUMN delai_donne_le timestamptz;
UPDATE ref_fil_commande SET date_delai = date_livraison WHERE date_livraison IS NOT NULL;
CREATE TABLE report_delai_fil (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idref_fil_commande bigint NOT NULL,
  idcommande_fil bigint NOT NULL,
  ancien_delai date NOT NULL,
  nouveau_delai date NOT NULL,
  motif text NOT NULL,
  imputable text NOT NULL CHECK (imputable IN ('fournisseur', 'malterre')),
  par_id bigint NOT NULL DEFAULT 0,
  par text,
  le timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX report_delai_fil_ligne ON report_delai_fil (idref_fil_commande, le);
${grantApi('SELECT, INSERT', 'report_delai_fil')}
${grantApi('USAGE, SELECT', 'SEQUENCE report_delai_fil_id_seq')}
`,
  },
  {
    // An urgency asked of a sous-traitant on one of its order lines (Vincent
    // 2026-11-16, lib/urgence-sst.ts): we asked it to go faster than its
    // standard and wait for its answer until `reponse_attendue`. Facts, append-
    // only: 'demande' opens it, 'relance' asks again (a new date), 'levee' gives
    // it up; the délai the sous-traitant then gives closes it by itself (read on
    // the line, never written here). First used on knitting lines: a client line
    // whose date cannot be held is neutral while the answer is awaited.
    name: '0076_urgence_sst',
    sql: `
CREATE TABLE urgence_sst (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idcommande_sous_traitant bigint NOT NULL,
  idligne_commande_sous_traitant bigint NOT NULL,
  type text NOT NULL CHECK (type IN ('demande', 'relance', 'levee')),
  le timestamptz NOT NULL DEFAULT now(),
  reponse_attendue date,
  date_souhaitee date,
  note text,
  par_id bigint NOT NULL DEFAULT 0,
  par text,
  CHECK (type = 'levee' OR reponse_attendue IS NOT NULL)
);
CREATE INDEX urgence_sst_ligne ON urgence_sst (idligne_commande_sous_traitant, le);
CREATE INDEX urgence_sst_commande ON urgence_sst (idcommande_sous_traitant, le);
${grantApi('SELECT, INSERT', 'urgence_sst')}
${grantApi('USAGE, SELECT', 'SEQUENCE urgence_sst_id_seq')}
`,
  },
  {
    // The urgency reworked the day it was born (Vincent 2026-11-16, lib/urgence-sst.ts):
    // it is asked on a line that already has its délai too, so each fact keeps the
    // délai the line had (`delai_avant`: the urgency awaits while the délai has not
    // moved); two new facts, 'reponse' (the partner moved the délai it had given,
    // `delai_donne`) and 'refus' (it cannot). `reponse_attendue` is no longer typed
    // (the partner's known answer time) and stays required on an ask only.
    name: '0077_urgence_sst_reponse',
    sql: `
ALTER TABLE urgence_sst ADD COLUMN IF NOT EXISTS delai_avant date;
ALTER TABLE urgence_sst ADD COLUMN IF NOT EXISTS delai_donne date;
ALTER TABLE urgence_sst DROP CONSTRAINT IF EXISTS urgence_sst_type_check;
ALTER TABLE urgence_sst ADD CONSTRAINT urgence_sst_type_check CHECK (type IN ('demande', 'relance', 'reponse', 'refus', 'levee'));
ALTER TABLE urgence_sst DROP CONSTRAINT IF EXISTS urgence_sst_check;
ALTER TABLE urgence_sst ADD CONSTRAINT urgence_sst_reponse_check CHECK (type NOT IN ('demande', 'relance') OR reponse_attendue IS NOT NULL);
`,
  },
  {
    // The mail that tells the partner (Vincent 2026-11-16): passing a line « en
    // urgence », chasing it or giving it up opens a pre-filled mail to the contacts
    // who receive the orders. A mail sent is a fact 'mail' — `geste` says which
    // message, `destinataires` to whom — so the Journal tells it. It is NOT an
    // envoi_email row of type 13: that one is the bon de commande, which starts
    // the wait for the délai.
    name: '0078_urgence_sst_mail',
    sql: `
ALTER TABLE urgence_sst ADD COLUMN IF NOT EXISTS geste text;
ALTER TABLE urgence_sst ADD COLUMN IF NOT EXISTS destinataires text;
ALTER TABLE urgence_sst DROP CONSTRAINT IF EXISTS urgence_sst_type_check;
ALTER TABLE urgence_sst ADD CONSTRAINT urgence_sst_type_check CHECK (type IN ('demande', 'relance', 'reponse', 'refus', 'levee', 'mail'));
`,
  },
  {
    // A sample at its industrial trial IS a reference (LIVA #1370, Vincent
    // 2026-11-16): it needs a knitting order, an OF, stock and a dyer order, so
    // people typed twin references « ech 55 » by hand, linked to nothing. The
    // sample now creates its provisional reference itself (named « E055 »,
    // `essai = 1`, `ref_echantillon.idref_ecru` points at it); « Retenu »
    // renames it and clears the flag — pieces, OFs and lots follow. An essai
    // reference (and its finis) is never published on the site.
    name: '0079_ref_ecru_essai',
    sql: `
ALTER TABLE ref_ecru ADD COLUMN essai smallint NOT NULL DEFAULT 0;
`,
  },
  {
    // Since when an item is red (Vincent 2026-11-18, lib/taches/registre.ts).
    // Every red of the lists is computed live from data, so nothing said how
    // long it had been waiting: a task left red more than 2 working days must
    // also reach the person who holds « Tâches en retard ». One row per red item
    // of a family (`source` = the family's key, `cle` = the item's id), written
    // by the periodic relevé: `depuis` is kept while the item stays red, the row
    // is deleted the day it is no longer red. State, not history: mutable.
    name: '0080_tache_rouge',
    sql: `
CREATE TABLE tache_rouge (
  source text NOT NULL,
  cle text NOT NULL,
  titre text NOT NULL DEFAULT '',
  raison text NOT NULL DEFAULT '',
  lien text,
  depuis timestamptz NOT NULL DEFAULT now(),
  vu_le timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, cle)
);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'tache_rouge')}
`,
  },
  {
    // A reminder a person puts on an object (Vincent 2026-11-18, lib/rappels.ts):
    // a date, an observation, and the object it is about (a fini lot, a yarn lot,
    // a piece, an order: lib/rappels-objets.ts). First case: client order 3891,
    // matter kept 6 months for the client, to hand back on 04/05/2027. From its
    // date the reminder is a red task for `pour_id`, until « Fait ». The label of
    // the object is frozen at creation (it must still read once the object is gone).
    name: '0081_rappel',
    sql: `
CREATE TABLE rappel (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  objet_type text NOT NULL CHECK (objet_type IN ('lot_fini', 'lot_fil', 'piece_ecru', 'piece_fini', 'commande_fil', 'commande_client', 'commande_sst')),
  objet_id bigint NOT NULL,
  objet_libelle text NOT NULL DEFAULT '',
  echeance date NOT NULL,
  observation text NOT NULL,
  pour_id bigint NOT NULL DEFAULT 0,
  pour text NOT NULL DEFAULT '',
  cree_le timestamptz NOT NULL DEFAULT now(),
  par_id bigint NOT NULL DEFAULT 0,
  par text NOT NULL DEFAULT '',
  fait_le timestamptz,
  fait_par_id bigint NOT NULL DEFAULT 0,
  fait_par text,
  fait_comment text
);
CREATE INDEX rappel_objet ON rappel (objet_type, objet_id);
CREATE INDEX rappel_ouverts ON rappel (pour_id, echeance) WHERE fait_le IS NULL;
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'rappel')}
${grantApi('USAGE, SELECT', 'SEQUENCE rappel_id_seq')}
`,
  },
  {
    // Cols / bandes delivered by quantity (LIVA #1381, lib/livraison-rectiligne.ts).
    // A shipment line had no quantity of its own: what an avis ships is the sum
    // of the rolls stamped with it. A rectiligne line (ligne_commande_client
    // TYPE 4) has no roll, so the pieces delivered are written here. It stays 0
    // on every roll line, where the rolls remain the only truth.
    name: '0082_ligne_expedition_quantite',
    sql: `ALTER TABLE ligne_expedition ADD COLUMN quantite double precision NOT NULL DEFAULT 0;`,
  },
  {
    // Who, at the client, receives an étude coloris soumission (LIVA #1388,
    // lib/destinataires-etude-coloris.ts). The sheet's « À l'attention de »
    // block printed the client's address and no person: nothing said who the
    // samples are for. A fifth « envoi » tick on the contact, beside
    // `envoi_soumission` — which stays the LOT soumissions' (two different
    // things, and often two different people).
    name: '0083_contact_envoi_etude_coloris',
    sql: `ALTER TABLE contact ADD COLUMN envoi_etude_coloris smallint NOT NULL DEFAULT 0 CHECK (envoi_etude_coloris IN (0, 1));`,
  },
  {
    // Expe (expe.intra.etsmalterre.com, repo expe, 2026-11-23): the shipping
    // and transfer tracking app, a fourth membership (lib/utilisateur-apps.ts).
    // Unlike the console it is an app of its own (decision Vincent 2026-11-23):
    // its members, its Écrans and its Permissions, managed in the Console
    // Administration › Utilisateurs › EXPE, so the `permission` table takes it
    // too (lib/permissions-expe.ts). A session's app stays a company
    // (session_app_check untouched: Expe enrols no poste). The admins and
    // Laetitia, its main user, at first.
    name: '0084_app_expe',
    sql: `
ALTER TABLE utilisateur_app
  DROP CONSTRAINT utilisateur_app_app_check,
  ADD CONSTRAINT utilisateur_app_app_check CHECK (app IN ('etm', 'trm', 'admin', 'expe'));
ALTER TABLE permission
  DROP CONSTRAINT permission_app_check,
  ADD CONSTRAINT permission_app_check CHECK (app IN ('etm', 'trm', 'expe'));

INSERT INTO utilisateur_app (idutilisateur, app)
SELECT idutilisateur, 'expe' FROM utilisateur
WHERE type_compte = 'personne'
  AND (est_admin
   OR translate(lower(trim(coalesce(prenom, '')) || '|' || trim(coalesce(nom, ''))), 'àâäéèêëîïôöùûüç', 'aaaeeeeiioouuuc') IN (
        'laetitia|tellier'))
ON CONFLICT DO NOTHING;
`,
  },
  {
    // « Prévoir une urgence » (Vincent 2026-11-23, lib/lancement-ligne.ts): a
    // launch date planned too late for the client's date was red with three
    // gestures, and the one most used — asking the partner for an urgency —
    // could not be recorded before the partner's order exists. The plan now
    // says it: « Ennoblir le 25/11 en urgence ». A flag beside the launch date
    // (the date wished is computed from the client's date, never stored), and
    // on each journal row.
    name: '0085_ligne_client_urgence_prevue',
    sql: `
ALTER TABLE ligne_commande_client ADD COLUMN urgence_prevue smallint NOT NULL DEFAULT 0 CHECK (urgence_prevue IN (0, 1));
ALTER TABLE lancement_ligne_client ADD COLUMN urgence_prevue smallint NOT NULL DEFAULT 0 CHECK (urgence_prevue IN (0, 1));`,
  },
  {
    // Expe (repo expe, docs/plan.md §5): the physical shipment, which no table
    // knew. `envoi` = one pickup, with what only the shipment carries (its
    // tracking number, for a start: the carrier stays on the avis).
    // `envoi_document` = what it carries, a document leaving in ONE envoi only
    // (hence the primary key). type_doc 'avis' = expedition.idexpedition,
    // 'avis_divers' = expedition_divers.idexpedition_divers; the bons de
    // transfert come with their step. Written by lib/expe-envoi.ts, read by
    // lib/expe-departs.ts: the avis of one envoi are one transport.
    name: '0086_expe_envoi',
    sql: `
CREATE TABLE envoi (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  numero_suivi text NOT NULL DEFAULT '',
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par_id bigint NOT NULL DEFAULT 0,
  modifie_par text
);
CREATE TABLE envoi_document (
  idenvoi bigint NOT NULL REFERENCES envoi (id) ON DELETE CASCADE,
  type_doc text NOT NULL CHECK (type_doc IN ('avis', 'avis_divers')),
  iddocument bigint NOT NULL,
  PRIMARY KEY (type_doc, iddocument)
);
CREATE INDEX envoi_document_envoi ON envoi_document (idenvoi);
${grantApi('SELECT, INSERT, UPDATE', 'envoi')}
${grantApi('USAGE, SELECT', 'SEQUENCE envoi_id_seq')}
${grantApi('SELECT, INSERT', 'envoi_document')}
`,
  },
  {
    // « Relancer le client » on a soumission whose answer is waited (Vincent
    // 2026-11-27, lib/soumission-lot.ts): the client has 5 working days to
    // answer; beyond, the lot was red « relancer le client » and stayed red
    // until the answer, since nothing recorded that we had chased. One row per
    // relance e-mail sent from Qualité › Suivi lots: who, when, to whom. A
    // relance moves only OUR next chase (5 working days after it); the
    // client's own delay still counts from the soumission's send
    // (lib/cycle-ennoblissement.ts). Never an envoi_email row of type 15: that
    // one is a soumission, and the latest of them restarts the client's clock.
    // Append-only: the API role may only SELECT / INSERT.
    name: '0087_relance_soumission',
    sql: `
CREATE TABLE relance_soumission (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nature text NOT NULL CHECK (nature IN ('coloris', 'stabilites')),
  idsuivilot bigint NOT NULL,
  idcommande_sous_traitant bigint NOT NULL,
  lot text NOT NULL,
  relance_le timestamptz NOT NULL DEFAULT now(),
  relance_par_id bigint NOT NULL DEFAULT 0,
  relance_par text,
  destinataires text
);
CREATE INDEX relance_soumission_commande ON relance_soumission (idcommande_sous_traitant);
CREATE INDEX relance_soumission_lot ON relance_soumission (idsuivilot);
${grantApi('SELECT, INSERT', 'relance_soumission')}
${grantApi('USAGE, SELECT', 'SEQUENCE relance_soumission_id_seq')}
`,
  },
  {
    // « Relancer l'ennoblisseur » on a received lot whose dyer's controls are
    // still missing (Vincent 2026-11-27, lib/relance-controle.ts): the twin of
    // 0087 for the dyer. The lot has 5 working days from its reception; beyond,
    // it was red « relancer l'ennoblisseur » and stayed red until the measures
    // came, since nothing recorded that we had chased. One row per relance
    // e-mail sent from Qualité › Suivi lots: who, when, to whom. The lot is then
    // calm for RELANCE_J.relance_controle working days
    // (lib/cycle-ennoblissement.ts `relanceControleDue`). Append-only: the API
    // role may only SELECT / INSERT.
    name: '0088_relance_controle',
    sql: `
CREATE TABLE relance_controle (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idsuivilot bigint NOT NULL,
  idcommande_sous_traitant bigint NOT NULL,
  lot text NOT NULL,
  relance_le timestamptz NOT NULL DEFAULT now(),
  relance_par_id bigint NOT NULL DEFAULT 0,
  relance_par text,
  destinataires text
);
CREATE INDEX relance_controle_commande ON relance_controle (idcommande_sous_traitant);
CREATE INDEX relance_controle_lot ON relance_controle (idsuivilot);
${grantApi('SELECT, INSERT', 'relance_controle')}
${grantApi('USAGE, SELECT', 'SEQUENCE relance_controle_id_seq')}
`,
  },
  {
    // « Relancer le délai dépassé » (Vincent 2026-11-27, lib/relance-retard-sst.ts):
    // a sous-traitant order whose délai has passed is red until a new délai is
    // given; the relance is an e-mail (the order's mail button, or the
    // sous-traitant's grouped relance) and calms the order until the next
    // working day — a passed délai may be chased every day. Append-only: the
    // API role may only SELECT / INSERT.
    name: '0089_relance_retard_sst',
    sql: `
CREATE TABLE relance_retard_sst (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idcommande_sous_traitant bigint NOT NULL,
  relance_le timestamptz NOT NULL DEFAULT now(),
  relance_par_id bigint NOT NULL DEFAULT 0,
  relance_par text,
  destinataires text
);
CREATE INDEX relance_retard_sst_commande ON relance_retard_sst (idcommande_sous_traitant, relance_le);
${grantApi('SELECT, INSERT', 'relance_retard_sst')}
${grantApi('USAGE, SELECT', 'SEQUENCE relance_retard_sst_id_seq')}
`,
  },
  {
    // A sous-traitant's délai brought EARLIER (Vincent 2026-11-27, order 9161,
    // lib/report-delai-sst.ts): accepted when the sous-traitant announces it
    // ahead (the new date is still to come), and a fact of its own for the
    // Journal — old date in ancien_delai, new one in delai_donne, no motif.
    name: '0090_avance_delai_sst',
    sql: `
ALTER TABLE delai_sst_evenement DROP CONSTRAINT delai_sst_evenement_type_check;
ALTER TABLE delai_sst_evenement ADD CONSTRAINT delai_sst_evenement_type_check
  CHECK (type IN ('relance', 'report', 'delai_recu', 'report_delai', 'avance_delai'));
ALTER TABLE delai_sst_evenement ADD CONSTRAINT delai_sst_evenement_avance_delai_check
  CHECK (type <> 'avance_delai' OR (idligne_commande_sous_traitant > 0 AND delai_donne IS NOT NULL
    AND ancien_delai IS NOT NULL AND delai_donne < ancien_delai));
`,
  },
  {
    // An urgency asked of a YARN SUPPLIER on one of its order lines (Vincent
    // 2026-11-30, order 3959 / yarn order 733, lib/urgence-fil.ts): the twin of
    // urgence_sst for ref_fil_commande. Same facts, append-only: 'demande',
    // 'relance', 'reponse' (the supplier moved its delivery date), 'refus',
    // 'levee', 'mail'. The delivery date the supplier then gives closes it.
    name: '0091_urgence_fil',
    sql: `
CREATE TABLE urgence_fil (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idcommande_fil bigint NOT NULL,
  idref_fil_commande bigint NOT NULL,
  type text NOT NULL CHECK (type IN ('demande', 'relance', 'reponse', 'refus', 'levee', 'mail')),
  le timestamptz NOT NULL DEFAULT now(),
  reponse_attendue date,
  date_souhaitee date,
  delai_avant date,
  delai_donne date,
  note text,
  geste text,
  destinataires text,
  par_id bigint NOT NULL DEFAULT 0,
  par text,
  CHECK (type NOT IN ('demande', 'relance') OR reponse_attendue IS NOT NULL)
);
CREATE INDEX urgence_fil_ligne ON urgence_fil (idref_fil_commande, le);
CREATE INDEX urgence_fil_commande ON urgence_fil (idcommande_fil, le);
${grantApi('SELECT, INSERT', 'urgence_fil')}
${grantApi('USAGE, SELECT', 'SEQUENCE urgence_fil_id_seq')}
`,
  },
  {
    // Expe, the transfers (repo expe, docs/plan.md step 2; Vincent 2026-11-30,
    // lib/expe-transport.ts): the bons de transfert leaving the factory enter
    // the register of 0086. Unlike the avis, whose grouping is computed, a
    // transfer transport is MADE by a person: an envoi and its bons
    // (envoi_document type_doc 'bon_transfert' = bon_transfert.idbon_transfert).
    //   - envoi.nb_racks: what the packer counted, the one figure of a pickup
    //     request the ERP did not hold. enlevement_prevu / livraison_prevue:
    //     the day asked for the pickup, then the two dates the carrier
    //     answers.
    //   - envoi_evenement: the dated facts every status is computed from
    //     (never stored). A fact is never deleted: one declared by mistake is
    //     cancelled (annule_le), the row stays. `detail` keeps what a mail
    //     said (recipients, the figures sent).
    // A transport nobody asked a pickup for can be undone (the bons go back
    // to « à organiser »), hence DELETE on envoi and envoi_document.
    name: '0092_expe_transferts',
    sql: `
ALTER TABLE envoi_document DROP CONSTRAINT envoi_document_type_doc_check;
ALTER TABLE envoi_document ADD CONSTRAINT envoi_document_type_doc_check
  CHECK (type_doc IN ('avis', 'avis_divers', 'bon_transfert'));
ALTER TABLE envoi ADD COLUMN nb_racks integer CHECK (nb_racks > 0);
ALTER TABLE envoi ADD COLUMN enlevement_prevu date;
ALTER TABLE envoi ADD COLUMN livraison_prevue date;
CREATE TABLE envoi_evenement (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idenvoi bigint NOT NULL REFERENCES envoi (id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('enlevement_demande', 'destinataire_prevenu', 'parti', 'livre')),
  date_fait date NOT NULL DEFAULT current_date,
  source text NOT NULL DEFAULT 'personne',
  note text,
  detail jsonb,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text,
  annule_le timestamptz,
  annule_par_id bigint,
  annule_par text
);
CREATE INDEX envoi_evenement_envoi ON envoi_evenement (idenvoi, cree_le);
${grantApi('SELECT, INSERT, UPDATE', 'envoi_evenement')}
${grantApi('USAGE, SELECT', 'SEQUENCE envoi_evenement_id_seq')}
${grantApi('DELETE', 'envoi')}
${grantApi('DELETE', 'envoi_document')}
`,
  },
  {
    // An étude coloris waits for the client's TYPE first (Vincent 2026-11-30,
    // order 3944, lib/etude-ligne-client.ts): an étude without
    // date_reception_type and without a soumission is the client's, from the
    // day it was opened. cree_le keeps that day (the legacy had none: an old
    // étude takes its type's reception, all of them have one). A relance of the
    // client for its type is a relance of its own cible.
    name: '0093_etude_attente_type',
    sql: `
ALTER TABLE etude_col ADD COLUMN cree_le date DEFAULT CURRENT_DATE;
UPDATE etude_col SET cree_le = COALESCE(date_reception_type,
  CASE WHEN date_derniere_action::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN date_derniere_action::text::date END);
ALTER TABLE etude_col_relance DROP CONSTRAINT etude_col_relance_cible_check;
ALTER TABLE etude_col_relance ADD CONSTRAINT etude_col_relance_cible_check CHECK (cible IN ('type', 'labo', 'client'));
`,
  },
  {
    // Expe › Transporteurs (Vincent 2026-11-30, lib/expe-transporteurs.ts): the
    // people at a carrier. The legacy `transporteur` row holds one phone, one
    // mail and a comment; ETM's `contact` table has no carrier link. A contact
    // ticked `destinataire_demande` is put in « À » of the pickup request
    // (routes/expe-transport.ts). A contact is archived, never deleted.
    name: '0094_expe_transporteur_contact',
    sql: `
CREATE TABLE transporteur_contact (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idtransporteur bigint NOT NULL,
  prenom text NOT NULL DEFAULT '',
  nom text NOT NULL DEFAULT '',
  fonction text NOT NULL DEFAULT '',
  tel text NOT NULL DEFAULT '',
  mail text NOT NULL DEFAULT '',
  destinataire_demande boolean NOT NULL DEFAULT false,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text,
  archive_le timestamptz
);
CREATE INDEX transporteur_contact_transporteur ON transporteur_contact (idtransporteur) WHERE archive_le IS NULL;
${grantApi('SELECT, INSERT, UPDATE', 'transporteur_contact')}
${grantApi('USAGE, SELECT', 'SEQUENCE transporteur_contact_id_seq')}
${grantApi('INSERT, UPDATE', 'transporteur')}
`,
  },
  {
    // Expe › Transports, the sidebar in tabs Infos / Documents / Journal
    // (Vincent 2026-12-01, lib/expe-transport.ts):
    //   - envoi.poids_pese: the weight typed after the truck load is weighed
    //     (racks included). Laetitia types it from Olivier's weighing; until
    //     then the pickup request reads the estimate (goods + 40 kg a rack).
    //   - envoi_fichier: what is dropped on a transport (signed CMR, delivery
    //     note returned, photo). Removed = supprime_le, the bytes stay.
    //   - envoi_journal: what a person changed (modifie, with the before and
    //     after of each field) and the files added or removed. The facts
    //     (envoi_evenement) and the creation are read from their own rows:
    //     the journal of a transport merges the three.
    name: '0095_expe_envoi_journal_fichiers',
    sql: `
ALTER TABLE envoi ADD COLUMN poids_pese numeric(10, 1) CHECK (poids_pese > 0);
CREATE TABLE envoi_fichier (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idenvoi bigint NOT NULL REFERENCES envoi (id) ON DELETE CASCADE,
  nom text NOT NULL,
  type_mime text NOT NULL DEFAULT 'application/octet-stream',
  taille integer NOT NULL,
  contenu bytea NOT NULL,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text,
  supprime_le timestamptz,
  supprime_par_id bigint,
  supprime_par text
);
CREATE INDEX envoi_fichier_envoi ON envoi_fichier (idenvoi) WHERE supprime_le IS NULL;
CREATE TABLE envoi_journal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idenvoi bigint NOT NULL REFERENCES envoi (id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('modifie', 'fichier_ajoute', 'fichier_supprime')),
  detail jsonb,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text
);
CREATE INDEX envoi_journal_envoi ON envoi_journal (idenvoi, cree_le);
${grantApi('SELECT, INSERT, UPDATE', 'envoi_fichier')}
${grantApi('USAGE, SELECT', 'SEQUENCE envoi_fichier_id_seq')}
${grantApi('SELECT, INSERT', 'envoi_journal')}
${grantApi('USAGE, SELECT', 'SEQUENCE envoi_journal_id_seq')}
`,
  },
  {
    // « Consigne de livraison » (Vincent 2026-12-01): what the carrier must do
    // at a delivery address (appointment to book, reception hours, tail lift,
    // call before). Printed on Expe's pickup request and its mail. Never the
    // `commentaire`, which stays an internal note (it also holds « Adresse
    // pour les soumissions », a forwarder's contacts). No copy of the
    // existing comments: they are moved by hand.
    name: '0096_adresse_consigne_livraison',
    sql: `
ALTER TABLE adresse ADD COLUMN consigne_livraison text NOT NULL DEFAULT '';
`,
  },
  {
    // The mails a yarn order sends its supplier (Vincent 2026-12-01, lib/delai-fil.ts):
    // 'bon' = the bon de commande (the délai is asked from its first send), 'relance_delai'
    // = « Relancer la demande de délai », 'relance_retard' = « Relancer le délai dépassé ».
    // Sending IS the fact; the « Prochaines étapes » card and the list's colour read them.
    // Append-only: the API role may SELECT / INSERT.
    name: '0097_mail_commande_fil',
    sql: `
CREATE TABLE mail_commande_fil (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idcommande_fil bigint NOT NULL,
  type text NOT NULL CHECK (type IN ('bon', 'relance_delai', 'relance_retard')),
  le timestamptz NOT NULL DEFAULT now(),
  destinataires text,
  par_id bigint NOT NULL DEFAULT 0,
  par text
);
CREATE INDEX mail_commande_fil_commande ON mail_commande_fil (idcommande_fil, le);
${grantApi('SELECT, INSERT', 'mail_commande_fil')}
${grantApi('USAGE, SELECT', 'SEQUENCE mail_commande_fil_id_seq')}
`,
  },
  {
    // « Demander les documents » of a yarn order in « Attente doc » (Vincent 2026-12-01, order
    // 728, lib/documents-fil.ts): the GOTS certificates and, from 15 days, the invoice, asked of
    // the supplier in one mail; sending it IS the request, chased every 10 working days.
    name: '0098_mail_commande_fil_documents',
    sql: `
ALTER TABLE mail_commande_fil DROP CONSTRAINT mail_commande_fil_type_check;
ALTER TABLE mail_commande_fil ADD CONSTRAINT mail_commande_fil_type_check
  CHECK (type IN ('bon', 'relance_delai', 'relance_retard', 'demande_docs'));
`,
  },
  {
    // Expe, « Demander des prix » (Vincent 2026-12-01, repo expe docs/plan.md
    // step 3, lib/expe-cotation.ts). Read in Laetitia's mailbox: before a truck
    // she often asks 4 to 9 carriers their price and délai, one mail each, then
    // answers « c'est ok pour moi » in the thread of the one she keeps. Optional:
    // she also names a carrier d'autorité, or asks nothing.
    //   - envoi_cotation: one request mailed to one carrier. message_id is the
    //     RFC Message-ID we stamp on the mail, thread_id Gmail's: the pickup
    //     request and the relances answer in that thread. sans_solution_le: the
    //     carrier said it cannot (cleared by « Annuler », the row stays).
    //   - envoi_offre: what a carrier answered, typed from its mail. Several per
    //     request (« express 90 €, messagerie 31,73 € »). Prices HT, « gasoil
    //     compris » or not, as carriers quote both ways. Removed = supprime_le.
    //   - envoi.idoffre_retenue / prix_convenu: the offer kept and the price
    //     agreed; prix_convenu is typed by hand when a carrier is named d'autorité
    //     with a known tariff.
    //   - envoi_relance: we chased a carrier (a request without answer, a pickup
    //     or a delivery past its day), by mail or by phone. Like ETM's relances of
    //     the sous-traitants: a relance calms the red for a window, then it is ours
    //     again. Append-only.
    //   - transporteur_contact.destinataire_cotation: put in « À » of the price
    //     requests (carriers have their own: cotation@transports-cognard.fr…).
    //   envoi_cotation.idadresse: the delivery address it was for, so the next
    //   request there offers the same carriers.
    name: '0099_expe_cotations_relances',
    sql: `
CREATE TABLE envoi_cotation (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idenvoi bigint NOT NULL REFERENCES envoi (id) ON DELETE CASCADE,
  idtransporteur bigint NOT NULL,
  transporteur text NOT NULL DEFAULT '',
  idadresse bigint NOT NULL DEFAULT 0,
  destinataires jsonb,
  sujet text NOT NULL DEFAULT '',
  message_id text,
  thread_id text,
  sans_solution_le timestamptz,
  sans_solution_par text,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text
);
CREATE INDEX envoi_cotation_envoi ON envoi_cotation (idenvoi);
CREATE TABLE envoi_offre (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idcotation bigint NOT NULL REFERENCES envoi_cotation (id) ON DELETE CASCADE,
  libelle text NOT NULL DEFAULT '',
  prix_ht numeric(10, 2) CHECK (prix_ht >= 0),
  gasoil_compris boolean NOT NULL DEFAULT false,
  enlevement_propose date,
  livraison_proposee date,
  valide_jusqu_au date,
  commentaire text NOT NULL DEFAULT '',
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text,
  supprime_le timestamptz,
  supprime_par text
);
CREATE INDEX envoi_offre_cotation ON envoi_offre (idcotation);
CREATE TABLE envoi_relance (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idenvoi bigint NOT NULL REFERENCES envoi (id) ON DELETE CASCADE,
  objet text NOT NULL CHECK (objet IN ('cotation', 'enlevement', 'livraison')),
  idcotation bigint REFERENCES envoi_cotation (id) ON DELETE CASCADE,
  canal text NOT NULL CHECK (canal IN ('email', 'telephone')),
  note text NOT NULL DEFAULT '',
  detail jsonb,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text
);
CREATE INDEX envoi_relance_envoi ON envoi_relance (idenvoi, cree_le);
ALTER TABLE envoi ADD COLUMN idoffre_retenue bigint REFERENCES envoi_offre (id) ON DELETE SET NULL;
ALTER TABLE envoi ADD COLUMN prix_convenu numeric(10, 2) CHECK (prix_convenu >= 0);
ALTER TABLE transporteur_contact ADD COLUMN destinataire_cotation boolean NOT NULL DEFAULT false;
${grantApi('SELECT, INSERT, UPDATE', 'envoi_cotation')}
${grantApi('USAGE, SELECT', 'SEQUENCE envoi_cotation_id_seq')}
${grantApi('SELECT, INSERT, UPDATE', 'envoi_offre')}
${grantApi('USAGE, SELECT', 'SEQUENCE envoi_offre_id_seq')}
${grantApi('SELECT, INSERT', 'envoi_relance')}
${grantApi('USAGE, SELECT', 'SEQUENCE envoi_relance_id_seq')}
`,
  },
  {
    // Console › « Charge opérationnelle » (Vincent 2026-12-05, plan
    // ~/.claude/plans/charge-operationnelle.md, lib/charge-ops/): the mail flow
    // of four mailboxes and each account's writes in the apps, kept over the
    // long term to see whether the AI agents move the curves.
    //   - mail_flux: one row per mail, written by the hourly collector.
    //     Born without any content (« the screen counts, it never reads »).
    //     Revised the same day by Vincent, migration 0102: a subject and a
    //     correspondent, one year. ⚠️ Still never a body, a snippet nor an
    //     attachment: what is kept must stay inside what the people were told.
    //     `interne`: the other side is ours (a received mail's sender; a sent
    //     mail whose every recipient is internal). `archive`: a received mail
    //     that left the inbox (company rule 2026-10-07: handled = archived,
    //     never deleted). `archive_le`: the pass that saw it leave, to the hour;
    //     NULL on an archived mail = archived before we first saw it (the
    //     reprise), its handling time is unknown. `traite_par`: 'tricobot' when
    //     he handled AND archived the mail himself, said by him since Gmail
    //     does not know who archives (marquerTraiteParTricobot). Categories are
    //     not copied: read from the Triage runs by Gmail id.
    //   - mail_releve: when each mailbox's inbox was last compared. An archive
    //     is dated by a pass only when the previous one is recent enough for
    //     « left the inbox at that hour » to be true (after an outage it is not).
    //   - activite_jour: write totals per Paris day, account, app and screen,
    //     aggregated from journal_activite so the curve outlives the journal's
    //     one-year purge. idutilisateur 0 = Tricobot, counted from saisie_agent
    //     (`ecritures` = points written alone, `propositions` = points prepared
    //     for a person). `gestes` = clicks (writes of one account less than 2 s
    //     apart are one), `refus` = writes answered 4xx / 5xx.
    name: '0100_charge_ops',
    sql: `
CREATE TABLE mail_flux (
  boite text NOT NULL,
  gmail_id text NOT NULL,
  thread_id text NOT NULL DEFAULT '',
  le timestamptz NOT NULL,
  sens text NOT NULL CHECK (sens IN ('recu', 'envoye')),
  automatique boolean NOT NULL DEFAULT false,
  interne boolean NOT NULL DEFAULT false,
  archive boolean NOT NULL DEFAULT false,
  archive_le timestamptz,
  traite_par text CHECK (traite_par IN ('tricobot')),
  prepare_par_tricobot boolean NOT NULL DEFAULT false,
  releve_le timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boite, gmail_id)
);
CREATE INDEX mail_flux_boite_le ON mail_flux (boite, le);
CREATE INDEX mail_flux_en_attente ON mail_flux (boite) WHERE sens = 'recu' AND NOT archive;
CREATE TABLE mail_releve (
  boite text PRIMARY KEY,
  archives_le timestamptz NOT NULL
);
CREATE TABLE activite_jour (
  jour date NOT NULL,
  idutilisateur bigint NOT NULL,
  app text NOT NULL,
  ecran text NOT NULL,
  ecritures integer NOT NULL DEFAULT 0,
  gestes integer NOT NULL DEFAULT 0,
  refus integer NOT NULL DEFAULT 0,
  propositions integer NOT NULL DEFAULT 0,
  PRIMARY KEY (jour, idutilisateur, app, ecran)
);
${grantApi('SELECT, INSERT, UPDATE', 'mail_flux')}
${grantApi('SELECT, INSERT, UPDATE', 'mail_releve')}
${grantApi('SELECT, INSERT, DELETE', 'activite_jour')}
`,
  },
  {
    // Charge opérationnelle, the sent mails (2026-12-05): who sent a mail when
    // no person wrote it (lib/charge-ops/envois.ts; NULL = a person, or a mail
    // from before the marking), and the threads, to tell a reply from a new
    // thread. `charge_ops_repere` keeps the first day a measure can tell:
    // `expediteurs` = the day after this migration ran (the API that marks its
    // sends starts with it; the day itself is mixed).
    name: '0101_charge_ops_expediteur',
    sql: `
ALTER TABLE mail_flux ADD COLUMN envoye_par text CHECK (envoye_par IN ('application', 'tricobot'));
CREATE INDEX mail_flux_fil ON mail_flux (boite, thread_id);
CREATE TABLE charge_ops_repere (
  cle text PRIMARY KEY,
  jour date NOT NULL
);
INSERT INTO charge_ops_repere (cle, jour) VALUES ('expediteurs', (now() AT TIME ZONE 'Europe/Paris')::date + 1);
${grantApi('SELECT', 'charge_ops_repere')}
`,
  },
  {
    // Charge opérationnelle, the mails behind a count (Vincent 2026-12-05: a
    // click on a chart part lists them): the subject and the correspondent of
    // each mail, kept ONE YEAR then cleared (NULL = not read, or cleared; '' =
    // read and empty). ⚠️ Never the body, a snippet nor an attachment. `lu` =
    // the collector read this mail's header: a row created by a mark
    // (envois.ts, marquerTraiteParTricobot) is not, and is read at the next pass.
    name: '0102_charge_ops_textes',
    sql: `
ALTER TABLE mail_flux ADD COLUMN objet text;
ALTER TABLE mail_flux ADD COLUMN correspondant text;
ALTER TABLE mail_flux ADD COLUMN lu boolean NOT NULL DEFAULT false;
UPDATE mail_flux SET lu = true;
`,
  },
  {
    // Console Administration › Inventaire (2026-12-05): the yearly stock
    // inventory of ETS Malterre, as WinDev printed it every December. The
    // valuation (lib/valorisation-stock.ts) reads current-state columns and
    // cannot be replayed, so an arrêté FREEZES what it valued
    // (lib/inventaire-arrete.ts):
    //   - inventaire_arrete: one per company and date. `source` 'windev' = a
    //     closing WinDev printed (no lines: only its PDFs and its totals, read
    //     from the prints), 'console' = made from the console, with who and when.
    //   - inventaire_arrete_etat: the four états of an arrêté (fil, tm_dispo,
    //     tm_en_cours, fini) and their totals. The FIGURES stay by four.
    //   - inventaire_arrete_ligne: the frozen lines, `ordre` = print order
    //     within the état. Amounts in double precision, unrounded: the totals
    //     are their sum.
    //   - inventaire_arrete_document: the PDFs of an arrêté in `ged`. The
    //     DOCUMENTS are three (Vincent, 2026-12-05): fil, tm, fini. A console
    //     arrêté files ONE tombé de métier PDF, under the new type_doc 34
    //     « inventaire tm »; a WinDev closing has two (`ordre` 0 = disponible,
    //     1 = en ennoblissement, types 10 and 11), served one after the other.
    // The four WinDev closings are backfilled here, their documents found by
    // NAME; the two reprints of 05/01/2023 are left alone. `inventaire_compta`
    // is not touched: its rows stay what variation-stock.ts reads.
    // ONE inventory per year and per company (Vincent, 2026-12-05): the unique
    // index on the year is the rule, and what settles two clicks at once.
    //   - inventaire_arrete_ligne.controle: the facts the inventory's checks
    //     read beyond the printed line (valorisation-stock.ts ControleLigne).
    //   - inventaire_verification: a problem marked « vérifié », by STOCK ITEM
    //     (stock_fil / stock_ecru / stock_fini id) + nature, never by line: it
    //     survives a regeneration and the years.
    // type_doc 34: a plain INSERT on the primary key, so the migration FAILS
    // if the id is taken (the document types are numbers in the code: never a
    // silent reuse); the identity is moved past it.
    name: '0103_inventaire',
    sql: `
CREATE TABLE inventaire_arrete (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idsociete smallint NOT NULL DEFAULT 1,
  date_arrete date NOT NULL,
  source text NOT NULL CHECK (source IN ('windev', 'console')),
  cree_le timestamptz,
  cree_par_id bigint,
  cree_par text
);
CREATE UNIQUE INDEX inventaire_arrete_annee ON inventaire_arrete (idsociete, (EXTRACT(YEAR FROM date_arrete)));
CREATE TABLE inventaire_arrete_etat (
  idarrete bigint NOT NULL REFERENCES inventaire_arrete (id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('fil', 'tm_dispo', 'tm_en_cours', 'fini')),
  lignes integer NOT NULL DEFAULT 0,
  incompletes integer NOT NULL DEFAULT 0,
  poids double precision NOT NULL DEFAULT 0,
  brut double precision NOT NULL DEFAULT 0,
  net double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (idarrete, type)
);
CREATE TABLE inventaire_arrete_ligne (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idarrete bigint NOT NULL REFERENCES inventaire_arrete (id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('fil', 'tm_dispo', 'tm_en_cours', 'fini')),
  ordre integer NOT NULL,
  idobjet bigint NOT NULL DEFAULT 0,
  idmagasin bigint NOT NULL DEFAULT 0,
  magasin text NOT NULL DEFAULT '',
  reference text NOT NULL DEFAULT '',
  numero text NOT NULL DEFAULT '',
  fournisseur text,
  date_entree date,
  poids double precision NOT NULL DEFAULT 0,
  prix_kg double precision NOT NULL DEFAULT 0,
  brut double precision NOT NULL DEFAULT 0,
  tranche text NOT NULL DEFAULT '',
  taux double precision NOT NULL DEFAULT 0,
  net double precision NOT NULL DEFAULT 0,
  incomplete boolean NOT NULL DEFAULT false,
  controle jsonb NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX inventaire_arrete_ligne_ordre ON inventaire_arrete_ligne (idarrete, type, ordre);

CREATE TABLE inventaire_arrete_document (
  idarrete bigint NOT NULL REFERENCES inventaire_arrete (id) ON DELETE CASCADE,
  doc text NOT NULL CHECK (doc IN ('fil', 'tm', 'fini')),
  ordre smallint NOT NULL DEFAULT 0,
  idged bigint NOT NULL,
  PRIMARY KEY (idarrete, doc, ordre)
);
CREATE TABLE inventaire_verification (
  idsociete smallint NOT NULL DEFAULT 1,
  objet text NOT NULL CHECK (objet IN ('fil', 'ecru', 'fini')),
  idobjet bigint NOT NULL,
  nature text NOT NULL CHECK (nature IN ('cout_incomplet', 'poids_nul', 'date_manquante', 'coloris_introuvable')),
  verifie_le timestamptz NOT NULL DEFAULT now(),
  verifie_par_id bigint NOT NULL,
  verifie_par text NOT NULL,
  PRIMARY KEY (idsociete, objet, idobjet, nature)
);
INSERT INTO type_doc (idtype_doc, nom) VALUES (34, 'inventaire tm');
SELECT setval(pg_get_serial_sequence('type_doc', 'idtype_doc'), (SELECT max(idtype_doc) FROM type_doc));

WITH windev (date_arrete, type, poids, brut, net, idtype_doc, nom) AS (VALUES
  ('2022-12-23', 'fil', 36094, 247801, 229309, 9, 'Inventaire_Fil_23122022'),
  ('2022-12-23', 'tm_dispo', 24272, 170010, 135152, 10, 'Inventaire_tm_dispo_23122022'),
  ('2022-12-23', 'tm_en_cours', 11953, 142739, 140393, 11, 'Inventaire_tm_en_cours_23122022'),
  ('2022-12-23', 'fini', 30421, 402685, 334575, 12, 'Inventaire_fini_23122022'),
  ('2023-12-22', 'fil', 32626, 205967, 151597, 9, 'Inventaire_Fil_22122023'),
  ('2023-12-22', 'tm_dispo', 11894, 103947, 83599, 10, 'Inventaire_tm_dispo_22122023'),
  ('2023-12-22', 'tm_en_cours', 5445, 53779, 53467, 11, 'Inventaire_tm_en_cours_22122023'),
  ('2023-12-22', 'fini', 23456, 308178, 205459, 12, 'Inventaire_fini_22122023'),
  ('2024-12-27', 'fil', 28206, 199090, 122891, 9, 'Inventaire_Fil_27122024'),
  ('2024-12-27', 'tm_dispo', 9797, 56372, 27937, 10, 'Inventaire_tm_dispo_27122024'),
  ('2024-12-27', 'tm_en_cours', 8072, 44236, 43469, 11, 'Inventaire_tm_en_cours_27122024'),
  ('2024-12-27', 'fini', 25613, 331978, 179142, 12, 'Inventaire_fini_27122024'),
  ('2025-12-31', 'fil', 29418, 182976, 102648, 9, 'Inventaire_Fil_31122025'),
  ('2025-12-31', 'tm_dispo', 11454, 68588, 38093, 10, 'Inventaire_tm_dispo_31122025'),
  ('2025-12-31', 'tm_en_cours', 6388, 46831, 46497, 11, 'Inventaire_tm_en_cours_31122025'),
  ('2025-12-31', 'fini', 21039, 283526, 125555, 12, 'Inventaire_fini_31122025')
), arretes AS (
  INSERT INTO inventaire_arrete (idsociete, date_arrete, source)
  SELECT 1, d, 'windev' FROM (SELECT DISTINCT date_arrete::date AS d FROM windev) dates ORDER BY d
  RETURNING id, date_arrete
), etats AS (
  INSERT INTO inventaire_arrete_etat (idarrete, type, poids, brut, net)
  SELECT a.id, w.type, w.poids, w.brut, w.net
  FROM windev w JOIN arretes a ON a.date_arrete = w.date_arrete::date
  RETURNING 1
)
INSERT INTO inventaire_arrete_document (idarrete, doc, ordre, idged)
SELECT a.id,
       CASE w.type WHEN 'fil' THEN 'fil' WHEN 'fini' THEN 'fini' ELSE 'tm' END,
       CASE w.type WHEN 'tm_en_cours' THEN 1 ELSE 0 END,
       g.idged
FROM windev w
JOIN arretes a ON a.date_arrete = w.date_arrete::date
JOIN LATERAL (
  SELECT max(idged) AS idged FROM ged WHERE idtype_doc = w.idtype_doc AND nom = w.nom
) g ON g.idged IS NOT NULL;

${grantApi('SELECT, INSERT, UPDATE, DELETE', 'inventaire_arrete, inventaire_arrete_etat, inventaire_arrete_ligne, inventaire_arrete_document, inventaire_verification')}
${grantApi('USAGE, SELECT', 'SEQUENCE inventaire_arrete_id_seq')}
${grantApi('USAGE, SELECT', 'SEQUENCE inventaire_arrete_ligne_id_seq')}
`,
  },
  {
    // TRM Production › Bilan bonnetiers (lib/bilan-bonnetiers-trm.ts, Vincent
    // 2026-12-08).
    //   - trm_bilan_objectif: the objective of an indicator (a percentage) from
    //     a day on, dated like the Prime's barèmes so a past period prints with
    //     the objective it had; valeur NULL = no objective from that day.
    //   - trm_bilan_exclu: the non-régleur bonnetiers left out of the bilan.
    //     Olivier Petit (19), the magasinier, from the start (Vincent); the
    //     name check keeps a copy whose ids differ from inserting a stranger.
    name: '0104_bilan_bonnetiers_trm',
    sql: `
CREATE TABLE trm_bilan_objectif (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  indicateur text NOT NULL,
  valeur numeric,
  depuis date NOT NULL,
  saisi_le timestamptz NOT NULL DEFAULT now(),
  saisi_par bigint NOT NULL DEFAULT 0,
  UNIQUE (indicateur, depuis)
);
CREATE TABLE trm_bilan_exclu (
  idbonnetier bigint PRIMARY KEY,
  saisi_le timestamptz NOT NULL DEFAULT now(),
  saisi_par bigint NOT NULL DEFAULT 0
);
INSERT INTO trm_bilan_exclu (idbonnetier)
  SELECT idbonnetier FROM bonnetier WHERE idbonnetier = 19 AND lower(nom::text) = 'petit';
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'trm_bilan_objectif, trm_bilan_exclu')}
${grantApi('USAGE, SELECT', 'SEQUENCE trm_bilan_objectif_id_seq')}
`,
  },
  {
    // TRM Atelier › Planning: a desiderata states when the bonnetier is away,
    // from a date and hour to a date and hour (Vincent 2026-12-08). The old
    // rows keep their day and their free text, period NULL; a new one must
    // carry both ends (the route requires them). `date` stays the first day,
    // for every reader that only knew the day. Read by Tricobot's planning
    // and by the Bilan bonnetiers, which does not judge a day the absence
    // covers on punctuality.
    name: '0105_desiderata_periode',
    sql: `
ALTER TABLE desiderata ADD COLUMN debut timestamp, ADD COLUMN fin timestamp;
`,
  },
  {
    // (Its three grid tables are dropped by 0121 since 2026-12-10: tariffs are
    // documents, lib/expe-tarifs.ts. envoi.recepisse stays.)
    // Expe › Transporteurs › Tarif (Vincent 2026-12-08, lib/expe-grilles.ts):
    // a carrier's price grid, to check its invoices line by line. Mazet's
    // model only, not generalised: by département of delivery, 19 weight
    // tranches (10 flat prices up to 99 kg, then 9 prices a 100 kg up to
    // 1000 kg), and Mazet's own rows for « haute montagne » and « île »
    // (+70 %, +20 % in Corsica, but its figures differ by a cent here and
    // there: they are kept as given, never recomputed).
    //   - transporteur_grille: one grid of one carrier, valid from a day to a
    //     day (NULL = open). An invoice line is checked against the grid of its
    //     pickup day. Periods of one carrier never overlap (the API refuses).
    //   - transporteur_grille_ligne: one département (and zone) of a grid,
    //     its 19 prices in the order of TRANCHES.
    //   - transporteur_localite: the communes of a grid's « haute montagne »
    //     and « île » rows (Mazet's list, by code postal and INSEE).
    //   - envoi.recepisse: the carrier's own number of a shipment (Mazet's
    //     « Récépissé »), distinct from the tracking number: the key that
    //     matches an invoice line to its transport.
    name: '0106_expe_grilles_recepisse',
    sql: `
CREATE TABLE transporteur_grille (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idtransporteur bigint NOT NULL,
  valable_du date NOT NULL,
  valable_au date,
  libelle text NOT NULL DEFAULT '',
  conditions text NOT NULL DEFAULT '',
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par text,
  CHECK (valable_au IS NULL OR valable_au >= valable_du)
);
CREATE INDEX transporteur_grille_transporteur ON transporteur_grille (idtransporteur, valable_du);
CREATE TABLE transporteur_grille_ligne (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idgrille bigint NOT NULL REFERENCES transporteur_grille (id) ON DELETE CASCADE,
  departement text NOT NULL,
  zone text NOT NULL DEFAULT 'normale' CHECK (zone IN ('normale', 'haute_montagne', 'ile')),
  libelle text NOT NULL DEFAULT '',
  prix numeric(10, 2)[] NOT NULL CHECK (cardinality(prix) = 19),
  UNIQUE (idgrille, departement, zone)
);
CREATE TABLE transporteur_localite (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idgrille bigint NOT NULL REFERENCES transporteur_grille (id) ON DELETE CASCADE,
  departement text NOT NULL,
  code_postal text NOT NULL,
  code_insee text NOT NULL DEFAULT '',
  libelle text NOT NULL DEFAULT '',
  zone text NOT NULL CHECK (zone IN ('haute_montagne', 'ile'))
);
CREATE INDEX transporteur_localite_cp ON transporteur_localite (idgrille, code_postal);
ALTER TABLE envoi ADD COLUMN recepisse text NOT NULL DEFAULT '';
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'transporteur_grille')}
${grantApi('USAGE, SELECT', 'SEQUENCE transporteur_grille_id_seq')}
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'transporteur_grille_ligne')}
${grantApi('USAGE, SELECT', 'SEQUENCE transporteur_grille_ligne_id_seq')}
${grantApi('SELECT, INSERT, DELETE', 'transporteur_localite')}
${grantApi('USAGE, SELECT', 'SEQUENCE transporteur_localite_id_seq')}
`,
  },
  {
    // Mazet's 2026 grid for Tricotage Malterre (2026-01-01 to 2026-11-30),
    // imported once (Vincent 2026-12-08: no « Importer » button). Generated
    // from Mazet's files. Emptied on 2026-12-10 (the grid is dropped by 0121,
    // its data file deleted): a database built from scratch skips it.
    name: '0107_expe_grille_mazet_2026',
    sql: 'SELECT 1;',
  },
  {
    // Expe › Transporteurs › Factures (Vincent 2026-12-08, lib/expe-factures.ts):
    // a carrier's invoice, dropped as a PDF, read by Tricobot (a deterministic
    // reader per format, Mazet only, removed 2026-12-10 for the agent of 0119) or typed,
    // then checked line by line against the transports and the grid.
    //   - transporteur_facture: its head and foot as read (or corrected), its
    //     PDF, `lecteur` ('mazet', '' = typed), `verifiee_le` the fact « a
    //     person checked it ». Removed = supprime_le.
    //   - transporteur_facture_ligne: one shipment billed. idenvoi: the
    //     transport a person matched it to (else matched by envoi.recepisse,
    //     computed); sans_transport: why a line has none.
    //   - transporteur_facture_journal: what happened to it, append-only.
    name: '0108_expe_factures_transporteur',
    sql: `
CREATE TABLE transporteur_facture (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idtransporteur bigint NOT NULL,
  numero text NOT NULL DEFAULT '',
  date_facture date,
  echeance date,
  total_transport numeric(12, 2),
  gasoil_libelle text NOT NULL DEFAULT '',
  gasoil_taux numeric(7, 3),
  gasoil_base numeric(12, 2),
  gasoil_montant numeric(12, 2),
  contributions jsonb NOT NULL DEFAULT '[]',
  total_ht numeric(12, 2),
  tva numeric(12, 2),
  total_ttc numeric(12, 2),
  lecteur text NOT NULL DEFAULT '',
  fichier_nom text NOT NULL DEFAULT '',
  fichier_type text NOT NULL DEFAULT 'application/pdf',
  fichier bytea,
  verifiee_le timestamptz,
  verifiee_par text,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text,
  supprime_le timestamptz,
  supprime_par text
);
CREATE INDEX transporteur_facture_transporteur ON transporteur_facture (idtransporteur, date_facture) WHERE supprime_le IS NULL;
CREATE TABLE transporteur_facture_ligne (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfacture bigint NOT NULL REFERENCES transporteur_facture (id) ON DELETE CASCADE,
  ordre integer NOT NULL DEFAULT 0,
  recepisse text NOT NULL DEFAULT '',
  jour date,
  destinataire text NOT NULL DEFAULT '',
  departement text NOT NULL DEFAULT '',
  localite text NOT NULL DEFAULT '',
  poids_reel numeric(10, 1),
  poids_taxe numeric(10, 1),
  montant_ht numeric(12, 2),
  idenvoi bigint REFERENCES envoi (id) ON DELETE SET NULL,
  sans_transport text NOT NULL DEFAULT ''
);
CREATE INDEX transporteur_facture_ligne_facture ON transporteur_facture_ligne (idfacture, ordre);
CREATE TABLE transporteur_facture_journal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfacture bigint NOT NULL REFERENCES transporteur_facture (id) ON DELETE CASCADE,
  titre text NOT NULL,
  details jsonb NOT NULL DEFAULT '[]',
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text
);
CREATE INDEX transporteur_facture_journal_facture ON transporteur_facture_journal (idfacture, cree_le);
CREATE INDEX envoi_recepisse ON envoi (recepisse) WHERE recepisse <> '';
${grantApi('SELECT, INSERT, UPDATE', 'transporteur_facture')}
${grantApi('USAGE, SELECT', 'SEQUENCE transporteur_facture_id_seq')}
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'transporteur_facture_ligne')}
${grantApi('USAGE, SELECT', 'SEQUENCE transporteur_facture_ligne_id_seq')}
${grantApi('SELECT, INSERT', 'transporteur_facture_journal')}
${grantApi('USAGE, SELECT', 'SEQUENCE transporteur_facture_journal_id_seq')}
`,
  },
  {
    // Web Push, a brick of the API for every app (Vincent 2026-12-09,
    // lib/web-push.ts); Expe first: a Windows notification when a document
    // arrives in « À faire partir » (lib/automates/expe-a-faire-partir).
    //   - push_abonnement: one browser a person opted in, per app (the
    //     PushSubscription of its service worker), with the kinds of
    //     notification switched on there (`types`, the app's catalog: Expe
    //     'a_faire_partir'). An endpoint the push service answers 404 / 410
    //     to is deleted.
    //   - push_notifie: the dated fact « this subject was notified » (one row
    //     per subject, never two notifications). `envoye` false: it was
    //     already there when the watch started (primed, never notified), or
    //     nobody was subscribed to it.
    name: '0109_web_push',
    sql: `
CREATE TABLE push_abonnement (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  app text NOT NULL,
  idutilisateur bigint NOT NULL REFERENCES utilisateur (idutilisateur) ON DELETE CASCADE,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  navigateur text NOT NULL DEFAULT '',
  types text[] NOT NULL DEFAULT '{}',
  cree_le timestamptz NOT NULL DEFAULT now(),
  dernier_envoi_le timestamptz,
  UNIQUE (app, endpoint)
);
CREATE INDEX push_abonnement_utilisateur ON push_abonnement (app, idutilisateur);
CREATE TABLE push_notifie (
  app text NOT NULL,
  sujet text NOT NULL,
  notifie_le timestamptz NOT NULL DEFAULT now(),
  envoye boolean NOT NULL,
  PRIMARY KEY (app, sujet)
);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'push_abonnement')}
${grantApi('USAGE, SELECT', 'SEQUENCE push_abonnement_id_seq')}
${grantApi('SELECT, INSERT', 'push_notifie')}
`,
  },
  {
    // The Console Administration's own rights (Vincent 2026-12-09,
    // lib/console-droits.ts): until now membership opened every section and
    // RH was one grant of ETM's store (`screen_rh`) for both companies. The
    // console now stores, under app = 'admin', which of its menus a member may
    // open (`screen_console_<menu>`) and which entities are hidden in it
    // (`hide_console_<menu>_<entity>`). Nobody loses anything: every member
    // who is not an administrator gets every menu, RH only if they held ETM's
    // RH grant with Employés visible.
    name: '0110_console_droits',
    sql: `
ALTER TABLE permission
  DROP CONSTRAINT permission_app_check,
  ADD CONSTRAINT permission_app_check CHECK (app IN ('etm', 'trm', 'expe', 'admin'));

WITH membres AS (
  SELECT m.idutilisateur,
         EXISTS (SELECT 1 FROM permission p WHERE p.idutilisateur = m.idutilisateur AND p.app = 'etm' AND p.cle = 'screen_rh')
           AND NOT EXISTS (SELECT 1 FROM permission p WHERE p.idutilisateur = m.idutilisateur AND p.app = 'etm' AND p.cle = 'hide_rh_employes')
           AS rh
  FROM utilisateur_app m JOIN utilisateur u ON u.idutilisateur = m.idutilisateur
  WHERE m.app = 'admin' AND NOT u.est_admin
)
INSERT INTO permission (idutilisateur, app, cle)
SELECT idutilisateur, 'admin', cle FROM membres,
  unnest(ARRAY['screen_console_agents', 'screen_console_automates', 'screen_console_taches',
               'screen_console_charge', 'screen_console_outils', 'screen_console_inventaire']) AS cle
UNION ALL
SELECT idutilisateur, 'admin', 'screen_console_rh' FROM membres WHERE rh
ON CONFLICT DO NOTHING;
`,
  },
  {
    // Expe, two answers to « Laetitia is stuck at En préparation » (Vincent
    // 2026-12-09, from her mailbox and the 21 first transports):
    //   - envoi.nb_racks = 0 is « Sans rack »: a parcel, or goods the carrier
    //     palletises. The packing is known all the same, so the transport is
    //     prêt à partir. Until then a parcel of 3 kg was given « 1 rack » to
    //     move on, and its estimate gained 40 kg.
    //   - expe_sous_traitant: what Expe knows of a sous-traitant for its
    //     transports, keyed by sous_traitant.idsous_traitant (ETM's row is
    //     never changed). `commande_enlevements`: the place orders its own
    //     pickups (MATEL books Cognard every day, « RAMASSE DU jj/mm », and
    //     ships its DPD parcels itself), so no « Demander l'enlèvement » is
    //     ours to do and nothing turns red while we wait for it.
    name: '0111_expe_sous_traitants',
    sql: `
ALTER TABLE envoi DROP CONSTRAINT envoi_nb_racks_check;
ALTER TABLE envoi ADD CONSTRAINT envoi_nb_racks_check CHECK (nb_racks >= 0);
CREATE TABLE expe_sous_traitant (
  idsous_traitant bigint PRIMARY KEY,
  commande_enlevements boolean NOT NULL DEFAULT false,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par_id bigint NOT NULL DEFAULT 0,
  modifie_par text
);
${grantApi('SELECT, INSERT, UPDATE', 'expe_sous_traitant')}
`,
  },
  {
    // Laize utile (LIVA #1448, Vincent 2026-12-09, lib/controles-lot.ts): the
    // width of usable matter between glued lisières, asked by one client
    // (Simone Pérèle, EDF85/55) on top of the laize hors tout. A sixth lot
    // measure on BOTH sides, OFF by default everywhere: Vincent switches it on
    // by hand on the reference concerned. 0 = not measured, like the laize.
    name: '0112_laize_utile',
    sql: `
ALTER TABLE ref_fini
  ADD COLUMN controle_ennoblisseur_laize_utile smallint NOT NULL DEFAULT 0 CHECK (controle_ennoblisseur_laize_utile IN (0, 1)),
  ADD COLUMN controle_malterre_laize_utile smallint NOT NULL DEFAULT 0 CHECK (controle_malterre_laize_utile IN (0, 1));
ALTER TABLE suivilot
  ADD COLUMN laizeutile_sst double precision DEFAULT 0,
  ADD COLUMN laizeutile_tirelle double precision DEFAULT 0;
`,
  },
  {
    // The client's answer to a soumission (Vincent 2026-12-09, after MATEL's order 9186):
    //   - relance_prevue: the day we will chase the client, chosen ONCE when the mail
    //     leaves (the soumission, then each « Relancer le client »): the working days
    //     RELANCE_J.soumis (5) proposed, changed at most to 10 working days. Never
    //     changed afterwards (both tables stay append-only): if we said we would chase
    //     it on that day, we chase it — moving the date would hide a red. NULL = sent
    //     before 0114: the computed day (lib/cycle-ennoblissement.ts relanceClientDue).
    //     The 5 days stay in code (Vincent the same day: no setting, changing the
    //     date by hand at the send is enough).
    name: '0114_relance_soumission_prevue',
    sql: `
ALTER TABLE soumission_lot ADD COLUMN relance_prevue date;
ALTER TABLE relance_soumission ADD COLUMN relance_prevue date;
`,
  },
  {
    // Bonification of a finished roll (LIVA #1449, decision Vincent
    // 2026-12-09, lib/bonification.ts): the France Tissu Maille charter's
    // allowance per defect (10 cm, or the defect's length), read from the
    // dyer's BL observations at the reception and kept on the roll, where a
    // person may correct it. `nb_defauts` is Simone Pérèle's « tare ».
    // `metrage` stays the physical length; a client whose
    // `facture_net_bonification` is on is billed metrage − bonification
    // (Simone Pérèle, which MATEL used to measure by hand in a « tableau de
    // métrage »). 0 on every existing roll: nothing billed changes.
    name: '0113_bonification',
    sql: `
ALTER TABLE stock_fini
  ADD COLUMN nb_defauts integer NOT NULL DEFAULT 0 CHECK (nb_defauts >= 0),
  ADD COLUMN bonification_ml numeric(12, 2) NOT NULL DEFAULT 0 CHECK (bonification_ml >= 0);
ALTER TABLE client ADD COLUMN facture_net_bonification integer NOT NULL DEFAULT 0
  CHECK (facture_net_bonification IN (0, 1));
`,
  },
  {
    // LIVA #1449: Tricobot (BL Ennoblisseur, from v6) reads each roll's
    // defects off the BL; the charter (lib/bonification.ts) turns them into
    // a count + a bonification, kept beside the piece it pre-fills so the
    // réception dialog offers them. NULL = not read (a version before v6):
    // the reception then reads the observation text.
    name: '0115_bl_tricotbot_defauts',
    sql: `
ALTER TABLE data_bl_tricotbot
  ADD COLUMN nb_defauts integer CHECK (nb_defauts >= 0),
  ADD COLUMN bonification_ml numeric(12, 2) CHECK (bonification_ml >= 0);
`,
  },
  {
    // Passes of a lot (Vincent 2026-12-10, lib/reprises.ts): a reprise no
    // longer asks the lab to bin round, square and tirelle — the old tirelle
    // stays in its box and the reworked lot is measured as its next pass.
    // The requests still pending on the tablet are withdrawn; the lots keep
    // their box. `a_jeter_*` / `jete_le` stay as the trace of past bin runs.
    // (0116 is taken by feat/expe-dev.)
    name: '0117_reprise_passes_sans_poubelle',
    sql: `
UPDATE tirelle_labo SET a_jeter_depuis = NULL, a_jeter_motif = NULL, a_jeter_casier = NULL, maj_le = now()
WHERE a_jeter_depuis IS NOT NULL;
`,
  },
  {
    // The comment of a transport (Vincent 2026-12-10, from Laetitia: « une
    // case COMMENTAIRE sous chaque transport », to drop her paper notes): free
    // text typed in « Modifier » of Expe, journaled like every field. '' = none.
    name: '0116_expe_envoi_commentaire',
    sql: `
ALTER TABLE envoi ADD COLUMN commentaire text NOT NULL DEFAULT '';
`,
  },
  {
    // Samples to a prospect and free parcels (Vincent 2026-12-10, from
    // Laetitia's paper table of « expéditions diverses »):
    //   - prospect_echantillons: one sending of samples to a prospect, made in
    //     ETM › Prospects › Demandes by Laetitia (or Isa, who has them on the
    //     phone). Its lines are finished references (ref_fini), with a coloris
    //     and a free precision (« Que B », « si possible en blanc »);
    //     `a_joindre` holds what is no reference (cols, bande, fiche tarif).
    //     A prospect may receive several (a parcel back, a second range). It
    //     is a document Expe carries (envoi_document 'echantillons'), offered
    //     in « À faire partir »; its carrier is written here, as on an avis.
    //   - envoi_colis: a transport carrying no ETM document (a parcel for
    //     anyone else: a study's types until they are structured, a personal
    //     errand). What the documents give elsewhere is typed on it: where it
    //     leaves from, who receives it, the address, what it holds, the carrier.
    name: '0118_expe_echantillons_colis',
    sql: `
CREATE TABLE prospect_echantillons (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idprospect bigint NOT NULL,
  a_joindre text NOT NULL DEFAULT '',
  idtransporteur bigint NOT NULL DEFAULT 0,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text,
  modifie_le timestamptz NOT NULL DEFAULT now(),
  modifie_par_id bigint NOT NULL DEFAULT 0,
  modifie_par text
);
CREATE INDEX prospect_echantillons_prospect ON prospect_echantillons (idprospect);
CREATE TABLE prospect_echantillons_ligne (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idechantillons bigint NOT NULL REFERENCES prospect_echantillons (id) ON DELETE CASCADE,
  ordre integer NOT NULL DEFAULT 0,
  idref_fini bigint NOT NULL,
  idref_fini_colori bigint NOT NULL DEFAULT 0,
  precision text NOT NULL DEFAULT ''
);
CREATE INDEX prospect_echantillons_ligne_envoi ON prospect_echantillons_ligne (idechantillons);
ALTER TABLE envoi_document DROP CONSTRAINT envoi_document_type_doc_check;
ALTER TABLE envoi_document ADD CONSTRAINT envoi_document_type_doc_check
  CHECK (type_doc IN ('avis', 'avis_divers', 'bon_transfert', 'echantillons'));
CREATE TABLE envoi_colis (
  idenvoi bigint PRIMARY KEY REFERENCES envoi (id) ON DELETE CASCADE,
  idlieu bigint NOT NULL DEFAULT 0,
  destinataire text NOT NULL,
  adresse1 text NOT NULL DEFAULT '',
  adresse2 text NOT NULL DEFAULT '',
  cp text NOT NULL DEFAULT '',
  ville text NOT NULL DEFAULT '',
  pays text NOT NULL DEFAULT 'France',
  contenu text NOT NULL DEFAULT '',
  idtransporteur bigint NOT NULL DEFAULT 0
);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'prospect_echantillons, prospect_echantillons_ligne')}
${grantApi('USAGE, SELECT', 'SEQUENCE prospect_echantillons_id_seq, prospect_echantillons_ligne_id_seq')}
${grantApi('SELECT, INSERT, UPDATE', 'envoi_colis')}
`,
  },
  {
    // Expe's agent « Factures transport » (Vincent 2026-12-10,
    // lib/agents/factures-transport/): Tricobot reads a carrier's invoice with
    // the model, whatever the carrier; it replaced the Mazet reader.
    //   - remarques: what he noticed while reading, one sentence each.
    //   - agent_run: the run of the reading ('' = typed, or read before the
    //     agent), scored when the invoice is marked « Vérifiée ».
    // lecteur: 'tricobot' from now on ('mazet' stays on the invoices it read).
    name: '0119_expe_facture_agent',
    sql: `
ALTER TABLE transporteur_facture ADD COLUMN remarques jsonb NOT NULL DEFAULT '[]';
ALTER TABLE transporteur_facture ADD COLUMN agent_run text NOT NULL DEFAULT '';
`,
  },
  {
    // The tabs of an employee's fiche became console permissions (Vincent
    // 2026-12-10, lib/console-droits.ts `view_rh_<etm|trm>_<onglet>`), grants
    // like every permission: every member who holds RH gets all of them, so
    // nobody loses a tab. The effective admin needs none.
    name: '0121_console_onglets_rh',
    sql: `
INSERT INTO permission (idutilisateur, app, cle)
SELECT p.idutilisateur, 'admin', 'view_rh_' || e || '_' || o
FROM permission p,
  unnest(ARRAY['etm', 'trm']) AS e,
  unnest(ARRAY['suivi', 'arrets', 'entretiens', 'contrat', 'documents']) AS o
WHERE p.app = 'admin' AND p.cle = 'screen_console_rh'
ON CONFLICT DO NOTHING;
`,
  },
  {
    // Expe › Transporteurs › Tarif as DOCUMENTS (Vincent 2026-12-10,
    // lib/expe-tarifs.ts): every carrier prices its own way (weight by
    // département, rack, pallet, quote), so a tariff is the file it sent, a
    // wording and a period, no longer a grid typed (the Mazet 2026 grid of
    // 0106/0107 stays, as the reference the agent is measured against).
    //   - transporteur_tarif: the file (PDF, XLS, XLSX), valable_du /
    //     valable_au (null: no end; periods may overlap, one carrier may send
    //     several), `texte` the text the agent reads (XLS converted, PDF
    //     OCRed), filled on its first reading. Removed = supprime_le.
    //   - transporteur_facture_ligne.tarif_lu: what the agent « Factures
    //     transport » read in the tariff for that line (unit price, unit,
    //     rounding, the box it cites); the code multiplies, never the model.
    name: '0120_expe_tarifs_documents',
    sql: `
CREATE TABLE transporteur_tarif (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idtransporteur bigint NOT NULL,
  libelle text NOT NULL DEFAULT '',
  valable_du date NOT NULL,
  valable_au date,
  fichier_nom text NOT NULL,
  fichier_type text NOT NULL DEFAULT '',
  fichier bytea NOT NULL,
  texte text NOT NULL DEFAULT '',
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text,
  modifie_le timestamptz,
  modifie_par text,
  supprime_le timestamptz,
  supprime_par text,
  CHECK (valable_au IS NULL OR valable_au >= valable_du)
);
CREATE INDEX transporteur_tarif_transporteur ON transporteur_tarif (idtransporteur, valable_du) WHERE supprime_le IS NULL;
ALTER TABLE transporteur_facture_ligne ADD COLUMN tarif_lu jsonb;
${grantApi('SELECT, INSERT, UPDATE', 'transporteur_tarif')}
${grantApi('USAGE, SELECT', 'SEQUENCE transporteur_tarif_id_seq')}
`,
  },
  {
    // The price grids typed (0106 / 0107, Mazet 2026 only) dropped (Vincent
    // 2026-12-10: « c'est compliqué »): a tariff is the carrier's document,
    // its prices read by the agent (0120). Nothing reads them any more.
    name: '0121_expe_grilles_supprimees',
    sql: `
DROP TABLE transporteur_localite;
DROP TABLE transporteur_grille_ligne;
DROP TABLE transporteur_grille;
`,
  },
  {
    // The check of an invoice by a person, line by line (Vincent 2026-12-10,
    // step « Vérification »): each line « conforme » or « écart » with a note,
    // dated (decision_le / decision_par). The invoice's state is computed from
    // them (lib/expe-factures.ts): every line conforme = conforme, one écart
    // once all are decided = écart. The invoices checked before (0108's
    // verifiee_le, no longer read) get their lines conforme. An écart is
    // clarified by mail (transporteur_facture_clarification: the request,
    // then each relance by mail or a call noted), to the contacts ticked
    // destinataire_facture.
    name: '0122_expe_facture_decisions',
    sql: `
ALTER TABLE transporteur_facture_ligne
  ADD COLUMN decision text CHECK (decision IN ('conforme', 'ecart')),
  ADD COLUMN decision_note text NOT NULL DEFAULT '',
  ADD COLUMN decision_le timestamptz,
  ADD COLUMN decision_par text;
UPDATE transporteur_facture_ligne l SET decision = 'conforme', decision_le = f.verifiee_le, decision_par = f.verifiee_par
  FROM transporteur_facture f WHERE f.id = l.idfacture AND f.verifiee_le IS NOT NULL;
ALTER TABLE transporteur_contact ADD COLUMN destinataire_facture boolean NOT NULL DEFAULT false;
CREATE TABLE transporteur_facture_clarification (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfacture bigint NOT NULL,
  type text NOT NULL CHECK (type IN ('demande', 'relance')),
  canal text NOT NULL CHECK (canal IN ('email', 'telephone')),
  note text NOT NULL DEFAULT '',
  destinataires jsonb NOT NULL DEFAULT '[]',
  sujet text NOT NULL DEFAULT '',
  message_id text NOT NULL DEFAULT '',
  thread_id text,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text
);
CREATE INDEX transporteur_facture_clarification_facture ON transporteur_facture_clarification (idfacture, cree_le);
${grantApi('SELECT, INSERT', 'transporteur_facture_clarification')}
${grantApi('USAGE, SELECT', 'SEQUENCE transporteur_facture_clarification_id_seq')}
`,
  },
  {
    // Tricobot matches and checks an invoice himself (Vincent 2026-12-10),
    // supervised: his proposal is written on the lines (idenvoi, decision,
    // decision_par 'Tricobot') with a copy that never changes (`*_tricobot`),
    // and nothing counts until a person validates it (`tricobot_valide_le`).
    // What a person changed of it, with why, is a fact of its own (`_retour`),
    // read at the validation to score him.
    name: '0123_expe_facture_tricobot',
    sql: `
ALTER TABLE transporteur_facture_ligne
  ADD COLUMN idenvoi_tricobot bigint,
  ADD COLUMN decision_tricobot text CHECK (decision_tricobot IN ('conforme', 'ecart')),
  ADD COLUMN pourquoi_tricobot text NOT NULL DEFAULT '';
ALTER TABLE transporteur_facture
  ADD COLUMN tricobot_propose_le timestamptz,
  ADD COLUMN tricobot_valide_le timestamptz,
  ADD COLUMN tricobot_valide_par text;
CREATE TABLE transporteur_facture_retour (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfacture bigint NOT NULL,
  idligne bigint NOT NULL,
  quoi text NOT NULL CHECK (quoi IN ('rapprochement', 'decision')),
  tricobot text NOT NULL DEFAULT '',
  personne text NOT NULL DEFAULT '',
  pourquoi text NOT NULL DEFAULT '',
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par_id bigint NOT NULL DEFAULT 0,
  cree_par text
);
CREATE INDEX transporteur_facture_retour_facture ON transporteur_facture_retour (idfacture, cree_le);
${grantApi('SELECT, INSERT, DELETE', 'transporteur_facture_retour')}
${grantApi('USAGE, SELECT', 'SEQUENCE transporteur_facture_retour_id_seq')}
`,
  },
  {
    // Tricobot's point on an invoice he checked (Vincent 2026-12-11,
    // claude_doc/agents_autonomie.md, one point per invoice): would he have
    // validated it alone (« saisie ») or does he ask (« aide », with his doubts);
    // how it ran (supervisé, or validated alone in autonomie); whether a person
    // changed anything of it (fiabilité); for an aide, the person's answer to
    // « Ai-je bien fait de te demander ? » (discernement). The invoice carries
    // its carrier, so a point is read per carrier when another one comes.
    name: '0124_expe_facture_point',
    sql: `
ALTER TABLE transporteur_facture
  ADD COLUMN tricobot_decision text CHECK (tricobot_decision IN ('saisie', 'aide')),
  ADD COLUMN tricobot_doutes jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN tricobot_mode text CHECK (tricobot_mode IN ('supervise', 'autonome')),
  ADD COLUMN tricobot_corrige boolean NOT NULL DEFAULT false,
  ADD COLUMN tricobot_doute_justifie boolean,
  ADD COLUMN tricobot_doute_pourquoi text NOT NULL DEFAULT '';
`,
  },
  {
    // « Relancer l'ennoblisseur » for the TIRELLE too (Vincent 2026-12-11, lot
    // MA109880: the dyer forgot to send it, our control could not start). What
    // the relance chased: its controls (every row so far) or the tirelle. The
    // cycle reads each against its own step (lib/cycle-ennoblissement.ts).
    name: '0125_relance_controle_motif',
    sql: `
ALTER TABLE relance_controle
  ADD COLUMN motif text NOT NULL DEFAULT 'controles' CHECK (motif IN ('controles', 'tirelle'));
`,
  },
  {
    // Agent « Achats divers » (Vincent 2026-12-14, lib/agents/achats/): the
    // online purchases followed from the mails of a mailbox (Isabelle's first).
    //   - achat_divers: one purchase (a merchant's order). Its state (statut,
    //     dates, carrier, tracking) is RECOMPUTED from its mails written
    //     (achats/etat.ts), never typed; `recu_le` is a person's « Reçu » when
    //     no delivery mail ever came. `boite`: the mailbox it was read in; a
    //     confidential mailbox's purchases are its readers' only.
    //   - achat_divers_mail: one mail Tricobot read = one POINT of the skill
    //     (claude_doc/agents_autonomie.md): what he read (`lecture`), his
    //     doubts, his decision (saisie / aide), the mode it was read in, and
    //     what the person answered in Gmail (« J'aurais bien fait ? » oui /
    //     non with why; an aide: applied or not, then « Ai-je bien fait de te
    //     demander ? »). `ecrit`: its reading is part of the purchase's state;
    //     `archive`: the mail left the inbox.
    name: '0126_achats_divers',
    sql: `
CREATE TABLE achat_divers (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boite text NOT NULL,
  marchand text NOT NULL,
  numero_commande text NOT NULL DEFAULT '',
  designation text NOT NULL DEFAULT '',
  montant numeric(12, 2),
  statut text NOT NULL DEFAULT 'commande' CHECK (statut IN ('commande', 'expedie', 'livraison', 'livre', 'annule')),
  commande_le date,
  expedie_le date,
  livraison_prevue date,
  livre_le date,
  annule_le date,
  transporteur text NOT NULL DEFAULT '',
  suivi text NOT NULL DEFAULT '',
  recu_le timestamptz,
  recu_par text,
  cree_le timestamptz NOT NULL DEFAULT now(),
  maj_le timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX achat_divers_commande ON achat_divers (boite, lower(marchand), numero_commande) WHERE numero_commande <> '';
CREATE TABLE achat_divers_mail (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idachat bigint REFERENCES achat_divers (id) ON DELETE SET NULL,
  boite text NOT NULL,
  message_id text NOT NULL,
  thread_id text NOT NULL DEFAULT '',
  mail_le timestamptz NOT NULL,
  sujet text NOT NULL DEFAULT '',
  agent_run text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  mode text NOT NULL CHECK (mode IN ('observation', 'supervise', 'autonome')),
  decision text NOT NULL CHECK (decision IN ('saisie', 'aide')),
  lecture jsonb NOT NULL,
  doutes jsonb NOT NULL DEFAULT '[]',
  statut text NOT NULL CHECK (statut IN ('observation', 'a_revoir', 'autonome', 'validee', 'corrigee', 'supprimee', 'resolue')),
  ecrit boolean NOT NULL DEFAULT false,
  archive boolean NOT NULL DEFAULT false,
  commentaire text,
  doute_justifie boolean,
  doute_commentaire text,
  revu_par_id bigint NOT NULL DEFAULT 0,
  revu_par text,
  revu_le timestamptz,
  cree_le timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boite, message_id)
);
CREATE INDEX achat_divers_mail_achat ON achat_divers_mail (idachat);
CREATE INDEX achat_divers_mail_attente ON achat_divers_mail (boite) WHERE statut = 'a_revoir';
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'achat_divers, achat_divers_mail')}
${grantApi('USAGE, SELECT', 'SEQUENCE achat_divers_id_seq, achat_divers_mail_id_seq')}
`,
  },
  {
    // The tracking link of a shipment (Vincent 2026-12-14, feature num-suivi,
    // lib/expe-lien-suivi.ts): the customer reads in the espace client what
    // Expe knows of a shipment, with a link to the carrier's own tracking.
    // `expe_transporteur` = Expe's settings of a carrier (the legacy
    // `transporteur` row stays as it is, like expe_sous_traitant): its
    // `lien_suivi`, the address of its tracking page, typed once, where
    // « {numero} » stands for the shipment's number. `envoi.lien_suivi` = a
    // link pasted on ONE transport, which wins over the carrier's.
    name: '0127_expe_lien_suivi',
    sql: `
ALTER TABLE envoi ADD COLUMN lien_suivi text NOT NULL DEFAULT '';
CREATE TABLE expe_transporteur (
  idtransporteur bigint PRIMARY KEY,
  lien_suivi text NOT NULL DEFAULT '',
  modifie_le timestamptz NOT NULL DEFAULT now()
);
${grantApi('SELECT, INSERT, UPDATE', 'expe_transporteur')}
`,
  },
  {
    // Déstockage of a finished roll (Vincent 2026-12-21, lib/destockage.ts):
    // the discount, the reason and the sentence the client will read. The
    // rolls already flagged keep remise 0 = « remise à fixer ».
    name: '0128_destockage',
    sql: `
ALTER TABLE stock_fini
  ADD COLUMN destockage_remise smallint NOT NULL DEFAULT 0 CHECK (destockage_remise BETWEEN 0 AND 90),
  ADD COLUMN destockage_motif text NOT NULL DEFAULT ''
    CHECK (destockage_motif IN ('', 'fin_de_serie', 'surstock', 'defaut_aspect', 'hors_tolerance')),
  ADD COLUMN destockage_note text NOT NULL DEFAULT '';
`,
  },
  {
    // Tricobot's conversation (feature ia-general, 2026-12-22): one row per
    // question asked in ETM's Tricobot window, to see what it answers and what
    // it costs. `lectures` = the API addresses it read. Append-only by use:
    // the API only INSERTs and SELECTs it.
    name: '0129_tricobot_conversation',
    sql: `
CREATE TABLE tricobot_conversation (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  le timestamptz NOT NULL DEFAULT now(),
  idutilisateur bigint NOT NULL,
  ecran text NOT NULL DEFAULT '',
  question text NOT NULL,
  reponse text NOT NULL,
  lectures jsonb NOT NULL DEFAULT '[]',
  modele text NOT NULL DEFAULT '',
  jetons_entree integer NOT NULL DEFAULT 0,
  jetons_sortie integer NOT NULL DEFAULT 0,
  duree_ms integer NOT NULL DEFAULT 0,
  erreur text NOT NULL DEFAULT ''
);
CREATE INDEX tricobot_conversation_le ON tricobot_conversation (le);
${grantApi('SELECT, INSERT', 'tricobot_conversation')}
${grantApi('USAGE, SELECT', 'SEQUENCE tricobot_conversation_id_seq')}
`,
  },
  {
    // The mailboxes Tricobot's conversation reads for a person (Vincent
    // 2026-12-22: « dans l'espace admin utilisateur, je puisse décider les
    // boîtes mail que je connecte au Tricobot de l'utilisateur »). One row per
    // ticked mailbox; nothing by default, an admin too. Set in the console's
    // Utilisateurs, read by lib/tricobot-conversation/boites.ts.
    name: '0130_tricobot_boite',
    sql: `
CREATE TABLE tricobot_boite (
  idutilisateur bigint NOT NULL,
  boite text NOT NULL CHECK (boite = lower(boite) AND boite LIKE '%@%'),
  coche_le timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (idutilisateur, boite)
);
${grantApi('SELECT, INSERT, DELETE', 'tricobot_boite')}
`,
  },
  {
    // The drafts the Tricobot chatbot wrote in a mailbox, for whom: the only
    // ones it may rewrite, and only while nobody touched them in Gmail (Gmail
    // renews message_id at every save). Never a subject, an address nor a
    // text. lib/tricobot-conversation/brouillons.ts.
    name: '0131_tricobot_brouillon',
    sql: `
CREATE TABLE tricobot_brouillon (
  boite text NOT NULL,
  brouillon_id text NOT NULL,
  message_id text NOT NULL,
  idutilisateur bigint NOT NULL,
  cree_le timestamptz NOT NULL DEFAULT now(),
  modifie_le timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boite, brouillon_id)
);
${grantApi('SELECT, INSERT, UPDATE', 'tricobot_brouillon')}
`,
  },
  {
    // The Tricobot chatbot's history (Vincent 2026-12-22): conversations a
    // person reopens and goes on with, and what it remembers of them. Private
    // to the person, erased one year after the last message.
    // `documents` = the NAMES of the documents given, never their content;
    // `brouillons` = the drafts the answer wrote. A mail's own text is never
    // here. lib/tricobot-conversation/historique.ts.
    name: '0132_tricobot_historique',
    sql: `
CREATE TABLE tricobot_fil (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idutilisateur bigint NOT NULL,
  titre text NOT NULL,
  cree_le timestamptz NOT NULL DEFAULT now(),
  modifie_le timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tricobot_fil_personne ON tricobot_fil (idutilisateur, modifie_le DESC);
CREATE TABLE tricobot_fil_message (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfil bigint NOT NULL REFERENCES tricobot_fil ON DELETE CASCADE,
  le timestamptz NOT NULL DEFAULT now(),
  role text NOT NULL CHECK (role IN ('personne', 'tricobot')),
  texte text NOT NULL,
  documents jsonb NOT NULL DEFAULT '[]',
  brouillons jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX tricobot_fil_message_fil ON tricobot_fil_message (idfil, id);
CREATE TABLE tricobot_souvenir (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idutilisateur bigint NOT NULL,
  texte text NOT NULL,
  cree_le timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tricobot_souvenir_personne ON tricobot_souvenir (idutilisateur);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'tricobot_fil')}
${grantApi('SELECT, INSERT, DELETE', 'tricobot_fil_message, tricobot_souvenir')}
${grantApi('USAGE, SELECT', 'SEQUENCE tricobot_fil_id_seq, tricobot_fil_message_id_seq, tricobot_souvenir_id_seq')}
`,
  },
  {
    // « Teinture à grouper » (feature mutualisation-cmd, Vincent 2026-12-22,
    // lib/teinture-groupee.ts): the clients invited by mail to join a line's
    // dyeing. Append-only.
    name: '0134_teinture_groupee',
    sql: `
CREATE TABLE teinture_groupee (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  le timestamptz NOT NULL DEFAULT now(),
  idligne_commande_client bigint NOT NULL,
  idclient bigint NOT NULL CHECK (idclient > 0),
  reponse_le date NOT NULL,
  adresses text NOT NULL DEFAULT '',
  par_id bigint NOT NULL DEFAULT 0,
  par text
);
CREATE INDEX teinture_groupee_ligne ON teinture_groupee (idligne_commande_client);
CREATE INDEX teinture_groupee_client ON teinture_groupee (idclient, le);
${grantApi('SELECT, INSERT', 'teinture_groupee')}
${grantApi('USAGE, SELECT', 'SEQUENCE teinture_groupee_id_seq')}
`,
  },
  {
    // Inventaire › Escrime (Vincent 2026-12-22): MFProd's stock is a fifth état
    // and a fourth document of the yearly inventory (lib/inventaire-escrime.ts).
    // Its quantities are pieces: `unite` says which, NULL = kg. type_doc 35 as
    // 34 before it: a plain INSERT, the migration FAILS if the id is taken.
    name: '0136_inventaire_escrime',
    sql: `
ALTER TABLE inventaire_arrete_etat DROP CONSTRAINT inventaire_arrete_etat_type_check,
  ADD CONSTRAINT inventaire_arrete_etat_type_check CHECK (type IN ('fil', 'tm_dispo', 'tm_en_cours', 'fini', 'escrime'));
ALTER TABLE inventaire_arrete_ligne DROP CONSTRAINT inventaire_arrete_ligne_type_check,
  ADD CONSTRAINT inventaire_arrete_ligne_type_check CHECK (type IN ('fil', 'tm_dispo', 'tm_en_cours', 'fini', 'escrime')),
  ADD COLUMN unite text CHECK (unite IN ('piste', 'rouleau', 'pièce'));
ALTER TABLE inventaire_arrete_document DROP CONSTRAINT inventaire_arrete_document_doc_check,
  ADD CONSTRAINT inventaire_arrete_document_doc_check CHECK (doc IN ('fil', 'tm', 'fini', 'escrime'));
ALTER TABLE inventaire_verification DROP CONSTRAINT inventaire_verification_objet_check,
  ADD CONSTRAINT inventaire_verification_objet_check
    CHECK (objet IN ('fil', 'ecru', 'fini', 'mf_piste', 'mf_rouleau', 'mf_achat', 'mf_article'));
INSERT INTO type_doc (idtype_doc, nom) VALUES (35, 'inventaire escrime');
SELECT setval(pg_get_serial_sequence('type_doc', 'idtype_doc'), (SELECT max(idtype_doc) FROM type_doc));
`,
  },
  {
    // Console › Comptabilité › Factures reçues (Vincent 2026-12-22): the
    // invoices a company receives, typed by hand (an agent later), one day
    // exported to Sage. lib/factures-recues.ts. A row may start empty, with
    // its document alone. Amounts are always positive: `type` = 'avoir' says
    // the sense. `lignes`: designation, quantite, prix_unitaire, montant_ht,
    // tva (a code of TVA), compte (a Sage charge account of the company).
    // Nothing is erased: `supprime_le`.
    name: '0133_facture_recue',
    sql: `
CREATE TABLE facture_recue (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  societe smallint NOT NULL CHECK (societe IN (1, 2)),
  type text NOT NULL DEFAULT 'facture' CHECK (type IN ('facture', 'avoir', 'acompte', 'recu')),
  numero text NOT NULL DEFAULT '',
  date_facture date,
  date_echeance date,
  date_livraison date,
  numero_commande text NOT NULL DEFAULT '',
  nature text NOT NULL DEFAULT '' CHECK (nature IN ('', 'biens', 'services', 'mixte')),
  devise text NOT NULL DEFAULT 'EUR' CHECK (devise ~ '^[A-Z]{3}$'),
  fournisseur_nom text NOT NULL DEFAULT '',
  fournisseur_adresse text NOT NULL DEFAULT '',
  fournisseur_siren text NOT NULL DEFAULT '',
  fournisseur_tva text NOT NULL DEFAULT '',
  compte_fournisseur text NOT NULL DEFAULT '',
  lignes jsonb NOT NULL DEFAULT '[]',
  total_ht numeric(12,2),
  total_tva numeric(12,2),
  total_ttc numeric(12,2),
  deja_paye numeric(12,2),
  mode_paiement text NOT NULL DEFAULT '' CHECK (mode_paiement IN ('', 'virement', 'prelevement', 'carte', 'cheque', 'lcr', 'especes', 'autre')),
  conditions_paiement text NOT NULL DEFAULT '',
  iban text NOT NULL DEFAULT '',
  tva_debits boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par bigint NOT NULL,
  cree_par_nom text NOT NULL DEFAULT '',
  modifie_le timestamptz,
  modifie_par bigint,
  modifie_par_nom text,
  supprime_le timestamptz,
  supprime_par bigint
);
CREATE INDEX facture_recue_societe ON facture_recue (societe, date_facture DESC) WHERE supprime_le IS NULL;
CREATE TABLE facture_recue_document (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  idfacture bigint NOT NULL REFERENCES facture_recue,
  nom text NOT NULL,
  type text NOT NULL,
  taille integer NOT NULL,
  sha256 text NOT NULL,
  fichier bytea NOT NULL,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par bigint NOT NULL,
  supprime_le timestamptz,
  supprime_par bigint
);
CREATE INDEX facture_recue_document_facture ON facture_recue_document (idfacture) WHERE supprime_le IS NULL;
CREATE INDEX facture_recue_document_sha ON facture_recue_document (sha256) WHERE supprime_le IS NULL;
${grantApi('SELECT, INSERT, UPDATE', 'facture_recue, facture_recue_document')}
${grantApi('USAGE, SELECT', 'SEQUENCE facture_recue_id_seq, facture_recue_document_id_seq')}
`,
  },
  {
    // Tricobot reads the invoice dropped (agent « Lecture factures »,
    // lib/agents/lecture-factures/). '' = never read. `lecture`: {run, motif,
    // remarques, corrections, commentaire, valide_par, valide_le}; `lecture_le`
    // = when the reading started (one still « en_cours » after 5 min is lost).
    name: '0135_facture_recue_lecture',
    sql: `
ALTER TABLE facture_recue
  ADD COLUMN lecture_statut text NOT NULL DEFAULT '' CHECK (lecture_statut IN ('', 'en_cours', 'echec', 'a_verifier', 'validee')),
  ADD COLUMN lecture_le timestamptz,
  ADD COLUMN lecture jsonb NOT NULL DEFAULT '{}';
`,
  },
  {
    // The XImport files of the invoices received (lib/factures-recues-export.ts).
    // Waiting = neither confirmé nor annulé: one at a time per company. An
    // invoice is « Terminée » when its file is confirmed as loaded into Sage.
    // The file itself is kept: what was loaded can be read again.
    name: '0137_facture_recue_export',
    sql: `
CREATE TABLE facture_recue_export (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  societe smallint NOT NULL CHECK (societe IN (1, 2)),
  contenu text NOT NULL,
  nombre integer NOT NULL,
  total numeric(14,2) NOT NULL,
  cree_le timestamptz NOT NULL DEFAULT now(),
  cree_par bigint NOT NULL,
  cree_par_nom text NOT NULL DEFAULT '',
  confirme_le timestamptz,
  confirme_par bigint,
  confirme_par_nom text,
  annule_le timestamptz,
  annule_par bigint
);
CREATE UNIQUE INDEX facture_recue_export_en_attente ON facture_recue_export (societe) WHERE confirme_le IS NULL AND annule_le IS NULL;
ALTER TABLE facture_recue ADD COLUMN idexport bigint REFERENCES facture_recue_export;
CREATE INDEX facture_recue_idexport ON facture_recue (idexport) WHERE idexport IS NOT NULL;
${grantApi('SELECT, INSERT, UPDATE', 'facture_recue_export')}
${grantApi('USAGE, SELECT', 'SEQUENCE facture_recue_export_id_seq')}
`,
  },
  {
    // The accounting entries read from Sage 50 by apps/sage-lecteur (2026-12-24).
    // A reading replaces every entry of its dossier: num_unic is no lasting reference.
    name: '0138_sage_ecritures',
    sql: `
CREATE TABLE sage_dossier (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nom text NOT NULL UNIQUE,
  societe smallint UNIQUE CHECK (societe IN (1, 2)),
  lu_le timestamptz
);
CREATE TABLE sage_ecriture (
  iddossier bigint NOT NULL REFERENCES sage_dossier,
  num_unic bigint NOT NULL,
  num_mouvement bigint NOT NULL,
  num_ligne int NOT NULL,
  date_ecriture date NOT NULL,
  journal text NOT NULL DEFAULT '',
  compte text NOT NULL,
  libelle text NOT NULL DEFAULT '',
  piece text NOT NULL DEFAULT '',
  debit numeric(14,2) NOT NULL DEFAULT 0,
  credit numeric(14,2) NOT NULL DEFAULT 0,
  echeance date,
  lettrage text NOT NULL DEFAULT '',
  date_lettrage date,
  analytique text NOT NULL DEFAULT '',
  statut text NOT NULL DEFAULT '',
  PRIMARY KEY (iddossier, num_unic)
);
CREATE INDEX sage_ecriture_compte ON sage_ecriture (iddossier, compte, date_ecriture);
${grantApi('SELECT, INSERT, UPDATE', 'sage_dossier')}
${grantApi('SELECT, INSERT, DELETE', 'sage_ecriture')}
${grantApi('USAGE, SELECT', 'SEQUENCE sage_dossier_id_seq')}
`,
  },
  {
    // What the last reading looked like, so an unchanged folder is not sent again.
    name: '0139_sage_dossier_empreinte',
    sql: `ALTER TABLE sage_dossier ADD COLUMN empreinte text;`,
  },
  {
    // The documents of Sage Business Docs. A file is kept once, whatever links to
    // it, and never dropped; the list of a folder's documents is replaced whole.
    // num_mouvement null = in Sage's « bannette », not entered yet.
    name: '0140_sage_document',
    sql: `
CREATE TABLE sage_fichier (
  empreinte text PRIMARY KEY,
  contenu bytea NOT NULL,
  recu_le timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sage_document (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  iddossier bigint NOT NULL REFERENCES sage_dossier,
  empreinte text NOT NULL REFERENCES sage_fichier,
  nom text NOT NULL,
  depose_le date,
  num_mouvement bigint
);
CREATE INDEX sage_document_mouvement ON sage_document (iddossier, num_mouvement);
ALTER TABLE sage_dossier ADD COLUMN documents_lus_le timestamptz;
${grantApi('SELECT, INSERT', 'sage_fichier')}
${grantApi('SELECT, INSERT, DELETE', 'sage_document')}
${grantApi('USAGE, SELECT', 'SEQUENCE sage_document_id_seq')}
`,
  },
  {
    // The factory's own closures (Vincent 2026-12-29): ONE calendar for the
    // building (ETS Malterre, Tricotage Malterre, Expéditions), entered in the
    // Console Administration › Usine. Same shape as a partner's (fermeture_sst).
    name: '0141_fermeture_usine',
    sql: `
CREATE TABLE fermeture_usine (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  du date NOT NULL,
  au date NOT NULL CHECK (au >= du),
  motif text,
  saisi_le timestamptz NOT NULL DEFAULT now(),
  saisi_par text
);
CREATE INDEX fermeture_usine_au ON fermeture_usine (au);
${grantApi('SELECT, INSERT, UPDATE, DELETE', 'fermeture_usine')}
${grantApi('USAGE, SELECT', 'SEQUENCE fermeture_usine_id_seq')}
`,
  },
]

export interface MigrationStatus {
  applied: string[]
  pending: string[]
  /** Applied in the database but absent from MIGRATIONS — a renamed or deleted entry. */
  unknown: string[]
}

async function ensureTable(s: Sql): Promise<void> {
  await s`CREATE TABLE IF NOT EXISTS schema_migration (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`
}

/** Read-only: works with the API role too (which may not CREATE, even
 *  « IF NOT EXISTS » — PostgreSQL checks the right before the existence). */
export async function migrationStatus(s: Sql, list: Migration[] = MIGRATIONS): Promise<MigrationStatus> {
  const [{ existe }] = await s<{ existe: boolean }[]>`SELECT to_regclass('schema_migration') IS NOT NULL AS existe`
  const rows = existe ? await s<{ name: string }[]>`SELECT name FROM schema_migration` : []
  const done = new Set(rows.map((r) => r.name))
  const known = new Set(list.map((m) => m.name))
  return {
    applied: list.filter((m) => done.has(m.name)).map((m) => m.name),
    pending: list.filter((m) => !done.has(m.name)).map((m) => m.name),
    unknown: [...done].filter((n) => !known.has(n)),
  }
}

/** Applies every pending migration, each in its own transaction. Returns the names applied. */
export async function applyMigrations(s: Sql, list: Migration[] = MIGRATIONS): Promise<string[]> {
  const names = list.map((m) => m.name)
  if (new Set(names).size !== names.length) throw new Error('mps-schema: duplicate migration name')
  await ensureTable(s)
  const applied: string[] = []
  for (const m of list) {
    const done = await s.begin(async (t) => {
      const tx = t as unknown as Sql // postgres.js typing: TransactionSql loses its call signatures
      await tx`LOCK TABLE schema_migration IN EXCLUSIVE MODE`
      const [row] = await tx`SELECT 1 FROM schema_migration WHERE name = ${m.name}`
      if (row) return false
      await tx.unsafe(m.sql)
      await tx`INSERT INTO schema_migration (name) VALUES (${m.name})`
      return true
    })
    if (done) applied.push(m.name)
  }
  return applied
}
