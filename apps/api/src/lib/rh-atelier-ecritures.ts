// A Tricotage Malterre fiche made real in the workshop: the writes (rules and
// the why in lib/rh-atelier.ts).
//
// One transaction on `mps`, the bonnetier (`public.bonnetier`) and the salarié
// of the pointeuse (`pointage.lst_salarie`, the same database since the
// cutover): both move, or neither. The RH side (the fiche's link) is written
// by the caller afterwards, in the `rh` database: if that write fails, the
// next save finds the bonnetier again by its name.
//
// Ids are MAX + 1 under a table lock, as every writer of those two legacy
// tables does (no sequence there; lib/pointage-admin-ecritures.ts). Names are
// stored as the legacy stored them: the bonnetier as typed, the salarié in
// capitals without accents. Nothing is ever deleted: archived (`archive = 1`,
// `date_sortie`) and `is_deleted = 1`.

import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'
import { listerFichesBonnetiers } from './rh-store.js'
import { plierNom } from './rh-bonnetier.js'
import { POSTES_ATELIER, etatAtelier, loginLibre, memeNom, type EtatAtelier, type FicheAtelier } from './rh-atelier.js'

export interface FicheAAppliquer extends FicheAtelier {
  prenom: string
  nom: string
  dateEmbauche: string | null
  dateDepart: string | null
}

export interface ResultatAtelier {
  etat: EtatAtelier['action']
  /** The bonnetier the fiche is after this pass (new, taken over, or unchanged). */
  idbonnetier: number | null
  bonnetierCree: boolean
  /** One short line per change, for the RH journal (no personal data). */
  changements: string[]
}

/** The fiche wants the workshop but has no surname: a bonnetier is not made of a first name. */
export class NomRequisAtelier extends Error {
  constructor() { super('Le nom est nécessaire pour l’atelier : la fiche crée ou retrouve son bonnetier par son prénom et son nom.') }
}

const salarieTexte = (s: string) => plierNom(s).toUpperCase()

interface BonnetierLigne { id: number; prenom: string; nom: string; archive: number; regleur: number; role: number }

async function bonnetier(tx: Sql, id: number): Promise<BonnetierLigne | null> {
  const [b] = await tx<BonnetierLigne[]>`
    SELECT idbonnetier AS id, prenom::text AS prenom, nom::text AS nom, archive, regleur, idrole_employe AS role
    FROM bonnetier WHERE idbonnetier = ${id}`
  return b ?? null
}

/**
 * Make the workshop match the fiche. `tenus` = the bonnetiers other fiches
 * hold (never taken over). Throws `NomRequisAtelier` before writing anything.
 */
export async function appliquerAtelier(f: FicheAAppliquer, tenus: ReadonlySet<number>): Promise<ResultatAtelier> {
  const etat = etatAtelier(f)
  const resultat: ResultatAtelier = { etat: etat.action, idbonnetier: f.idbonnetier, bonnetierCree: false, changements: [] }
  if (etat.action === 'rien') return resultat
  if (etat.action === 'atelier' && !f.idbonnetier && (!f.prenom.trim() || !f.nom.trim())) throw new NomRequisAtelier()

  await mpsPg().begin(async (t) => {
    const tx = t as unknown as Sql // postgres.js typing: TransactionSql loses its call signatures
    await tx`LOCK TABLE bonnetier IN SHARE ROW EXCLUSIVE MODE`
    await tx`LOCK TABLE pointage.lst_salarie IN SHARE ROW EXCLUSIVE MODE`

    // ── The bonnetier ──
    let b = f.idbonnetier ? await bonnetier(tx, f.idbonnetier) : null
    if (etat.action === 'atelier') {
      const niveau = POSTES_ATELIER[etat.poste]
      if (!b) {
        // The free bonnetier of the same name (someone back, a bonnetier made
        // before his fiche), else a new one.
        const tous = await tx<BonnetierLigne[]>`
          SELECT idbonnetier AS id, prenom::text AS prenom, nom::text AS nom, archive, regleur, idrole_employe AS role FROM bonnetier`
        b = memeNom(f.prenom, f.nom, tous.filter((x) => !tenus.has(x.id)))
        if (b) {
          resultat.changements.push(`bonnetier_repris:${b.id}`)
        } else {
          const [{ id }] = await tx<{ id: number }[]>`
            INSERT INTO bonnetier (idbonnetier, prenom, nom, regleur, archive, date_entree, idrole_employe)
            SELECT COALESCE(MAX(idbonnetier), 0) + 1, ${f.prenom.trim()}, ${f.nom.trim()}, ${niveau.regleur}, 0,
                   COALESCE(${f.dateEmbauche}::date, CURRENT_DATE), ${niveau.role}
            FROM bonnetier
            RETURNING idbonnetier AS id`
          b = { id, prenom: f.prenom.trim(), nom: f.nom.trim(), archive: 0, regleur: niveau.regleur, role: niveau.role }
          resultat.bonnetierCree = true
          resultat.changements.push(`bonnetier_cree:${id}`)
        }
      }
      if (b.archive || b.regleur !== niveau.regleur || b.role !== niveau.role) {
        await tx`
          UPDATE bonnetier SET archive = 0, date_sortie = NULL, regleur = ${niveau.regleur}, idrole_employe = ${niveau.role}
          WHERE idbonnetier = ${b.id}`
        resultat.changements.push(`bonnetier_${etat.poste}${b.archive ? '_reactive' : ''}:${b.id}`)
      }
      resultat.idbonnetier = b.id
    } else if (b && !b.archive) {
      // Left the workshop (« Autre ») or the company: archived, never deleted.
      const sortie = etat.action === 'depart' ? f.dateDepart : null
      await tx`
        UPDATE bonnetier SET archive = 1, date_sortie = COALESCE(${sortie}::date, date_sortie, CURRENT_DATE)
        WHERE idbonnetier = ${b.id}`
      resultat.changements.push(`bonnetier_archive:${b.id}`)
    }
    if (!b) return

    // ── The salarié of the pointeuse ──
    const lies = await tx<{ id: number; is_deleted: number }[]>`
      SELECT id, is_deleted FROM pointage.lst_salarie WHERE id_mps = ${b.id} ORDER BY id DESC`
    if (etat.action === 'depart') {
      if (lies.some((s) => !s.is_deleted)) {
        await tx`UPDATE pointage.lst_salarie SET is_deleted = 1 WHERE id_mps = ${b.id} AND is_deleted = 0`
        resultat.changements.push(`salarie_supprime:${b.id}`)
      }
      return
    }
    if (lies.some((s) => !s.is_deleted)) return
    if (lies.length > 0) {
      // Back: the newest row of that bonnetier, so the time clock's history goes on.
      await tx`UPDATE pointage.lst_salarie SET is_deleted = 0 WHERE id = ${lies[0].id}`
      resultat.changements.push(`salarie_retabli:${lies[0].id}`)
      return
    }
    // « Autre » never creates one: only a person of the workshop is added to the pointeuse.
    if (etat.action !== 'atelier') return
    const salaries = await tx<{ id: number; prenom: string; nom: string; login: string | null; is_deleted: number; id_mps: number }[]>`
      SELECT id, prenom::text AS prenom, nom::text AS nom, login::text AS login, is_deleted, id_mps FROM pointage.lst_salarie`
    // A salarié made in Admin Pointage and never tied to a bonnetier.
    const orphelin = memeNom(b.prenom, b.nom, salaries.filter((s) => !s.id_mps && !s.is_deleted))
    if (orphelin) {
      await tx`UPDATE pointage.lst_salarie SET id_mps = ${b.id} WHERE id = ${orphelin.id}`
      resultat.changements.push(`salarie_relie:${orphelin.id}`)
      return
    }
    const login = loginLibre(b.prenom, b.nom, salaries.map((s) => s.login ?? ''))
    const [{ id }] = await tx<{ id: number }[]>`
      INSERT INTO pointage.lst_salarie (id, nom, prenom, login, is_deleted, id_mps, useinratio)
      SELECT COALESCE(MAX(id), 0) + 1, ${salarieTexte(b.nom)}, ${salarieTexte(b.prenom)}, ${login}, 0, ${b.id}, 1
      FROM pointage.lst_salarie
      RETURNING id`
    resultat.changements.push(`salarie_cree:${id}`)
  })
  return resultat
}

/** The bonnetiers held by the other fiches: never taken over by this one. */
export async function bonnetiersTenus(idEmploye: number): Promise<Set<number>> {
  return new Set((await listerFichesBonnetiers()).filter((f) => f.idEmploye !== idEmploye).map((f) => f.idBonnetier))
}

/** The bonnetiers (and their salarié) still active for fiches that left: the tâche's work list. */
export async function departsEnAttente(liees: ReadonlyArray<{ idbonnetier: number }>): Promise<Set<number>> {
  const ids = liees.map((f) => f.idbonnetier)
  if (ids.length === 0) return new Set()
  const sql = mpsPg()
  const rows = await sql<{ id: number }[]>`
    SELECT idbonnetier AS id FROM bonnetier WHERE idbonnetier = ANY(${ids}::bigint[]) AND archive = 0
    UNION
    SELECT id_mps AS id FROM pointage.lst_salarie WHERE id_mps = ANY(${ids}::bigint[]) AND is_deleted = 0`
  return new Set(rows.map((r) => r.id))
}
