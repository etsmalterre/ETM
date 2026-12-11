// Expe › Transporteurs › Tarif (repo expe; Vincent 2026-12-10): a carrier's
// tariffs as the DOCUMENTS it sent, each valid over a period. Migration 0120.
//
// Every carrier prices its own way: by weight and département (Mazet, Cognard
// messagerie, Geodis), by rack, pallet or floor metre (Lachal, Le Roy, Cognard
// pallets), or by quote (Dachser, Schenker). Typing each grid as Mazet's was
// is « overkill »: the file is dropped with a wording and a period, and the
// agent « Factures transport » reads in it the price of each invoice line
// (lib/agents/factures-transport/tarif.ts). The Mazet 2026 grid typed
// (0106 / 0107) was dropped the same day (migration 0121).
//
//   - A document: one file (PDF, XLS, XLSX), a wording, valable_du and
//     valable_au (null: no end). Periods may overlap: a carrier sends one file
//     for its parcels and one for its pallets.
//   - The document of a line is the one valid on the line's day
//     (`tarifsDuJour`), chosen by code, never by the model.
//   - Its text (`texte`) is what the agent reads: a spreadsheet converted by
//     SheetJS, a PDF through Mistral OCR. Made once, on its first reading.
//   - Removing keeps the row (supprime_le).

import type { Sql } from 'postgres'
import * as XLSX from 'xlsx'
import { z } from 'zod'
import { mpsPg } from './mps-pg.js'
import { ocrPdf } from './mistral.js'
import type { Auteur } from './expe-envoi.js'

export interface Tarif {
  id: number
  idtransporteur: number
  libelle: string
  /** 'YYYY-MM-DD' */
  valable_du: string
  /** 'YYYY-MM-DD', null: no end. */
  valable_au: string | null
  fichier_nom: string
  fichier_type: string
  taille: number
  /** Its text was made (the agent read it at least once). */
  lu: boolean
  cree_le: string
  cree_par: string
  modifie_le: string | null
  modifie_par: string
}

export type FormatTarif = 'pdf' | 'xls' | 'xlsx'

// ── Rules (pure) ────────────────────────────────────────

/** What a file is, from its first bytes (its name only breaks a tie). */
export function formatDe(nom: string, contenu: Buffer): FormatTarif | null {
  const debut = contenu.subarray(0, 1024)
  if (debut.toString('latin1').includes('%PDF')) return 'pdf'
  // OLE2 (the old Excel), and ZIP (the XLSX, an Office Open XML archive).
  if (debut.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return /\.xls$/i.test(nom) ? 'xls' : null
  if (debut.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return /\.xlsx$/i.test(nom) ? 'xlsx' : null
  return null
}

const TYPES: Record<FormatTarif, string> = {
  pdf: 'application/pdf',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

/** Valid on that day ('YYYY-MM-DD'). Pure. */
export function valableLe(t: Pick<Tarif, 'valable_du' | 'valable_au'>, jour: string): boolean {
  return t.valable_du <= jour && (t.valable_au === null || jour <= t.valable_au)
}

/** The documents valid on a day, the latest period first. Pure. */
export function tarifsDuJour<T extends Pick<Tarif, 'id' | 'valable_du' | 'valable_au'>>(tarifs: readonly T[], jour: string | null): T[] {
  if (!jour) return []
  return tarifs.filter((t) => valableLe(t, jour)).sort((a, b) => b.valable_du.localeCompare(a.valable_du) || b.id - a.id)
}

/** A spreadsheet as text: each sheet under its name, one line per row, each
 *  cell given with its column letter (« A=60 | B=Oise | M=36.79 »), empty
 *  cells and rows left out. The letter lets the model take a price from the
 *  column of its header without counting cells (it slipped by one on a row of
 *  19 prices, 2026-12-10). Pure. */
export function texteClasseur(contenu: Buffer): string {
  const wb = XLSX.read(contenu, { type: 'buffer' })
  return wb.SheetNames.map((n) => {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[n], { header: 1, raw: false, blankrows: false, defval: '' })
    const lignes = rows
      .map((r) => r
        .map((v, i) => [XLSX.utils.encode_col(i), String(v ?? '').replace(/\s+/g, ' ').trim()] as const)
        .filter(([, v]) => v !== '')
        .map(([c, v]) => `${c}=${v}`)
        .join(' | '))
      .filter((l) => l !== '')
    return `## Feuille « ${n} »\n${lignes.join('\n')}`
  }).join('\n\n')
}

/** The text a model is given, at most this long (a tariff is 5 to 30 000). */
export const TEXTE_MAX = 150_000

// ── Reading ─────────────────────────────────────────────

interface TarifBrut {
  id: number; idtransporteur: number; libelle: string; valable_du: string; valable_au: string | null; fichier_nom: string; fichier_type: string
  taille: number; lu: boolean; cree_le: string; cree_par: string | null; modifie_le: string | null; modifie_par: string | null
}

const COLONNES = (sql: Sql) => sql`
  id, idtransporteur, libelle, valable_du::text AS valable_du, valable_au::text AS valable_au, fichier_nom, fichier_type,
  octet_length(fichier)::int AS taille, texte <> '' AS lu,
  to_char(cree_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS cree_le, cree_par,
  to_char(modifie_le AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD HH24:MI') AS modifie_le, modifie_par`

const tarifDe = (r: TarifBrut): Tarif => ({
  ...r, id: Number(r.id), idtransporteur: Number(r.idtransporteur), taille: Number(r.taille), cree_par: r.cree_par ?? '', modifie_par: r.modifie_par ?? '',
})

/** A carrier's tariffs, the latest period first. */
export async function listerTarifs(idtransporteur: number, sql: Sql = mpsPg()): Promise<Tarif[]> {
  const rows = await sql<TarifBrut[]>`
    SELECT ${COLONNES(sql)} FROM transporteur_tarif
     WHERE idtransporteur = ${idtransporteur} AND supprime_le IS NULL ORDER BY valable_du DESC, id DESC`
  return rows.map(tarifDe)
}

export async function lireFichierTarif(id: number, sql: Sql = mpsPg()): Promise<{ nom: string; type: string; contenu: Buffer } | null> {
  const [f] = await sql<{ nom: string; type: string; contenu: Buffer }[]>`
    SELECT fichier_nom AS nom, fichier_type AS type, fichier AS contenu FROM transporteur_tarif WHERE id = ${id} AND supprime_le IS NULL`
  return f ?? null
}

/** The text of a tariff for the model: made once (OCR or conversion), then
 *  stored. `usd`: what making it cost now (0 when it was stored). */
export async function texteDuTarif(id: number, sql: Sql = mpsPg()): Promise<{ texte: string; usd: number } | null> {
  const [t] = await sql<{ texte: string; fichier_nom: string; fichier: Buffer }[]>`
    SELECT texte, fichier_nom, fichier FROM transporteur_tarif WHERE id = ${id}`
  if (!t) return null
  if (t.texte) return { texte: t.texte, usd: 0 }
  const format = formatDe(t.fichier_nom, t.fichier)
  let texte = ''
  let usd = 0
  if (format === 'pdf') {
    const o = await ocrPdf(t.fichier)
    texte = o.text
    usd = o.usd
  } else if (format) {
    texte = texteClasseur(t.fichier)
  }
  texte = texte.slice(0, TEXTE_MAX)
  if (texte) await sql`UPDATE transporteur_tarif SET texte = ${texte} WHERE id = ${id}`
  return { texte, usd }
}

// ── Writing ─────────────────────────────────────────────

export class RefusTarif extends Error {
  constructor(public code: 'introuvable' | 'format' | 'periode', message: string) { super(message) }
}

const jour = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const corpsTarif = z.object({
  libelle: z.string().trim().max(200),
  valable_du: jour,
  valable_au: jour.nullable(),
}).refine((t) => t.valable_au === null || t.valable_au >= t.valable_du)
export type SaisieTarif = z.infer<typeof corpsTarif>

/** The wording and period of a tariff (multipart fields arrive as strings:
 *  an empty « au » is no end). */
export function lireSaisieTarif(body: unknown): SaisieTarif | null {
  const b = (body ?? {}) as Record<string, unknown>
  const p = corpsTarif.safeParse({
    libelle: typeof b.libelle === 'string' ? b.libelle : '',
    valable_du: b.valable_du,
    valable_au: b.valable_au === '' || b.valable_au == null ? null : b.valable_au,
  })
  return p.success ? p.data : null
}

/** A tariff dropped: its file, wording and period. */
export async function deposerTarif(
  idtransporteur: number, fichier: { nom: string; contenu: Buffer }, s: SaisieTarif, par: Auteur, sql: Sql = mpsPg(),
): Promise<number> {
  const format = formatDe(fichier.nom, fichier.contenu)
  if (!format) throw new RefusTarif('format', 'Déposez le tarif en PDF, XLS ou XLSX.')
  const [r] = await sql<{ id: number }[]>`
    INSERT INTO transporteur_tarif (idtransporteur, libelle, valable_du, valable_au, fichier_nom, fichier_type, fichier, cree_par_id, cree_par)
    VALUES (${idtransporteur}, ${s.libelle}, ${s.valable_du}, ${s.valable_au}, ${fichier.nom}, ${TYPES[format]}, ${fichier.contenu}, ${par.id}, ${par.nom})
    RETURNING id`
  return Number(r.id)
}

/** Its wording or period corrected (the file stays: another file is another tariff). */
export async function modifierTarif(id: number, s: SaisieTarif, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  const fait = await sql`
    UPDATE transporteur_tarif SET libelle = ${s.libelle}, valable_du = ${s.valable_du}, valable_au = ${s.valable_au},
           modifie_le = now(), modifie_par = ${par.nom}
     WHERE id = ${id} AND supprime_le IS NULL RETURNING id`
  if (fait.length === 0) throw new RefusTarif('introuvable', 'Ce tarif n’existe plus.')
}

export async function supprimerTarif(id: number, par: Auteur, sql: Sql = mpsPg()): Promise<void> {
  const fait = await sql`UPDATE transporteur_tarif SET supprime_le = now(), supprime_par = ${par.nom} WHERE id = ${id} AND supprime_le IS NULL RETURNING id`
  if (fait.length === 0) throw new RefusTarif('introuvable', 'Ce tarif n’existe plus.')
}
