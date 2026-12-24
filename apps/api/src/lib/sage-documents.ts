// The documents of Sage Business Docs, fetched by `apps/sage-lecteur` (Sage's own
// archive: a zip and its index). Three calls: which files do we miss, one call per
// missing file, then the folder's whole list, which replaces the previous one.
//
// ⚠️ A file is never dropped here, even when Sage no longer lists it.

import { createHash } from 'node:crypto'
import type { Sql } from 'postgres'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import { DOSSIERS, RefusSage } from './sage-ecritures.js'

/** The MD5 Sage itself gives in its index (« Code de hachage »). */
const empreinte = z.string().regex(/^[0-9a-f]{32}$/)

export const documentsSchema = z.object({
  dossier: z.string(),
  documents: z.array(z.object({
    empreinte,
    nom: z.string().trim().min(1).max(300),
    depose: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    /** null: received, not entered yet (Sage's « bannette »). */
    mouvement: z.number().int().positive().nullable(),
  })).max(50_000),
})
export type Documents = z.infer<typeof documentsSchema>

export const fichierSchema = z.object({ empreinte, contenu: z.string().min(1) })

const autorise = (dossier: string) => {
  if (!Object.hasOwn(DOSSIERS, dossier)) throw new RefusSage(403, `Le dossier « ${dossier} » n’est pas autorisé.`)
}

async function manquants(l: Documents, db: Sql): Promise<string[]> {
  const voulus = [...new Set(l.documents.map((d) => d.empreinte))]
  if (!voulus.length) return []
  const la = await db<{ empreinte: string }[]>`SELECT empreinte FROM sage_fichier WHERE empreinte IN ${db(voulus)}`
  const connus = new Set(la.map((x) => x.empreinte))
  return voulus.filter((e) => !connus.has(e))
}

export async function fichiersManquants(l: Documents): Promise<{ manquants: string[] }> {
  autorise(l.dossier)
  return { manquants: await manquants(l, mpsPg()) }
}

/** The bytes, once they are proved to be the file announced. Pure. */
export function lireFichier(f: z.infer<typeof fichierSchema>): Buffer {
  const b = Buffer.from(f.contenu, 'base64')
  if (createHash('md5').update(b).digest('hex') !== f.empreinte) throw new RefusSage(422, 'Le fichier reçu n’est pas celui annoncé.')
  return b
}

export async function enregistrerFichier(f: z.infer<typeof fichierSchema>): Promise<void> {
  const contenu = lireFichier(f)
  await mpsPg()`INSERT INTO sage_fichier (empreinte, contenu) VALUES (${f.empreinte}, ${contenu}) ON CONFLICT (empreinte) DO NOTHING`
}

/** Replaces the folder's list, whole or not at all. */
export async function enregistrerDocuments(l: Documents): Promise<{ documents: number }> {
  autorise(l.dossier)
  await mpsPg().begin(async (tx) => {
    const t = tx as unknown as Sql // postgres.js typing: TransactionSql loses its call signatures
    const [d] = await t<{ id: number }[]>`SELECT id FROM sage_dossier WHERE nom = ${l.dossier} FOR UPDATE`
    if (!d) throw new RefusSage(409, 'Les écritures de ce dossier ne sont pas encore arrivées.')
    const absents = await manquants(l, t)
    if (absents.length) throw new RefusSage(409, `${absents.length} fichier(s) ne sont pas arrivés.`)
    if (!l.documents.length) {
      const [{ nb }] = await t<{ nb: number }[]>`SELECT count(*)::int AS nb FROM sage_document WHERE iddossier = ${d.id}`
      if (nb > 0) throw new RefusSage(409, 'Sage ne rend aucun document alors que nous en avons : rien n’est effacé.')
    }
    await t`DELETE FROM sage_document WHERE iddossier = ${d.id}`
    for (let i = 0; i < l.documents.length; i += 1000) {
      const rows = l.documents.slice(i, i + 1000).map((x) => ({ iddossier: d.id, empreinte: x.empreinte, nom: x.nom, depose_le: x.depose, num_mouvement: x.mouvement }))
      await t`INSERT INTO sage_document ${t(rows)}`
    }
    await t`UPDATE sage_dossier SET documents_lus_le = now() WHERE id = ${d.id}`
  })
  return { documents: l.documents.length }
}
