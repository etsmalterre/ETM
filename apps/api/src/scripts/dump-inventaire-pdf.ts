// Render the three inventory documents from the dev stock AS IT IS NOW (reads
// only, writes nothing in the database) to look at them and time the render.
//   npx tsx src/scripts/dump-inventaire-pdf.ts [outDir] [YYYY-MM-DD] [fil|tm|fini]
// Rasterize with pdf-to-img from a temp dir (claude_doc/pdf_email.md).

import '../load-env.js'
import fs from 'fs'
import path from 'path'
import { closeConnection } from '../lib/hfsql-auto.js'
import { closeMpsPg } from '../lib/mps-pg.js'
import { valoriserStockDetail } from '../lib/valorisation-stock.js'
import { DOCS_INVENTAIRE, estDocInventaire, lignesDuDocument, nomDocument, versLigneInventaire } from '../lib/inventaire.js'
import { aujourdhuiParis } from '../lib/rh-depart.js'
import { rendreInventairePdf } from '../lib/inventaire-pdf.js'

const outDir = process.argv[2] ?? '.'
const date = process.argv[3] ?? aujourdhuiParis()
const seul = process.argv[4]

const { lignes } = await valoriserStockDetail(date.replace(/-/g, ''))
for (const doc of DOCS_INVENTAIRE) {
  if (estDocInventaire(seul) && seul !== doc) continue
  const t0 = Date.now()
  const duType = lignesDuDocument(doc, lignes).map(versLigneInventaire)
  const buf = await rendreInventairePdf({ doc, date, lignes: duType })
  const out = path.join(outDir, `${nomDocument(doc, date)}.pdf`)
  fs.writeFileSync(out, buf)
  const pages = (buf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length
  console.log(`${out}: ${duType.length} lignes, ${pages} pages, ${buf.length} octets, ${Date.now() - t0} ms`)
}
await closeConnection()
await closeMpsPg()
