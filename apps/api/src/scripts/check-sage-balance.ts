// Read-only: one Sage reading (the program's JSON file) against the last balance
// uploaded by hand, account by account (classes 6 and 7).
//
//   npx tsx src/scripts/check-sage-balance.ts <societe 1|2> <file.json>
//
// Entries typed since the upload explain gaps: it also looks for the movement
// number at which every account agrees.
import '../load-env.js'
import { readFileSync } from 'node:fs'
import { mpsPg, closeMpsPg } from '../lib/mps-pg.js'

interface Ligne { NumMvt: number; DtEc: string; CdeCpt: string; MtDeb: number; MtCred: number }
const societe = Number(process.argv[2])
const { dossier, attendu, lignes } = JSON.parse(readFileSync(process.argv[3], 'utf8')) as { dossier: string; attendu: number; lignes: Ligne[] }
const cents = (v: unknown) => Math.round((Number(v) || 0) * 100)
const net = (l: Ligne) => cents(l.MtDeb) - cents(l.MtCred)
const jour = (l: Ligne) => l.DtEc.slice(0, 10).replace(/-/g, '')

const s = mpsPg()
const releve = await s<{ jour: string; numero: number; debit: number; credit: number }[]>`
  SELECT to_char(r.date, 'YYYYMMDD') AS jour, c.numero, r.debit, r.credit
  FROM releve_compta r JOIN compte_compta c ON c.idcompte_compta = r.idcompte_compta
  WHERE c.id_societe = ${societe} AND r.date = (SELECT max(r2.date) FROM releve_compta r2 JOIN compte_compta c2 ON c2.idcompte_compta = r2.idcompte_compta WHERE c2.id_societe = ${societe})`
await closeMpsPg()

const parAn = new Map<string, number>()
for (const l of lignes) parAn.set(l.DtEc.slice(0, 4), (parAn.get(l.DtEc.slice(0, 4)) ?? 0) + 1)
console.log(`${dossier} : ${lignes.length} lignes sur ${attendu}, débit − crédit = ${lignes.reduce((t, l) => t + net(l), 0) / 100}`, Object.fromEntries(parAn))
const date = releve[0]?.jour ?? ''
const X = lignes.filter((l) => /^[67]/.test(l.CdeCpt) && jour(l).slice(0, 4) === date.slice(0, 4)).sort((a, b) => a.NumMvt - b.NumMvt)
const ecarts = (max: number) => {
  const m = new Map(releve.map((r) => [String(r.numero), cents(r.debit) - cents(r.credit)]))
  for (const l of X) if (l.NumMvt <= max) m.set(l.CdeCpt, (m.get(l.CdeCpt) ?? 0) - net(l))
  return [...m].filter(([, v]) => v)
}
let mieux = { nb: Infinity, max: 0 }
for (const max of new Set(X.map((l) => l.NumMvt))) { const nb = ecarts(max).length; if (nb <= mieux.nb) mieux = { nb, max } }
console.log(`Balance du ${date} : ${releve.length} comptes, ${ecarts(Infinity).length} différents tels quels`)
console.log(`En s'arrêtant au mouvement ${mieux.max} : ${mieux.nb} différents, ${X.filter((l) => l.NumMvt > mieux.max).length} lignes saisies après`)
for (const [k, v] of ecarts(mieux.max)) console.log(`  ${k} : balance − Sage = ${v / 100}`)
