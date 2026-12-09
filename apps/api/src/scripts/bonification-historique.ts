// One-off (LIVA #1449, 2026-12-09): défauts + bonification of the finished rolls still in stock.
//
// Migration 0113 gives every roll nb_defauts = 0 and bonification_ml = 0. From the deploy on, the
// reception reads them from the dyer's observation (lib/bonification.ts). This script does the same for
// the rolls already received and not shipped: it reads `observation_sst` by the same rule and writes
// both figures where they are still 0.
//
// Left alone:
//   - a shipped roll (its BL is printed) or a donated one;
//   - a roll MATEL measured by hand on the old tableau de métrage (data/etiquettes-sp.json holds its
//     brut and net): its métrage was already lowered to the net (#1246), a bonification would deduct
//     the defects twice on the invoice of a client billed net of bonification;
//   - a roll whose figures are not 0 any more (received or corrected since the deploy).
//
//   node --env-file=.env --import tsx src/scripts/bonification-historique.ts            # lists
//   node --env-file=.env --import tsx src/scripts/bonification-historique.ts --write
//
// Without --write nothing is written; idempotent.
import '../load-env.js'
import { mpsPg, closeMpsPg } from '../lib/mps-pg.js'
import { bonificationReception } from '../lib/bonification.js'
import { getRollMesures } from '../lib/etiquettes-sp.js'

const write = process.argv.includes('--write')
const sql = mpsPg()
console.log(write ? 'MODE ÉCRITURE' : 'Simulation (ajouter --write pour appliquer)')

const rows = await sql<{ id: number; numero: string | null; lot: string | null; metrage: number | null; obs: string }[]>`
  SELECT idstock_fini AS id, numero, lot, metrage, observation_sst AS obs
    FROM stock_fini
   WHERE COALESCE(TRIM(observation_sst), '') <> ''
     AND nb_defauts = 0 AND bonification_ml = 0
     AND COALESCE(idligne_expedition, 0) = 0 AND COALESCE(idetat_stock_fini, 0) <> 4
     AND COALESCE(idcommande_donation, 0) = 0
   ORDER BY idstock_fini`

const matel = await getRollMesures(rows.map((r) => r.id))
let n = 0
let skipped = 0
for (const r of rows) {
  const m = matel.get(r.id)
  if (m && Number(m.brut) > 0 && Number(m.net) > 0) { skipped++; continue }
  const v = bonificationReception({}, r.obs, Number(r.metrage) || 0)
  if (!v.ok || (v.nbDefauts === 0 && v.bonificationMl === 0)) continue
  n++
  console.log(`${(r.numero ?? '').trim()} (lot ${(r.lot ?? '').trim()}) « ${r.obs.trim()} » → ${v.nbDefauts} défaut(s), ${v.bonificationMl} Ml`)
  if (write) {
    await sql`UPDATE stock_fini SET nb_defauts = ${v.nbDefauts}, bonification_ml = ${v.bonificationMl}
               WHERE idstock_fini = ${r.id} AND nb_defauts = 0 AND bonification_ml = 0`
  }
}
console.log(`${n} rouleau(x) ${write ? 'mis à jour' : 'à mettre à jour'} ; ${skipped} mesuré(s) par MATEL, laissé(s).`)
await closeMpsPg()
