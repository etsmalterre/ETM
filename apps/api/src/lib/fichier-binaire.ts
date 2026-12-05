// A document's bytes (`ged.fichier`, `certificat.fichier`, `upload_compta.fichier`)
// written as a BOUND bytea parameter through the native pool (lib/mps-pg.ts).
//
// Never as an x'…' literal through `query` / `queryRaw` again (LIVA #1416,
// 2026-12-01): the HFSQL-compatible adapter (lib/pg-backend.ts) runs the SQL
// text through several rewriting passes, each copying a string twice the size
// of the file (hex) in UTF-16. A ~20 MB phone scan used up the API's 1 GB heap
// and crashed it twice in a minute — every app down, and the ged row created
// before the file stayed behind empty.

import type { Sql } from 'postgres'
import { mpsPg } from './mps-pg.js'

/** The tables that hold a document and their key column (PG lowercase names). */
const TABLES = {
  ged: 'idged',
  certificat: 'idcertificat',
  upload_compta: 'idupload_compta',
} as const

export type TableFichier = keyof typeof TABLES

/** Store `fichier` on row `id` of `table`; `null` clears it. `db`: a
 *  transaction of the native pool, when the row and its file must be written
 *  or dropped together with something else (the yearly inventory's arrêté). */
export async function ecrireFichier(
  table: TableFichier, id: number, fichier: Buffer | null, db: Sql = mpsPg(),
): Promise<void> {
  await db`UPDATE ${db(table)} SET fichier = ${fichier} WHERE ${db(TABLES[table])} = ${Math.trunc(id)}`
}

/**
 * Store the file of a row that was just created for it. If the write fails,
 * the row is deleted before rethrowing, so a failed upload never leaves an
 * empty document behind (the two empty « BL 22620276 » of #1416).
 */
export async function ecrireFichierOuAnnuler(table: TableFichier, id: number, fichier: Buffer): Promise<void> {
  try {
    await ecrireFichier(table, id, fichier)
  } catch (err) {
    const db = mpsPg()
    await db`DELETE FROM ${db(table)} WHERE ${db(TABLES[table])} = ${Math.trunc(id)}`.catch(() => {})
    throw err
  }
}
