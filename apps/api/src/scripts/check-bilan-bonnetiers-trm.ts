// Read-only check of /api/bilan-bonnetiers-trm against a DEV API (2026-12-08).
// Opens a session for an admin of the dev copy, asks the bilan of a period,
// prints each bonnetier's figures, checks that a non-admin without the key is
// refused, that the PDF renders, and revokes the session.
//
//   API_BASE=http://localhost:8081/api npx tsx src/scripts/check-bilan-bonnetiers-trm.ts [du] [au]
import '../load-env.js'
import { mpsPg } from '../lib/mps-pg.js'
import { SESSION_COOKIE_NAME } from '../lib/auth.js'
import { creerSession, hacherJeton, revoquerSession } from '../lib/sessions.js'
import type { ReponseBilan } from '../lib/bilan-bonnetiers-trm-charge.js'

const API = process.env.API_BASE ?? 'http://localhost:8080/api'
if (/malterre\.com|10\.10\.2\./.test(API) || process.env.NODE_ENV === 'production') {
  console.error('Refusing to run against a production host.')
  process.exit(2)
}
const [du = '2026-10-08', au = '2026-12-07'] = process.argv.slice(2)

const jetons: string[] = []
async function session(where: string): Promise<string> {
  const [u] = await mpsPg().unsafe<{ idutilisateur: number }[]>(
    `SELECT idutilisateur FROM utilisateur WHERE actif AND type_compte = 'personne' AND ${where} ORDER BY idutilisateur LIMIT 1`,
  )
  if (!u) throw new Error(`no account where ${where}`)
  const j = await creerSession({ idutilisateur: Number(u.idutilisateur), libelle: 'check-bilan-bonnetiers-trm' })
  jetons.push(j)
  return `${SESSION_COOKIE_NAME}=${j}`
}

let echecs = 0
const verifier = (ok: boolean, quoi: string) => {
  console.log(`${ok ? '  ok ' : '  ÉCHEC'} ${quoi}`)
  if (!ok) echecs++
}

try {
  const admin = await session('est_admin')
  const t0 = Date.now()
  const r = await fetch(`${API}/bilan-bonnetiers-trm?du=${du}&au=${au}`, { headers: { cookie: admin } })
  verifier(r.ok, `GET / → ${r.status} (${Date.now() - t0} ms)`)
  const b = (await r.json()) as ReponseBilan
  console.table(
    Object.fromEntries(
      b.bonnetiers.map((x) => [
        x.prenom,
        {
          travail: x.indicateurs.travail,
          fins: `${x.taches.fins.fait}/${x.taches.fins.du}`,
          nett: `${x.taches.nettoyages.fait}/${x.taches.nettoyages.du}`,
          def: `${x.taches.defauts.fait}/${x.taches.defauts.du}`,
          visit: `${x.taches.visitages.fait}/${x.taches.visitages.du}`,
          pauses: x.indicateurs.pauses,
          heure: x.indicateurs.ponctualite,
          sansPiece: x.indicateurs.sans_piece_laissee,
          laissees: x.piecesLaissees.pieces,
        },
      ]),
    ),
  )
  console.log('hors bilan', b.horsBilan, '· mois', b.mois.map((m) => m.mois).join(', '))
  verifier(b.bonnetiers.length > 0, 'au moins un bonnetier')
  verifier(!b.bonnetiers.some((x) => x.id === 19), 'Olivier exclu')

  const pdf = await fetch(`${API}/bilan-bonnetiers-trm/pdf?du=${du}&au=${au}`, { headers: { cookie: admin } })
  verifier(pdf.ok && (pdf.headers.get('content-type') ?? '').includes('pdf'), `GET /pdf → ${pdf.status}`)

  const reg = await fetch(`${API}/bilan-bonnetiers-trm/reglages`, { headers: { cookie: admin } })
  verifier(reg.ok, `GET /reglages → ${reg.status}`)

  const mauvais = await fetch(`${API}/bilan-bonnetiers-trm?du=${au}&au=${du}`, { headers: { cookie: admin } })
  verifier(du === au || mauvais.status === 400, `période à l'envers → ${mauvais.status}`)

  const sansDroit = await session('NOT est_admin')
  const refus = await fetch(`${API}/bilan-bonnetiers-trm?du=${du}&au=${au}`, { headers: { cookie: sansDroit } })
  verifier(refus.status === 403, `non-admin sans la clé → ${refus.status}`)
} finally {
  for (const j of jetons) await revoquerSession(hacherJeton(j)).catch(() => {})
  await mpsPg().end()
}
process.exit(echecs ? 1 : 0)
