// List the finished references that carry a tombé de métier's name (Vincent
// 2026-11-30: a fini takes the écru's name plus a letter, 120A — the writers
// refuse it since, lib/ref-fini-reference.ts `nomEcruHomonyme`). Read-only:
// renaming the legacy homonyms is a decision per reference.
//
//   npx tsx src/scripts/ref-fini-nom-ecru.ts [--env production]
import { config } from 'dotenv'
import { resolve } from 'node:path'

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined }
const env = arg('env') ?? 'development'
config({ path: env === 'production' ? resolve(process.cwd(), '../../../ETM/apps/api/.env.production') : resolve(process.cwd(), '.env.development') })
process.env.PGOPTIONS = '-c default_transaction_read_only=on'

const { mpsPg, closeMpsPg } = await import('../lib/mps-pg.js')
const { referenceKey } = await import('../lib/ref-fini-reference.js')
const sql = mpsPg()

const finis = await sql<{ idref_fini: number; reference: string | null; archive: number | null; idref_ecru: number }[]>`
  SELECT idref_fini, reference, archive, idref_ecru FROM ref_fini ORDER BY reference`
const ecrus = await sql<{ idref_ecru: number; reference: string | null }[]>`SELECT idref_ecru, reference FROM ref_ecru`
const parCle = new Map(ecrus.map((e) => [referenceKey(String(e.reference ?? '')), e]))
const nomEcru = new Map(ecrus.map((e) => [Number(e.idref_ecru), String(e.reference ?? '').trim()]))

let n = 0
for (const f of finis) {
  const e = parCle.get(referenceKey(String(f.reference ?? '')))
  if (!e || !referenceKey(String(f.reference ?? ''))) continue
  n++
  const sienne = Number(f.idref_ecru) === Number(e.idref_ecru)
  console.log(`${String(f.reference).trim().padEnd(22)} fini #${f.idref_fini}${Number(f.archive) ? ' (archivée)' : ''}  ${sienne ? 'sur son propre écru' : `écru de la fiche : ${nomEcru.get(Number(f.idref_ecru)) || '—'}`}`)
}
console.log(`\n${n} référence(s) finie(s) au nom d'un tombé de métier.`)
await closeMpsPg()
