// Repairs the contract tranches whose quantity is not one of the nine tranches (LIVA #1405).
//
// A contract's price is stored per tranche (`tranche_tarifaire.nb_rouleaux`: 0 = métrage, 1, 2, 3,
// 4, 5, 10, 15, 30). The legacy let any number be typed: contract 578 (L&R Medical, 3020728 TI146)
// was keyed « 9 rouleaux : 7,14 » on 2026-03-09, where the two contracts before it on the same
// reference read « 10 rouleaux : 7,14 ». ETM prices no order on a quantity it does not know, showed
// it as « 1 rouleau » and refused every save of that contract (« API 400 »).
//
// A 9 becomes a 10 (the one case known, a typo) unless the contract already has a 10; any other
// unknown quantity is listed and left alone: what it should be is a person's call.
//
//   npx tsx --env-file=.env src/scripts/repair-1405-tranche-contrat.ts            # what it would do
//   npx tsx --env-file=.env src/scripts/repair-1405-tranche-contrat.ts --write    # do it
import '../load-env.js'
import { mpsPg, closeMpsPg } from '../lib/mps-pg.js'
import { NB_RLX_TO_TRANCHE_IDX } from '../lib/tarif-client.js'

const write = process.argv.includes('--write')
const sql = mpsPg()
const connues = Object.keys(NB_RLX_TO_TRANCHE_IDX).map(Number)

try {
  const rows = await sql<{ id: number; nb: number; prix: number; contrat: number; rcc: number; a_un_10: boolean }[]>`
    SELECT t.idtranche_tarifaire AS id, t.nb_rouleaux::int AS nb, t.prix_saisi::float8 AS prix,
           t.idcontrat_tarif::int AS contrat, t.idref_client_colori::int AS rcc,
           EXISTS (SELECT 1 FROM tranche_tarifaire d
                    WHERE d.idcontrat_tarif = t.idcontrat_tarif AND d.nb_rouleaux = 10) AS a_un_10
      FROM tranche_tarifaire t
     WHERE t.idcontrat_tarif > 0 AND t.nb_rouleaux NOT IN ${sql(connues)}
     ORDER BY t.idtranche_tarifaire`

  console.log(`${rows.length} tranche(s) de contrat à une quantité inconnue :`)
  const aCorriger = rows.filter((r) => r.nb === 9 && !r.a_un_10)
  for (const r of rows) {
    const sort = aCorriger.includes(r) ? '→ 10 rouleaux' : 'laissée : à voir à la main'
    console.log(`  tranche ${r.id}  contrat ${r.contrat} (coloris client ${r.rcc})  ${r.nb} rouleaux : ${r.prix} €  ${sort}`)
  }

  if (aCorriger.length === 0) {
    console.log('Rien à corriger.')
  } else if (!write) {
    console.log('Lecture seule : relancer avec --write pour corriger.')
  } else {
    await sql`UPDATE tranche_tarifaire SET nb_rouleaux = 10 WHERE idtranche_tarifaire IN ${sql(aCorriger.map((r) => r.id))} AND nb_rouleaux = 9`
    console.log(`Fait : ${aCorriger.length} tranche(s) passée(s) à 10 rouleaux.`)
  }
} finally {
  await closeMpsPg()
}
