// RH data: employees, their documents, their arrêts de travail, their Suivi,
// their workload versions, the RH codes and a journal.
//
// Stored in PostgreSQL, database `rh` (dev twin `rh_dev`), role `rh_api` —
// windev_migration docs/plan.md D9: data WinDev never had is born in
// PostgreSQL, in its own database. Its own database rather than a table in
// `espace_client` because it is personal data (birthdays, photos) that only two
// people may read. Linked to `mps` by two ids only: `idutilisateur` (the ERP
// account) and `idbonnetier` (the workshop's bonnetier, whose photo the fiche
// then decides: lib/rh-bonnetier.ts).
// Without RH_PG_URL the feature is off: the routes answer 503.

import postgres from 'postgres'
import type { TacheCharge, VersionCharge } from './rh-charge.js'
import { hashEvenement, sha256, type EvenementScelle, type MaillonChaine } from './rh-suivi.js'
import { aujourdhuiParis, estArchive } from './rh-depart.js'
import { categorieDocument, refusAjoutDocument, type CategorieDocument, type RefusDocument } from './rh-documents.js'
import { refusArret, refusProlongation, type NatureArret, type PeriodeArret, type RefusArret } from './rh-arrets.js'

type Sql = ReturnType<typeof postgres>

let sql: Sql | null = null
let ready: Promise<void> | null = null

export class RhIndisponible extends Error {
  constructor() { super('rh: RH_PG_URL not set') }
}

// Append-only: never edit a shipped migration, add the next.
/** Exported for the dev scripts only. */
export const MIGRATIONS: string[] = [
  `CREATE TABLE employe (
     id              serial PRIMARY KEY,
     prenom          text NOT NULL,
     nom             text NOT NULL DEFAULT '',
     poste           text NOT NULL DEFAULT '',
     email           text NOT NULL DEFAULT '',
     date_embauche   date,
     date_naissance  date,
     idutilisateur   integer,
     heures_contrat  numeric(5,2) NOT NULL DEFAULT 35,
     photo           bytea,
     photo_maj       timestamptz,
     cree_le         timestamptz NOT NULL DEFAULT now(),
     modifie_le      timestamptz NOT NULL DEFAULT now(),
     modifie_par     text NOT NULL
   );
   CREATE TABLE charge_version (
     id           serial PRIMARY KEY,
     idemploye    integer NOT NULL REFERENCES employe (id) ON DELETE CASCADE,
     date_releve  date NOT NULL,
     note         text NOT NULL DEFAULT '',
     cree_le      timestamptz NOT NULL DEFAULT now(),
     cree_par     text NOT NULL,
     UNIQUE (idemploye, date_releve)
   );
   CREATE TABLE charge_tache (
     id                 serial PRIMARY KEY,
     idversion          integer NOT NULL REFERENCES charge_version (id) ON DELETE CASCADE,
     ordre              integer NOT NULL,
     nom                text NOT NULL,
     description        text NOT NULL DEFAULT '',
     methode            text NOT NULL DEFAULT '',
     heures             numeric(6,2) NOT NULL DEFAULT 0,
     automatisable      text NOT NULL DEFAULT 'inconnu',
     automatise         boolean NOT NULL DEFAULT false,
     categorie          text NOT NULL DEFAULT 'tache',
     indicateur         text,
     minutes_par_unite  numeric(8,2)
   );
   CREATE INDEX charge_tache_version ON charge_tache (idversion);
   CREATE TABLE code_acces (
     personne    text PRIMARY KEY,
     hash        text NOT NULL,
     sel         text NOT NULL,
     modifie_le  timestamptz NOT NULL DEFAULT now()
   );
   CREATE TABLE journal (
     id        bigserial PRIMARY KEY,
     le        timestamptz NOT NULL DEFAULT now(),
     personne  text NOT NULL,
     action    text NOT NULL,
     detail    text
   );`,
  // Slot 2 — estimated tasks: minutes × a typed weekly volume, with a free unit.
  // Applied to prod and rh_dev on 2026-09-28, before Suivi landed: keep it here.
  `ALTER TABLE charge_tache ADD COLUMN IF NOT EXISTS volume_saisi numeric(10,2);
   ALTER TABLE charge_tache ADD COLUMN IF NOT EXISTS unite text NOT NULL DEFAULT '';`,
  // Slot 3 — Suivi (lib/rh-suivi.ts): append-only evidence. The trigger refuses any
  // UPDATE or DELETE, whoever connects — a correction is a new entry. The FK to
  // employe is RESTRICT: an employee with a suivi cannot be deleted.
  // Idempotent on purpose: feat/rh-analysis took slot 2 (prod and rh_dev), and
  // rh_dev already holds these tables.
  `CREATE TABLE IF NOT EXISTS evenement (
     id               integer PRIMARY KEY,
     idemploye        integer NOT NULL REFERENCES employe (id) ON DELETE RESTRICT,
     date_evenement   date NOT NULL,
     type             text NOT NULL,
     titre            text NOT NULL,
     presents         text NOT NULL DEFAULT '',
     contenu          text NOT NULL,
     rectifie         integer REFERENCES evenement (id),
     cree_le          timestamptz NOT NULL,
     cree_par         text NOT NULL,
     hash             text NOT NULL,
     hash_precedent   text
   );
   CREATE SEQUENCE IF NOT EXISTS evenement_id_seq OWNED BY evenement.id;
   CREATE INDEX IF NOT EXISTS evenement_employe ON evenement (idemploye);
   CREATE TABLE IF NOT EXISTS evenement_piece (
     id            serial PRIMARY KEY,
     idevenement   integer NOT NULL REFERENCES evenement (id) ON DELETE RESTRICT,
     ordre         integer NOT NULL,
     nom           text NOT NULL,
     type_mime     text NOT NULL,
     taille        integer NOT NULL,
     sha256        text NOT NULL,
     contenu       bytea NOT NULL
   );
   CREATE INDEX IF NOT EXISTS evenement_piece_evenement ON evenement_piece (idevenement);
   CREATE OR REPLACE FUNCTION rh_ajout_seul() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     RAISE EXCEPTION 'rh: la table % est en ajout seul', TG_TABLE_NAME;
   END $$;
   CREATE OR REPLACE TRIGGER evenement_ajout_seul BEFORE UPDATE OR DELETE ON evenement
     FOR EACH ROW EXECUTE FUNCTION rh_ajout_seul();
   CREATE OR REPLACE TRIGGER evenement_piece_ajout_seul BEFORE UPDATE OR DELETE ON evenement_piece
     FOR EACH ROW EXECUTE FUNCTION rh_ajout_seul();`,
  // Slot 4 — the share of a task that can be automated, in % (null = not
  // assessed; lib/rh-charge.ts partAutomatisable() reads older rows from
  // `automatisable`). 2026-09-28.
  `ALTER TABLE charge_tache ADD COLUMN IF NOT EXISTS part_automatisable smallint
     CHECK (part_automatisable BETWEEN 0 AND 100);`,
  // Slot 5 — the company an employee belongs to (2026-12-03): RH lists ETM's
  // people and TRM's under two tabs. Most are TRM's, hence the default; the two
  // of ETM are set here by first name (Vincent's split) and any fiche is moved
  // from the screen afterwards (field « Société »).
  `ALTER TABLE employe ADD COLUMN IF NOT EXISTS societe text NOT NULL DEFAULT 'trm'
     CHECK (societe IN ('etm', 'trm'));
   UPDATE employe SET societe = 'etm'
     WHERE prenom ILIKE 'pierre%emmanuel%' OR prenom ILIKE 'la_ti_ia%';`,
  // Slot 6: the departure of an employee and the documents of a fiche
  // (2026-12-03). `date_depart` is the ONE source of truth of the archive
  // (lib/rh-depart.ts): no flag beside it. `employe_document` holds ordinary
  // documents (lib/rh-documents.ts): no append-only trigger, and they go with
  // the fiche (CASCADE, as the photo and the relevés do; a fiche with a Suivi
  // cannot be deleted anyway). Additive and idempotent: rh_dev is shared with
  // the API of master.
  `ALTER TABLE employe ADD COLUMN IF NOT EXISTS date_depart date;
   CREATE TABLE IF NOT EXISTS employe_document (
     id           serial PRIMARY KEY,
     idemploye    integer NOT NULL REFERENCES employe (id) ON DELETE CASCADE,
     libelle      text NOT NULL,
     nom_fichier  text NOT NULL,
     type_mime    text NOT NULL,
     taille       integer NOT NULL,
     sha256       text NOT NULL,
     contenu      bytea NOT NULL,
     ajoute_le    timestamptz NOT NULL DEFAULT now(),
     ajoute_par   text NOT NULL
   );
   CREATE INDEX IF NOT EXISTS employe_document_employe ON employe_document (idemploye);`,
  // Slot 7: the arrêts de travail of an employee (2026-12-04, lib/rh-arrets.ts).
  // No « motif » column, and there must never be one: an employer does not
  // hold a medical reason. The avis d'arrêt are ordinary documents of the fiche
  // attached by `employe_document.idarret`: deleting an arrêt keeps them on the
  // fiche (SET NULL), and arrêts go with a deleted fiche (CASCADE) as documents
  // do. That two arrêts of one employee never overlap is checked by the writers
  // under a lock on the employee's row (an exclusion constraint would need the
  // btree_gist extension, which the role cannot create). Additive and
  // idempotent: rh_dev is shared with the API of master.
  `CREATE TABLE IF NOT EXISTS arret (
     id           serial PRIMARY KEY,
     idemploye    integer NOT NULL REFERENCES employe (id) ON DELETE CASCADE,
     nature       text NOT NULL
       CHECK (nature IN ('maladie', 'accident_travail', 'maladie_professionnelle', 'maternite_paternite')),
     date_debut   date NOT NULL,
     date_fin     date NOT NULL,
     note         text NOT NULL DEFAULT '',
     cree_le      timestamptz NOT NULL DEFAULT now(),
     cree_par     text NOT NULL,
     modifie_le   timestamptz NOT NULL DEFAULT now(),
     modifie_par  text NOT NULL,
     CHECK (date_fin >= date_debut)
   );
   CREATE INDEX IF NOT EXISTS arret_employe ON arret (idemploye);
   ALTER TABLE employe_document ADD COLUMN IF NOT EXISTS idarret integer REFERENCES arret (id) ON DELETE SET NULL;
   CREATE INDEX IF NOT EXISTS employe_document_arret ON employe_document (idarret);`,
  // Slot 8: the individual interview campaigns (2026-12-04, lib/rh-entretiens.ts,
  // storage functions in lib/rh-entretiens-store.ts). A campaign belongs to a
  // company; a point belongs to the campaign (idparticipant NULL = the general
  // part) or to one participant (the personal part). A participant keeps, per
  // part, the id of the Suivi event that holds its signed scan: the scan itself
  // lives in the Suivi (append-only), never here. Additive and idempotent.
  `CREATE TABLE IF NOT EXISTS entretien (
     id           serial PRIMARY KEY,
     societe      text NOT NULL CHECK (societe IN ('etm', 'trm')),
     titre        text NOT NULL,
     type         text NOT NULL CHECK (type IN ('obligatoire', 'complementaire')),
     periode      text NOT NULL DEFAULT '',
     cree_le      timestamptz NOT NULL DEFAULT now(),
     cree_par     text NOT NULL,
     modifie_le   timestamptz NOT NULL DEFAULT now(),
     modifie_par  text NOT NULL
   );
   CREATE TABLE IF NOT EXISTS entretien_participant (
     id                     serial PRIMARY KEY,
     identretien            integer NOT NULL REFERENCES entretien (id) ON DELETE CASCADE,
     idemploye              integer NOT NULL REFERENCES employe (id) ON DELETE CASCADE,
     idevenement_general    integer REFERENCES evenement (id),
     idevenement_personnel  integer REFERENCES evenement (id),
     UNIQUE (identretien, idemploye)
   );
   CREATE INDEX IF NOT EXISTS entretien_participant_employe ON entretien_participant (idemploye);
   CREATE TABLE IF NOT EXISTS entretien_point (
     id             serial PRIMARY KEY,
     identretien    integer NOT NULL REFERENCES entretien (id) ON DELETE CASCADE,
     idparticipant  integer REFERENCES entretien_participant (id) ON DELETE CASCADE,
     ordre          integer NOT NULL,
     titre          text NOT NULL DEFAULT '',
     texte          text NOT NULL DEFAULT ''
   );
   CREATE INDEX IF NOT EXISTS entretien_point_entretien ON entretien_point (identretien);
   CREATE INDEX IF NOT EXISTS entretien_point_participant ON entretien_point (idparticipant);`,
  // Slot 9: what tells a contract from the other documents of a fiche
  // (2026-12-04, lib/rh-documents.ts `CategorieDocument`): contracts are loaded
  // and listed in the « Contrat » tab, the rest in « Documents ». Every row
  // from before, and every INSERT that names no category (an avis of an arrêt,
  // an API from before this slot), is an ordinary document. Additive and
  // idempotent.
  `ALTER TABLE employe_document ADD COLUMN IF NOT EXISTS categorie text NOT NULL DEFAULT 'autre'
     CHECK (categorie IN ('autre', 'contrat'));`,
  // Slot 10: the employee's contact details (2026-12-04, fiche « Identité »):
  // personal e-mail, one phone number, the home address, and who to call in an
  // emergency (the last two columns, `urgence_*`: droppable on their own). The
  // existing `email` is the professional one. Free text, all optional.
  // Additive and idempotent.
  `ALTER TABLE employe ADD COLUMN IF NOT EXISTS email_perso text NOT NULL DEFAULT '';
   ALTER TABLE employe ADD COLUMN IF NOT EXISTS telephone text NOT NULL DEFAULT '';
   ALTER TABLE employe ADD COLUMN IF NOT EXISTS adresse text NOT NULL DEFAULT '';
   ALTER TABLE employe ADD COLUMN IF NOT EXISTS code_postal text NOT NULL DEFAULT '';
   ALTER TABLE employe ADD COLUMN IF NOT EXISTS ville text NOT NULL DEFAULT '';
   ALTER TABLE employe ADD COLUMN IF NOT EXISTS urgence_nom text NOT NULL DEFAULT '';
   ALTER TABLE employe ADD COLUMN IF NOT EXISTS urgence_telephone text NOT NULL DEFAULT '';`,
  // Slot 11: the bonnetier a fiche is (2026-12-05, lib/rh-bonnetier.ts):
  // `mps.bonnetier.IDbonnetier`, NULL = none. Once linked, the fiche's photo is
  // the bonnetier's everywhere in the workshop (lib/bonnetier-photo.ts). One
  // fiche per bonnetier at most: the partial unique index is the last word,
  // the writers check first to name the fiche that holds it. No foreign key:
  // the bonnetier lives in another database. Additive and idempotent.
  `ALTER TABLE employe ADD COLUMN IF NOT EXISTS idbonnetier integer;
   CREATE UNIQUE INDEX IF NOT EXISTS employe_idbonnetier ON employe (idbonnetier)
     WHERE idbonnetier IS NOT NULL;`,
  // Slot 12: the annexes of an interview part (2026-12-08, lib/rh-entretiens.ts
  // `refusAnnexe`): files joined to the general part (idparticipant NULL, the
  // same for every participant) or to one participant's personal part. They
  // print with the part (appended to its PDF) and freeze with it like its
  // points. Bytes in PostgreSQL, as employe_document. They go with the
  // campaign or the participant (CASCADE). Additive and idempotent.
  `CREATE TABLE IF NOT EXISTS entretien_annexe (
     id             serial PRIMARY KEY,
     identretien    integer NOT NULL REFERENCES entretien (id) ON DELETE CASCADE,
     idparticipant  integer REFERENCES entretien_participant (id) ON DELETE CASCADE,
     ordre          integer NOT NULL,
     libelle        text NOT NULL,
     nom_fichier    text NOT NULL,
     type_mime      text NOT NULL,
     taille         integer NOT NULL,
     sha256         text NOT NULL,
     contenu        bytea NOT NULL,
     ajoute_le      timestamptz NOT NULL DEFAULT now(),
     ajoute_par     text NOT NULL
   );
   CREATE INDEX IF NOT EXISTS entretien_annexe_entretien ON entretien_annexe (identretien);
   CREATE INDEX IF NOT EXISTS entretien_annexe_participant ON entretien_annexe (idparticipant);`,
  // Slot 13: the ERP account a fiche is (2026-12-10, lib/rh-compte.ts): one
  // fiche per account at most, like the bonnetier (slot 11). Linked, the
  // fiche's photo is the account's everywhere (lib/compte-photo.ts). The
  // column is the fiche's own since slot 1. Idempotent.
  `CREATE UNIQUE INDEX IF NOT EXISTS employe_idutilisateur ON employe (idutilisateur)
     WHERE idutilisateur IS NOT NULL;`,
]

function db(): Sql {
  const url = process.env.RH_PG_URL
  if (!url) throw new RhIndisponible()
  sql ??= postgres(url, {
    max: 3,
    idle_timeout: 60,
    connect_timeout: 10,
    onnotice: () => {},
    connection: { application_name: 'mps-api rh' },
  })
  return sql
}

async function migrate(s: Sql): Promise<void> {
  await s`CREATE TABLE IF NOT EXISTS schema_version (version integer NOT NULL)`
  await s.begin(async (t) => {
    const tx = t as unknown as Sql // postgres.js typing: TransactionSql loses its call signatures
    await tx`LOCK TABLE schema_version IN EXCLUSIVE MODE`
    const [row] = await tx<{ version: number }[]>`SELECT version FROM schema_version`
    let v = row ? Number(row.version) : 0
    if (!row) await tx`INSERT INTO schema_version (version) VALUES (0)`
    for (; v < MIGRATIONS.length; v++) {
      await tx.unsafe(MIGRATIONS[v])
      await tx`UPDATE schema_version SET version = ${v + 1}`
    }
  })
}

/** The connection, schema up to date. Throws RhIndisponible when not configured.
 *  Exported for the storage files that sit beside this one (rh-entretiens-store.ts). */
export async function conn(): Promise<Sql> {
  const s = db()
  ready ??= migrate(s).catch((err) => { ready = null; throw err })
  await ready
  return s
}

export function rhConfigure(): boolean {
  return !!process.env.RH_PG_URL
}

export async function fermerRh(): Promise<void> {
  if (sql) await sql.end({ timeout: 5 })
  sql = null
  ready = null
}

// ── Journal ──────────────────────────────────────────────

export async function journaliser(personne: string, action: string, detail?: string): Promise<void> {
  const s = await conn()
  await s`INSERT INTO journal (personne, action, detail) VALUES (${personne}, ${action}, ${detail ?? null})`
}

// ── Employees ────────────────────────────────────────────

/** The company an employee belongs to: ETS Malterre or Tricotage Malterre. */
export type SocieteRh = 'etm' | 'trm'
export const SOCIETES_RH = ['etm', 'trm'] as const

export interface Employe {
  id: number
  prenom: string
  nom: string
  societe: SocieteRh
  poste: string
  email: string
  /** YYYY-MM-DD or null */
  dateEmbauche: string | null
  dateNaissance: string | null
  /** YYYY-MM-DD or null: the day the employee left, or will leave. */
  dateDepart: string | null
  /** Left already: `dateDepart` is today or earlier in Paris (lib/rh-depart.ts).
   *  Computed at read time, never stored. */
  archive: boolean
  /** The arrêt de travail that covers today in Paris (lib/rh-arrets.ts), with
   *  its planned end; null when there is none, and for someone who left.
   *  Computed at read time, never stored. */
  arretEnCours: { id: number; dateFin: string } | null
  /** The ERP account (`mps.utilisateur`) this fiche is, or null. Linked, the
   *  fiche's photo is the account's everywhere (lib/rh-compte.ts). */
  idutilisateur: number | null
  /** `mps.bonnetier.IDbonnetier` of the bonnetier this fiche is, or null. Linked,
   *  the fiche's photo is the one of the workshop (lib/rh-bonnetier.ts). */
  idbonnetier: number | null
  heuresContrat: number
  /** ISO timestamp of the photo, null = no photo (also the cache-buster). */
  photoMaj: string | null
  /** Personal contact details: on ONE fiche read (`lireEmploye`), never in the
   *  list, which stays on the names. */
  coordonnees?: CoordonneesEmploye
}

/** The fiche's « Coordonnées » and « Personne à prévenir ». `email` (the
 *  professional one) is the fiche's own, older field. Free text, '' = empty. */
export interface CoordonneesEmploye {
  emailPerso: string
  telephone: string
  adresse: string
  codePostal: string
  ville: string
  urgenceNom: string
  urgenceTelephone: string
}

interface EmployeRow {
  id: number
  prenom: string
  nom: string
  societe: SocieteRh
  poste: string
  email: string
  date_embauche: string | null
  date_naissance: string | null
  date_depart: string | null
  idutilisateur: number | null
  idbonnetier: number | null
  heures_contrat: string
  photo_maj: Date | null
  arret_id: number | null
  arret_fin: string | null
  // Only when the fiche itself is read (COLONNES_COORDONNEES).
  email_perso?: string
  telephone?: string
  adresse?: string
  code_postal?: string
  ville?: string
  urgence_nom?: string
  urgence_telephone?: string
}

function versEmploye(r: EmployeRow, aujourdhui: string): Employe {
  const archive = estArchive(r.date_depart, aujourdhui)
  return {
    id: r.id,
    prenom: r.prenom,
    nom: r.nom,
    societe: r.societe,
    poste: r.poste,
    email: r.email,
    dateEmbauche: r.date_embauche,
    dateNaissance: r.date_naissance,
    dateDepart: r.date_depart,
    archive,
    arretEnCours: !archive && r.arret_id && r.arret_fin ? { id: r.arret_id, dateFin: r.arret_fin } : null,
    idutilisateur: r.idutilisateur,
    idbonnetier: r.idbonnetier,
    heuresContrat: Number(r.heures_contrat),
    photoMaj: r.photo_maj ? r.photo_maj.toISOString() : null,
    ...(r.email_perso === undefined ? {} : {
      coordonnees: {
        emailPerso: r.email_perso,
        telephone: r.telephone ?? '',
        adresse: r.adresse ?? '',
        codePostal: r.code_postal ?? '',
        ville: r.ville ?? '',
        urgenceNom: r.urgence_nom ?? '',
        urgenceTelephone: r.urgence_telephone ?? '',
      },
    }),
  }
}

// Dates come back as text (to_char) so no timezone ever shifts a birthday.
const COLONNES_EMPLOYE = `id, prenom, nom, societe, poste, email,
  to_char(date_embauche, 'YYYY-MM-DD') AS date_embauche,
  to_char(date_naissance, 'YYYY-MM-DD') AS date_naissance,
  to_char(date_depart, 'YYYY-MM-DD') AS date_depart,
  idutilisateur, idbonnetier, heures_contrat, photo_maj`

// $1 = today in Paris. The arrêt that covers it: at most one, arrêts never
// overlap. The lateral exposes only names `employe` does not have.
const COLONNES_COORDONNEES = 'email_perso, telephone, adresse, code_postal, ville, urgence_nom, urgence_telephone'

const employesAvecArret = (colonnes: string) => `SELECT ${colonnes}, ac.arret_id, ac.arret_fin
  FROM employe
  LEFT JOIN LATERAL (
    SELECT a.id AS arret_id, to_char(a.date_fin, 'YYYY-MM-DD') AS arret_fin
    FROM arret a
    WHERE a.idemploye = employe.id AND a.date_debut <= $1::date AND a.date_fin >= $1::date
    ORDER BY a.date_debut DESC LIMIT 1
  ) ac ON true`
// The list: names, poste, dates. Never the personal contact details.
const EMPLOYES_AVEC_ARRET = employesAvecArret(COLONNES_EMPLOYE)
// One fiche: with its contact details.
const EMPLOYE_AVEC_COORDONNEES = employesAvecArret(`${COLONNES_EMPLOYE}, ${COLONNES_COORDONNEES}`)

export async function listerEmployes(): Promise<Employe[]> {
  const s = await conn()
  const aujourdhui = aujourdhuiParis()
  const rows = await s.unsafe<EmployeRow[]>(`${EMPLOYES_AVEC_ARRET} ORDER BY prenom, nom`, [aujourdhui])
  return rows.map((r) => versEmploye(r, aujourdhui))
}

/** The company of a fiche, or null when there is none: the RH lock reads it
 *  on every route under /employes/:id (lib/rh-acces.ts). */
export async function societeEmploye(id: number): Promise<SocieteRh | null> {
  const s = await conn()
  const [r] = await s<{ societe: SocieteRh }[]>`SELECT societe FROM employe WHERE id = ${id}`
  return r?.societe ?? null
}

export async function lireEmploye(id: number): Promise<Employe | null> {
  const s = await conn()
  const aujourdhui = aujourdhuiParis()
  const rows = await s.unsafe<EmployeRow[]>(`${EMPLOYE_AVEC_COORDONNEES} WHERE employe.id = $2`, [aujourdhui, id])
  return rows[0] ? versEmploye(rows[0], aujourdhui) : null
}

export async function creerEmploye(prenom: string, nom: string, societe: SocieteRh, par: string): Promise<number> {
  const s = await conn()
  const [row] = await s<{ id: number }[]>`
    INSERT INTO employe (prenom, nom, societe, modifie_par) VALUES (${prenom}, ${nom}, ${societe}, ${par}) RETURNING id`
  return row.id
}

export interface ChampsEmploye {
  prenom: string
  nom: string
  poste: string
  email: string
  dateEmbauche: string | null
  dateNaissance: string | null
  /** Omitted = the ERP account link is left as it is; null clears it. Back on
   *  the fiche (« Compte ») since 2026-12-10: the caller checks it first
   *  (lib/rh-compte-lien.ts). */
  idutilisateur?: number | null
  /** Omitted = the bonnetier link is left as it is; null clears it. The caller
   *  checks it first and follows it up (lib/rh-bonnetier-lien.ts). */
  idbonnetier?: number | null
  /** Omitted = the contract hours are left as they are (the fiche no longer
   *  shows nor sends them since 2026-12-04; the column is kept). */
  heuresContrat?: number
  /** Omitted = the employee stays in their company. */
  societe?: SocieteRh
  /** Omitted = the departure date is left as it is; null clears it. */
  dateDepart?: string | null
  /** Each omitted = left as it is; '' clears it. */
  emailPerso?: string
  telephone?: string
  adresse?: string
  codePostal?: string
  ville?: string
  urgenceNom?: string
  urgenceTelephone?: string
}

export async function modifierEmploye(id: number, c: ChampsEmploye, par: string): Promise<boolean> {
  const s = await conn()
  const r = await s`
    UPDATE employe SET
      prenom = ${c.prenom}, nom = ${c.nom}, poste = ${c.poste}, email = ${c.email},
      date_embauche = ${c.dateEmbauche}, date_naissance = ${c.dateNaissance},
      idutilisateur = ${c.idutilisateur === undefined ? s`idutilisateur` : c.idutilisateur},
      idbonnetier = ${c.idbonnetier === undefined ? s`idbonnetier` : c.idbonnetier},
      heures_contrat = COALESCE(${c.heuresContrat ?? null}, heures_contrat),
      societe = COALESCE(${c.societe ?? null}, societe),
      date_depart = ${c.dateDepart === undefined ? s`date_depart` : c.dateDepart},
      email_perso = COALESCE(${c.emailPerso ?? null}, email_perso),
      telephone = COALESCE(${c.telephone ?? null}, telephone),
      adresse = COALESCE(${c.adresse ?? null}, adresse),
      code_postal = COALESCE(${c.codePostal ?? null}, code_postal),
      ville = COALESCE(${c.ville ?? null}, ville),
      urgence_nom = COALESCE(${c.urgenceNom ?? null}, urgence_nom),
      urgence_telephone = COALESCE(${c.urgenceTelephone ?? null}, urgence_telephone),
      modifie_le = now(), modifie_par = ${par}
    WHERE id = ${id}`
  return r.count > 0
}

/** Write the poste alone (the one-shot scripts/rh-postes-atelier.ts). */
export async function ecrirePoste(id: number, poste: string, par: string): Promise<boolean> {
  const s = await conn()
  const r = await s`UPDATE employe SET poste = ${poste}, modifie_le = now(), modifie_par = ${par} WHERE id = ${id}`
  return r.count > 0
}

/** Write the departure date alone (« Archiver » / « Désarchiver »); null clears it. */
export async function ecrireDepart(id: number, dateDepart: string | null, par: string): Promise<boolean> {
  const s = await conn()
  const r = await s`
    UPDATE employe SET date_depart = ${dateDepart}, modifie_le = now(), modifie_par = ${par}
    WHERE id = ${id}`
  return r.count > 0
}

export async function supprimerEmploye(id: number): Promise<boolean> {
  const s = await conn()
  const r = await s`DELETE FROM employe WHERE id = ${id}`
  return r.count > 0
}

export async function lirePhoto(id: number): Promise<Buffer | null> {
  const s = await conn()
  const [row] = await s<{ photo: Buffer | null }[]>`SELECT photo FROM employe WHERE id = ${id}`
  return row?.photo && row.photo.length > 0 ? row.photo : null
}

export async function ecrirePhoto(id: number, jpeg: Buffer | null, par: string): Promise<string | null> {
  const s = await conn()
  const [row] = await s<{ photo_maj: Date | null }[]>`
    UPDATE employe SET photo = ${jpeg}, photo_maj = ${jpeg ? s`now()` : null},
      modifie_le = now(), modifie_par = ${par}
    WHERE id = ${id} RETURNING photo_maj`
  return row?.photo_maj ? row.photo_maj.toISOString() : null
}

/** A photo for a fiche that has none (a bonnetier's, adopted when the two are
 *  linked): never over a photo loaded in RH. False when the fiche has one. */
export async function ecrirePhotoSiAbsente(id: number, jpeg: Buffer, par: string): Promise<boolean> {
  const s = await conn()
  const r = await s`
    UPDATE employe SET photo = ${jpeg}, photo_maj = now(), modifie_le = now(), modifie_par = ${par}
    WHERE id = ${id} AND photo IS NULL`
  return r.count > 0
}

// ── The bonnetier a fiche is (lib/rh-bonnetier.ts) ──

export interface FicheBonnetier {
  idEmploye: number
  idBonnetier: number
  prenom: string
  nom: string
  /** null = the fiche has no photo. */
  photoMaj: Date | null
}

/** Every fiche linked to a bonnetier. Names and the photo's date, never its bytes. */
export async function listerFichesBonnetiers(): Promise<FicheBonnetier[]> {
  const s = await conn()
  const rows = await s<{ id: number; idbonnetier: number; prenom: string; nom: string; photo_maj: Date | null }[]>`
    SELECT id, idbonnetier, prenom, nom, photo_maj FROM employe WHERE idbonnetier IS NOT NULL`
  return rows.map((r) => ({ idEmploye: r.id, idBonnetier: r.idbonnetier, prenom: r.prenom, nom: r.nom, photoMaj: r.photo_maj }))
}

/** Write the link alone; null clears it. Throws on a bonnetier another fiche
 *  holds (`estLienDejaPris`). */
export async function ecrireLienBonnetier(id: number, idbonnetier: number | null, par: string): Promise<boolean> {
  const s = await conn()
  const r = await s`
    UPDATE employe SET idbonnetier = ${idbonnetier}, modifie_le = now(), modifie_par = ${par}
    WHERE id = ${id}`
  return r.count > 0
}

/** The unique index refused a second fiche for one bonnetier (two saves at once). */
export function estLienDejaPris(err: unknown): boolean {
  const e = err as { code?: string; constraint_name?: string } | null
  return e?.code === '23505' && e.constraint_name === 'employe_idbonnetier'
}

// ── The ERP account a fiche is (lib/rh-compte.ts) ──

export interface FicheCompte {
  idEmploye: number
  idUtilisateur: number
  prenom: string
  nom: string
  /** null = the fiche has no photo. */
  photoMaj: Date | null
}

/** Every fiche linked to an ERP account. Names and the photo's date, never its bytes. */
export async function listerFichesComptes(): Promise<FicheCompte[]> {
  const s = await conn()
  const rows = await s<{ id: number; idutilisateur: number; prenom: string; nom: string; photo_maj: Date | null }[]>`
    SELECT id, idutilisateur, prenom, nom, photo_maj FROM employe WHERE idutilisateur IS NOT NULL`
  return rows.map((r) => ({ idEmploye: r.id, idUtilisateur: r.idutilisateur, prenom: r.prenom, nom: r.nom, photoMaj: r.photo_maj }))
}

/** The unique index refused a second fiche for one account (two saves at once). */
export function estCompteDejaPris(err: unknown): boolean {
  const e = err as { code?: string; constraint_name?: string } | null
  return e?.code === '23505' && e.constraint_name === 'employe_idutilisateur'
}

// ── Documents (ordinary files of a fiche, lib/rh-documents.ts) ──

export interface DocumentRh {
  id: number
  libelle: string
  nomFichier: string
  typeMime: string
  taille: number
  sha256: string
  /** ISO timestamp */
  ajouteLe: string
  ajoutePar: string
  /** `contrat` = filed in the « Contrat » tab, `autre` = in « Documents ». */
  categorie: CategorieDocument
  /** The arrêt de travail this document is an avis of, or null. */
  arret: { id: number; dateDebut: string; dateFin: string } | null
}

interface DocumentRow {
  id: number
  libelle: string
  nom_fichier: string
  type_mime: string
  taille: number
  sha256: string
  ajoute_le: Date
  ajoute_par: string
  categorie?: string | null
  arret_id?: number | null
  arret_debut?: string | null
  arret_fin?: string | null
}

function versDocument(r: DocumentRow): DocumentRh {
  return {
    id: r.id,
    libelle: r.libelle,
    nomFichier: r.nom_fichier,
    typeMime: r.type_mime,
    taille: r.taille,
    sha256: r.sha256,
    ajouteLe: r.ajoute_le.toISOString(),
    ajoutePar: r.ajoute_par,
    categorie: categorieDocument(r.categorie),
    arret: r.arret_id && r.arret_debut && r.arret_fin
      ? { id: r.arret_id, dateDebut: r.arret_debut, dateFin: r.arret_fin }
      : null,
  }
}

// A document with the arrêt it is an avis of, if any. Never the bytes.
const DOCUMENTS_AVEC_ARRET = `SELECT d.id, d.libelle, d.nom_fichier, d.type_mime, d.taille, d.sha256, d.ajoute_le,
    d.ajoute_par, d.categorie, a.id AS arret_id, to_char(a.date_debut, 'YYYY-MM-DD') AS arret_debut,
    to_char(a.date_fin, 'YYYY-MM-DD') AS arret_fin
  FROM employe_document d LEFT JOIN arret a ON a.id = d.idarret`

/** A fiche's documents, newest first: its contracts, its other documents and
 *  the avis of its arrêts, each with its category. Never the bytes. */
export async function listerDocuments(idemploye: number): Promise<DocumentRh[]> {
  const s = await conn()
  const rows = await s.unsafe<DocumentRow[]>(
    `${DOCUMENTS_AVEC_ARRET} WHERE d.idemploye = $1 ORDER BY d.ajoute_le DESC, d.id DESC`,
    [idemploye],
  )
  return rows.map(versDocument)
}

export async function compterDocuments(idemploye: number): Promise<number> {
  const s = await conn()
  const [row] = await s<{ n: string }[]>`SELECT count(*) AS n FROM employe_document WHERE idemploye = ${idemploye}`
  return Number(row.n)
}

export async function ajouterDocument(
  idemploye: number,
  d: { libelle: string; nomFichier: string; typeMime: string; contenu: Buffer; categorie: CategorieDocument },
  par: string,
): Promise<DocumentRh> {
  const s = await conn()
  const [row] = await s<DocumentRow[]>`
    INSERT INTO employe_document (idemploye, libelle, nom_fichier, type_mime, taille, sha256, contenu, ajoute_par, categorie)
    VALUES (${idemploye}, ${d.libelle}, ${d.nomFichier}, ${d.typeMime}, ${d.contenu.length}, ${sha256(d.contenu)},
            ${d.contenu}, ${par}, ${d.categorie})
    RETURNING id, libelle, nom_fichier, type_mime, taille, sha256, ajoute_le, ajoute_par, categorie`
  return versDocument(row)
}

/** One document with its bytes. Scoped to the fiche: another employee's id is a miss. */
export async function lireDocument(
  idemploye: number,
  iddocument: number,
): Promise<{ nomFichier: string; typeMime: string; contenu: Buffer } | null> {
  const s = await conn()
  const [row] = await s<Array<{ nom_fichier: string; type_mime: string; contenu: Buffer }>>`
    SELECT nom_fichier, type_mime, contenu FROM employe_document
    WHERE id = ${iddocument} AND idemploye = ${idemploye}`
  return row ? { nomFichier: row.nom_fichier, typeMime: row.type_mime, contenu: row.contenu } : null
}

/** Where a document of the fiche is filed (its category, the arrêt it is an
 *  avis of), for the tab check of its routes. Null for another fiche's id. */
export async function rangementDocument(
  idemploye: number,
  iddocument: number,
): Promise<{ categorie: CategorieDocument; arret: number | null } | null> {
  const s = await conn()
  const [row] = await s<Array<{ categorie: string | null; idarret: number | null }>>`
    SELECT categorie, idarret FROM employe_document WHERE id = ${iddocument} AND idemploye = ${idemploye}`
  return row ? { categorie: categorieDocument(row.categorie), arret: row.idarret } : null
}

export async function renommerDocument(idemploye: number, iddocument: number, libelle: string): Promise<boolean> {
  const s = await conn()
  const r = await s`
    UPDATE employe_document SET libelle = ${libelle} WHERE id = ${iddocument} AND idemploye = ${idemploye}`
  return r.count > 0
}

export async function supprimerDocument(idemploye: number, iddocument: number): Promise<boolean> {
  const s = await conn()
  const r = await s`DELETE FROM employe_document WHERE id = ${iddocument} AND idemploye = ${idemploye}`
  return r.count > 0
}

// ── Arrêts de travail (lib/rh-arrets.ts) ─────────────────

export interface ArretRh extends PeriodeArret {
  id: number
  nature: NatureArret
  note: string
  /** ISO timestamps */
  creeLe: string
  creePar: string
  modifieLe: string
  modifiePar: string
  /** Its avis, oldest first: the initial one, then each prolongation's. */
  documents: DocumentRh[]
}

export interface ChampsArret extends PeriodeArret {
  nature: NatureArret
  note: string
}

/** An avis sent with the arrêt: stored as a document of the fiche. */
export interface AvisArret {
  libelle: string
  nomFichier: string
  typeMime: string
  contenu: Buffer
}

/** A write on an arrêt refused by a rule; the route turns the code into its answer. */
export class ArretRefuse extends Error {
  constructor(public readonly code: RefusArret | RefusDocument | 'introuvable') { super(`rh: arret ${code}`) }
}

interface ArretRow {
  id: number
  nature: NatureArret
  date_debut: string
  date_fin: string
  note: string
  cree_le: Date
  cree_par: string
  modifie_le: Date
  modifie_par: string
}

const COLONNES_ARRET = `id, nature, to_char(date_debut, 'YYYY-MM-DD') AS date_debut,
  to_char(date_fin, 'YYYY-MM-DD') AS date_fin, note, cree_le, cree_par, modifie_le, modifie_par`

/** An employee's arrêts with their avis, latest start first. */
export async function listerArrets(idemploye: number): Promise<ArretRh[]> {
  const s = await conn()
  const rows = await s.unsafe<ArretRow[]>(
    `SELECT ${COLONNES_ARRET} FROM arret WHERE idemploye = $1 ORDER BY date_debut DESC, id DESC`,
    [idemploye],
  )
  if (rows.length === 0) return []
  const docs = await s.unsafe<DocumentRow[]>(
    `${DOCUMENTS_AVEC_ARRET} WHERE d.idemploye = $1 AND d.idarret IS NOT NULL ORDER BY d.ajoute_le, d.id`,
    [idemploye],
  )
  const parArret = new Map<number, DocumentRh[]>()
  for (const d of docs) {
    const list = parArret.get(d.arret_id!) ?? []
    list.push(versDocument(d))
    parArret.set(d.arret_id!, list)
  }
  return rows.map((r) => ({
    id: r.id,
    nature: r.nature,
    dateDebut: r.date_debut,
    dateFin: r.date_fin,
    note: r.note,
    creeLe: r.cree_le.toISOString(),
    creePar: r.cree_par,
    modifieLe: r.modifie_le.toISOString(),
    modifiePar: r.modifie_par,
    documents: parArret.get(r.id) ?? [],
  }))
}

/** The arrêts touching [du, au] of every fiche linked to a bonnetier: the
 *  bonnetier and the dates, nothing else (Tricobot's planning reads them,
 *  never the nature nor the note). Dates YYYY-MM-DD, both included. */
export async function arretsDesBonnetiers(du: string, au: string): Promise<Array<{ IDbonnetier: number; du: string; au: string }>> {
  const s = await conn()
  const rows = await s<{ idbonnetier: number; du: string; au: string }[]>`
    SELECT e.idbonnetier, to_char(a.date_debut, 'YYYY-MM-DD') AS du, to_char(a.date_fin, 'YYYY-MM-DD') AS au
    FROM arret a JOIN employe e ON e.id = a.idemploye
    WHERE e.idbonnetier IS NOT NULL AND a.date_debut <= ${au}::text::date AND a.date_fin >= ${du}::text::date
    ORDER BY a.date_debut`
  return rows.map((r) => ({ IDbonnetier: r.idbonnetier, du: r.du, au: r.au }))
}

export async function compterArrets(idemploye: number): Promise<number> {
  const s = await conn()
  const [row] = await s<{ n: string }[]>`SELECT count(*) AS n FROM arret WHERE idemploye = ${idemploye}`
  return Number(row.n)
}

/** Every writer of an arrêt starts here: the lock on the employee's row
 *  serialises them, so two requests cannot both pass the overlap check. */
async function verrouillerEmploye(tx: Sql, idemploye: number): Promise<void> {
  const [row] = await tx<{ id: number }[]>`SELECT id FROM employe WHERE id = ${idemploye} FOR UPDATE`
  if (!row) throw new ArretRefuse('introuvable')
}

/** The employee's arrêts by id, the one being changed among them. */
async function periodesDe(tx: Sql, idemploye: number): Promise<Map<number, PeriodeArret & { nature: NatureArret }>> {
  const rows = await tx<Array<{ id: number; nature: NatureArret; date_debut: string; date_fin: string }>>`
    SELECT id, nature, to_char(date_debut, 'YYYY-MM-DD') AS date_debut, to_char(date_fin, 'YYYY-MM-DD') AS date_fin
    FROM arret WHERE idemploye = ${idemploye}`
  return new Map(rows.map((r) => [r.id, { nature: r.nature, dateDebut: r.date_debut, dateFin: r.date_fin }]))
}

/** Store an avis as a document of the fiche attached to the arrêt. It counts
 *  in the fiche's limit like any other document. */
async function attacherAvis(tx: Sql, idemploye: number, idarret: number, avis: AvisArret, par: string): Promise<{ id: number; sha256: string }> {
  const [{ n }] = await tx<{ n: string }[]>`SELECT count(*) AS n FROM employe_document WHERE idemploye = ${idemploye}`
  const refus = refusAjoutDocument(Number(n), avis.contenu.length)
  if (refus) throw new ArretRefuse(refus)
  const empreinte = sha256(avis.contenu)
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO employe_document (idemploye, idarret, libelle, nom_fichier, type_mime, taille, sha256, contenu, ajoute_par)
    VALUES (${idemploye}, ${idarret}, ${avis.libelle}, ${avis.nomFichier}, ${avis.typeMime}, ${avis.contenu.length},
            ${empreinte}, ${avis.contenu}, ${par})
    RETURNING id`
  return { id: row.id, sha256: empreinte }
}

/** A new arrêt and, in the same gesture, its avis. Nothing is stored when
 *  either is refused. */
export async function creerArret(idemploye: number, c: ChampsArret, avis: AvisArret | null, par: string): Promise<number> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    await verrouillerEmploye(tx, idemploye)
    const refus = refusArret(c, [...(await periodesDe(tx, idemploye)).values()])
    if (refus) throw new ArretRefuse(refus)
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO arret (idemploye, nature, date_debut, date_fin, note, cree_par, modifie_par)
      VALUES (${idemploye}, ${c.nature}, ${c.dateDebut}, ${c.dateFin}, ${c.note}, ${par}, ${par})
      RETURNING id`
    if (avis) await attacherAvis(tx, idemploye, row.id, avis, par)
    return row.id
  }) as Promise<number>
}

/** Correct an arrêt (a typo, an early return). Returns what it was, for the journal. */
export async function modifierArret(
  idemploye: number,
  idarret: number,
  c: ChampsArret,
  par: string,
): Promise<PeriodeArret & { nature: NatureArret }> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    await verrouillerEmploye(tx, idemploye)
    const periodes = await periodesDe(tx, idemploye)
    const avant = periodes.get(idarret)
    if (!avant) throw new ArretRefuse('introuvable')
    periodes.delete(idarret)
    const refus = refusArret(c, [...periodes.values()])
    if (refus) throw new ArretRefuse(refus)
    await tx`
      UPDATE arret SET nature = ${c.nature}, date_debut = ${c.dateDebut}, date_fin = ${c.dateFin}, note = ${c.note},
        modifie_le = now(), modifie_par = ${par}
      WHERE id = ${idarret} AND idemploye = ${idemploye}`
    return avant
  }) as Promise<PeriodeArret & { nature: NatureArret }>
}

/** Push the end of an arrêt and attach the new avis: the same row, never a
 *  second arrêt. Returns the end it had, for the journal. */
export async function prolongerArret(
  idemploye: number,
  idarret: number,
  nouvelleFin: string,
  avis: AvisArret | null,
  par: string,
): Promise<{ ancienneFin: string }> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    await verrouillerEmploye(tx, idemploye)
    const periodes = await periodesDe(tx, idemploye)
    const arret = periodes.get(idarret)
    if (!arret) throw new ArretRefuse('introuvable')
    periodes.delete(idarret)
    const refus = refusProlongation(arret, nouvelleFin, [...periodes.values()])
    if (refus) throw new ArretRefuse(refus)
    await tx`
      UPDATE arret SET date_fin = ${nouvelleFin}, modifie_le = now(), modifie_par = ${par}
      WHERE id = ${idarret} AND idemploye = ${idemploye}`
    if (avis) await attacherAvis(tx, idemploye, idarret, avis, par)
    return { ancienneFin: arret.dateFin }
  }) as Promise<{ ancienneFin: string }>
}

/** One more avis on an arrêt (the paper that came later). */
export async function joindreAvis(
  idemploye: number,
  idarret: number,
  avis: AvisArret,
  par: string,
): Promise<{ id: number; sha256: string }> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    await verrouillerEmploye(tx, idemploye)
    if (!(await periodesDe(tx, idemploye)).has(idarret)) throw new ArretRefuse('introuvable')
    return attacherAvis(tx, idemploye, idarret, avis, par)
  }) as Promise<{ id: number; sha256: string }>
}

/** Delete an arrêt. Its avis stay on the fiche as plain documents (SET NULL).
 *  Returns what it was and how many documents it leaves, or null. */
export async function supprimerArret(
  idemploye: number,
  idarret: number,
): Promise<(PeriodeArret & { documents: number }) | null> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    const [{ n }] = await tx<{ n: string }[]>`
      SELECT count(*) AS n FROM employe_document WHERE idarret = ${idarret} AND idemploye = ${idemploye}`
    const [row] = await tx<Array<{ date_debut: string; date_fin: string }>>`
      DELETE FROM arret WHERE id = ${idarret} AND idemploye = ${idemploye}
      RETURNING to_char(date_debut, 'YYYY-MM-DD') AS date_debut, to_char(date_fin, 'YYYY-MM-DD') AS date_fin`
    return row ? { dateDebut: row.date_debut, dateFin: row.date_fin, documents: Number(n) } : null
  }) as Promise<(PeriodeArret & { documents: number }) | null>
}

// ── Workload versions ────────────────────────────────────

export interface VersionResume {
  id: number
  dateReleve: string
  note: string
  creePar: string
}

interface TacheRow {
  idversion: number
  nom: string
  description: string
  methode: string
  heures: string
  automatisable: TacheCharge['automatisable']
  automatise: boolean
  categorie: TacheCharge['categorie']
  indicateur: string | null
  minutes_par_unite: string | null
  volume_saisi: string | null
  unite: string
  part_automatisable: number | null
}

export async function listerVersions(idemploye: number): Promise<VersionResume[]> {
  const s = await conn()
  const rows = await s<{ id: number; date_releve: string; note: string; cree_par: string }[]>`
    SELECT id, to_char(date_releve, 'YYYY-MM-DD') AS date_releve, note, cree_par
    FROM charge_version WHERE idemploye = ${idemploye} ORDER BY date_releve DESC`
  return rows.map((r) => ({ id: r.id, dateReleve: r.date_releve, note: r.note, creePar: r.cree_par }))
}

/** Every version of an employee with its tasks, oldest first. */
export async function versionsCompletes(idemploye: number): Promise<Array<VersionCharge & { note: string }>> {
  const s = await conn()
  const versions = await s<{ id: number; date_releve: string; note: string }[]>`
    SELECT id, to_char(date_releve, 'YYYY-MM-DD') AS date_releve, note
    FROM charge_version WHERE idemploye = ${idemploye} ORDER BY date_releve`
  if (versions.length === 0) return []
  const taches = await s<TacheRow[]>`
    SELECT idversion, nom, description, methode, heures, automatisable, automatise, categorie,
           indicateur, minutes_par_unite, volume_saisi, unite, part_automatisable
    FROM charge_tache WHERE idversion IN ${s(versions.map((v) => v.id))} ORDER BY idversion, ordre`
  const parVersion = new Map<number, TacheCharge[]>()
  for (const t of taches) {
    const list = parVersion.get(t.idversion) ?? []
    list.push({
      nom: t.nom,
      description: t.description,
      methode: t.methode,
      heures: Number(t.heures),
      automatisable: t.automatisable,
      automatise: t.automatise,
      categorie: t.categorie,
      indicateur: t.indicateur,
      minutesParUnite: t.minutes_par_unite == null ? null : Number(t.minutes_par_unite),
      volumeSaisi: t.volume_saisi == null ? null : Number(t.volume_saisi),
      unite: t.unite,
      partAutomatisable: t.part_automatisable == null ? null : Number(t.part_automatisable),
    })
    parVersion.set(t.idversion, list)
  }
  return versions.map((v) => ({ id: v.id, dateReleve: v.date_releve, note: v.note, taches: parVersion.get(v.id) ?? [] }))
}

/** Save a relevé: a new version, or the same date's version rewritten. */
export async function enregistrerVersion(
  idemploye: number,
  dateReleve: string,
  note: string,
  taches: TacheCharge[],
  par: string,
): Promise<number> {
  const s = await conn()
  return s.begin(async (t) => {
    const tx = t as unknown as Sql
    const [v] = await tx<{ id: number }[]>`
      INSERT INTO charge_version (idemploye, date_releve, note, cree_par)
      VALUES (${idemploye}, ${dateReleve}, ${note}, ${par})
      ON CONFLICT (idemploye, date_releve) DO UPDATE SET note = EXCLUDED.note, cree_par = EXCLUDED.cree_par, cree_le = now()
      RETURNING id`
    await tx`DELETE FROM charge_tache WHERE idversion = ${v.id}`
    let ordre = 0
    for (const x of taches) {
      await tx`
        INSERT INTO charge_tache (idversion, ordre, nom, description, methode, heures, automatisable,
                                  automatise, categorie, indicateur, minutes_par_unite, volume_saisi, unite,
                                  part_automatisable)
        VALUES (${v.id}, ${ordre++}, ${x.nom}, ${x.description}, ${x.methode}, ${x.heures}, ${x.automatisable},
                ${x.automatise}, ${x.categorie}, ${x.indicateur}, ${x.minutesParUnite}, ${x.volumeSaisi}, ${x.unite},
                ${x.partAutomatisable})`
    }
    return v.id
  }) as Promise<number>
}

export async function supprimerVersion(idemploye: number, idversion: number): Promise<boolean> {
  const s = await conn()
  const r = await s`DELETE FROM charge_version WHERE id = ${idversion} AND idemploye = ${idemploye}`
  return r.count > 0
}

// ── Suivi (append-only, lib/rh-suivi.ts) ─────────────────

export interface PieceJointe {
  id: number
  nom: string
  typeMime: string
  taille: number
  sha256: string
}

export interface Evenement extends Omit<EvenementScelle, 'pieces'> {
  hash: string
  pieces: PieceJointe[]
  /** Ids of the rectificatifs that point at this entry. */
  rectifiePar: number[]
}

export interface NouvelEvenement {
  dateEvenement: string
  type: string
  titre: string
  presents: string
  contenu: string
  rectifie: number | null
}

export interface NouvellePiece {
  nom: string
  typeMime: string
  contenu: Buffer
}

interface EvenementRow {
  id: number
  idemploye: number
  date_evenement: string
  type: string
  titre: string
  presents: string
  contenu: string
  rectifie: number | null
  cree_le: Date
  cree_par: string
  hash: string
  hash_precedent: string | null
}

const COLONNES_EVENEMENT = `id, idemploye, to_char(date_evenement, 'YYYY-MM-DD') AS date_evenement, type, titre,
  presents, contenu, rectifie, cree_le, cree_par, hash, hash_precedent`

function scelle(r: EvenementRow, pieces: Array<{ nom: string; sha256: string }>): EvenementScelle {
  return {
    id: r.id,
    idemploye: r.idemploye,
    dateEvenement: r.date_evenement,
    type: r.type,
    titre: r.titre,
    presents: r.presents,
    contenu: r.contenu,
    rectifie: r.rectifie,
    creeLe: r.cree_le.toISOString(),
    creePar: r.cree_par,
    pieces,
  }
}

async function piecesDe(s: Sql, ids: number[]): Promise<Map<number, PieceJointe[]>> {
  const map = new Map<number, PieceJointe[]>()
  if (ids.length === 0) return map
  const rows = await s<Array<{ id: number; idevenement: number; nom: string; type_mime: string; taille: number; sha256: string }>>`
    SELECT id, idevenement, nom, type_mime, taille, sha256 FROM evenement_piece
    WHERE idevenement IN ${s(ids)} ORDER BY idevenement, ordre`
  for (const r of rows) {
    const list = map.get(r.idevenement) ?? []
    list.push({ id: r.id, nom: r.nom, typeMime: r.type_mime, taille: r.taille, sha256: r.sha256 })
    map.set(r.idevenement, list)
  }
  return map
}

/** An employee's suivi, newest event first. */
export async function listerEvenements(idemploye: number): Promise<Evenement[]> {
  const s = await conn()
  const rows = await s.unsafe<EvenementRow[]>(
    `SELECT ${COLONNES_EVENEMENT} FROM evenement WHERE idemploye = $1 ORDER BY date_evenement DESC, id DESC`,
    [idemploye],
  )
  const pieces = await piecesDe(s, rows.map((r) => r.id))
  return rows.map((r) => {
    const p = pieces.get(r.id) ?? []
    return {
      ...scelle(r, p),
      hash: r.hash,
      pieces: p,
      rectifiePar: rows.filter((x) => x.rectifie === r.id).map((x) => x.id),
    }
  })
}

export async function compterEvenements(idemploye: number): Promise<number> {
  const s = await conn()
  const [row] = await s<{ n: string }[]>`SELECT count(*) AS n FROM evenement WHERE idemploye = ${idemploye}`
  return Number(row.n)
}

export class RectificatifInvalide extends Error {
  constructor() { super('rh: rectifie hors de ce dossier') }
}

/** Seal and store an entry with its attachments, in one transaction. The
 *  table lock serialises writers so the chain never forks. */
export async function ajouterEvenement(
  idemploye: number,
  e: NouvelEvenement,
  pieces: NouvellePiece[],
  par: string,
): Promise<{ id: number; hash: string }> {
  const s = await conn()
  return s.begin((t) => scellerEvenement(t as unknown as Sql, idemploye, e, pieces, par)) as Promise<{ id: number; hash: string }>
}

/** The Suivi's ONE writer, inside the caller's transaction: a writer that must
 *  seal an entry together with rows of its own (a signed interview,
 *  rh-entretiens-store.ts) calls it there, so both are stored or neither. */
export async function scellerEvenement(
  tx: Sql,
  idemploye: number,
  e: NouvelEvenement,
  pieces: NouvellePiece[],
  par: string,
): Promise<{ id: number; hash: string }> {
  await tx`LOCK TABLE evenement IN EXCLUSIVE MODE`
  if (e.rectifie !== null) {
    const [orig] = await tx<{ idemploye: number }[]>`SELECT idemploye FROM evenement WHERE id = ${e.rectifie}`
    if (!orig || orig.idemploye !== idemploye) throw new RectificatifInvalide()
  }
  const [dernier] = await tx<{ hash: string }[]>`SELECT hash FROM evenement ORDER BY id DESC LIMIT 1`
  const [{ id }] = await tx<{ id: number }[]>`SELECT nextval('evenement_id_seq')::int AS id`
  const creeLe = new Date()
  const empreintes = pieces.map((p) => ({ ...p, sha256: sha256(p.contenu) }))
  const precedent = dernier?.hash ?? null
  const hash = hashEvenement({
    id,
    idemploye,
    ...e,
    creeLe: creeLe.toISOString(),
    creePar: par,
    pieces: empreintes.map((p) => ({ nom: p.nom, sha256: p.sha256 })),
  }, precedent)
  await tx`
    INSERT INTO evenement (id, idemploye, date_evenement, type, titre, presents, contenu, rectifie,
                           cree_le, cree_par, hash, hash_precedent)
    VALUES (${id}, ${idemploye}, ${e.dateEvenement}, ${e.type}, ${e.titre}, ${e.presents}, ${e.contenu},
            ${e.rectifie}, ${creeLe}, ${par}, ${hash}, ${precedent})`
  let ordre = 0
  for (const p of empreintes) {
    await tx`
      INSERT INTO evenement_piece (idevenement, ordre, nom, type_mime, taille, sha256, contenu)
      VALUES (${id}, ${ordre++}, ${p.nom}, ${p.typeMime}, ${p.contenu.length}, ${p.sha256}, ${p.contenu})`
  }
  return { id, hash }
}

export async function lirePiece(
  idemploye: number,
  idevenement: number,
  idpiece: number,
): Promise<{ nom: string; typeMime: string; contenu: Buffer } | null> {
  const s = await conn()
  const [row] = await s<Array<{ nom: string; type_mime: string; contenu: Buffer }>>`
    SELECT p.nom, p.type_mime, p.contenu FROM evenement_piece p
    JOIN evenement e ON e.id = p.idevenement
    WHERE p.id = ${idpiece} AND p.idevenement = ${idevenement} AND e.idemploye = ${idemploye}`
  return row ? { nom: row.nom, typeMime: row.type_mime, contenu: row.contenu } : null
}

/** The whole chain, oldest first. Every attachment's bytes are re-hashed in
 *  the database, so a swapped file is caught even when its row kept the old
 *  sha256. */
export async function chaineComplete(): Promise<{ maillons: MaillonChaine[]; piecesAlterees: number[] }> {
  const s = await conn()
  const rows = await s.unsafe<EvenementRow[]>(`SELECT ${COLONNES_EVENEMENT} FROM evenement ORDER BY id`)
  const pieces = await s<Array<{ idevenement: number; nom: string; sha256: string; reel: string }>>`
    SELECT idevenement, nom, sha256, encode(sha256(contenu), 'hex') AS reel
    FROM evenement_piece ORDER BY idevenement, ordre`
  const parEvt = new Map<number, Array<{ nom: string; sha256: string }>>()
  const piecesAlterees = new Set<number>()
  for (const p of pieces) {
    if (p.reel !== p.sha256) piecesAlterees.add(p.idevenement)
    const list = parEvt.get(p.idevenement) ?? []
    list.push({ nom: p.nom, sha256: p.sha256 })
    parEvt.set(p.idevenement, list)
  }
  return {
    maillons: rows.map((r) => ({ evenement: scelle(r, parEvt.get(r.id) ?? []), hash: r.hash, hashPrecedent: r.hash_precedent })),
    piecesAlterees: [...piecesAlterees],
  }
}
