// One-off repair: the words a person wrote with « Oui » to « Avais-je raison de
// demander ton avis ? » were dropped from the BL run until 2026-12-07
// (lib/agents/retours.ts stored every réussite with an empty comment), so the
// console's run dialog and Retours tab never showed them. The text itself was
// never lost: `trancher` also writes it to saisie_agent.doute_commentaire.
// This copies it back onto the run's evaluation.
//
// Prod, 2026-12-02: two runs (BON3980, BON3981; saisie_agent ids 95 and 96).
//
// ⚠️ The runs are a JSON file (data/agents/runs-<slug>.json) that the API
// rewrites WHOLE on every run and every retour, behind a queue that only
// exists inside its own process. A second process writing the same file can
// erase a run the API added in between, and a BL run that disappears is a
// mail read twice. So `--write` refuses while an API answers on this host:
// stop it, write, start it (a few seconds, less than a deploy's restart).
//
//   cd /home/debian/mps_api
//   NODE_ENV=production node --import tsx src/scripts/fix-commentaire-reussite-bl.ts            # dry run, API may run
//   sudo systemctl stop mps-api
//   NODE_ENV=production node --import tsx src/scripts/fix-commentaire-reussite-bl.ts --write
//   sudo systemctl start mps-api
//
// Dev: pnpm --filter @mps/api exec tsx src/scripts/fix-commentaire-reussite-bl.ts [--write] [--port=808N]
//
// Reads PostgreSQL, writes only the runs file. A run is touched only when its
// evaluation is exactly what that « Oui » left: a réussite, by the same
// person, at the same moment, with no comment, that no pilot re-scored. Its
// author and date are kept. Idempotent: a second pass finds the comment there.
import '../load-env.js'
import { closeMpsPg, mpsPg } from '../lib/mps-pg.js'
import { lireRun, modifierRun, type AgentRun } from '../lib/agents/store.js'

const write = process.argv.includes('--write')
const port = Number(process.argv.find((a) => a.startsWith('--port='))?.split('=')[1] ?? process.env.PORT ?? 8080)

/** The evaluation and the judged point are written a few ms apart, by two hosts' clocks. */
const ECART_MAX_MS = 5 * 60_000

interface Ligne {
  id: number
  agent: string
  run_id: string
  doute_commentaire: string
  revu_par_id: number | null
  revu_par: string | null
  revu_le: Date | null
}

type Etat = { quoi: 'a_remettre' } | { quoi: 'deja_la' } | { quoi: 'laisse'; pourquoi: string }

/** What to do with the run of one « Oui » that came with words. Pure. */
function etat(run: AgentRun | null, l: Ligne): Etat {
  const texte = l.doute_commentaire.trim()
  if (!run) return { quoi: 'laisse', pourquoi: 'run not in this data/agents (wrong host, or a dev store)' }
  const e = run.evaluation
  if (!e) return { quoi: 'laisse', pourquoi: 'run not scored' }
  if (e.commentaire.trim() === texte) return { quoi: 'deja_la' }
  if (e.note !== 'reussite') return { quoi: 'laisse', pourquoi: `run scored « ${e.note} »` }
  if (e.avant) return { quoi: 'laisse', pourquoi: 'score changed by a pilot since' }
  if (e.commentaire.trim()) return { quoi: 'laisse', pourquoi: 'the réussite carries another comment' }
  if (e.par.id !== l.revu_par_id) return { quoi: 'laisse', pourquoi: `scored by ${e.par.nom}, the point was judged by ${l.revu_par ?? '?'}` }
  if (!l.revu_le || Math.abs(new Date(e.le).getTime() - l.revu_le.getTime()) > ECART_MAX_MS) {
    return { quoi: 'laisse', pourquoi: `scored at ${e.le}, the point was judged at ${l.revu_le?.toISOString() ?? '?'}: not the same gesture` }
  }
  return { quoi: 'a_remettre' }
}

/** true only when nothing listens on the API's port. Anything else (an answer, a timeout) = assume it runs. */
async function apiArretee(): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) })
    return false
  } catch (err) {
    const code = ((err as { cause?: { code?: string } }).cause?.code) ?? ''
    return code === 'ECONNREFUSED'
  }
}

let code = 0
try {
  if (write && !(await apiArretee())) {
    console.error(`An API answers (or hangs) on port ${port}: it rewrites the runs file, and this script would race it.`)
    console.error('Stop it first (sudo systemctl stop mps-api), run --write, start it again. Nothing written.')
    process.exit(2)
  }
  if (write) console.log(`Nothing listens on port ${port} (the API's PORT, from the same .env): safe to write.`)

  // Only a settled BL aide judged « Oui » with words. The other doute_commentaire
  // rows are the automatic texts of the observation (doute_justifie = false), and
  // the Délais / Contrôles skills are gone (their points are ignored everywhere).
  const lignes = await mpsPg()<Ligne[]>`
    SELECT id, agent, run_id, doute_commentaire, revu_par_id, revu_par, revu_le
    FROM saisie_agent
    WHERE competence = 'bl' AND decision = 'aide' AND statut = 'resolue'
      AND doute_justifie IS TRUE AND btrim(coalesce(doute_commentaire, '')) <> ''
    ORDER BY id`

  let remis = 0
  let dejaLa = 0
  let laisses = 0
  for (const l of lignes) {
    const texte = l.doute_commentaire.trim()
    const run = await lireRun(l.agent, l.run_id)
    const e = etat(run, l)
    const qui = `saisie ${l.id} · run ${l.run_id} · ${l.revu_par ?? '?'}`
    if (e.quoi === 'deja_la') { dejaLa++; console.log(`  already there   ${qui}`); continue }
    if (e.quoi === 'laisse') { laisses++; console.log(`  left as it is   ${qui}: ${e.pourquoi}`); continue }
    if (!write) { remis++; console.log(`  to put back     ${qui}: « ${texte} »`); continue }
    // Decided again on the run as the store hands it over: the write only ever adds the comment.
    let ecrit = false
    await modifierRun(l.agent, l.run_id, (x) => {
      if (etat(x, l).quoi !== 'a_remettre' || !x.evaluation) return
      x.evaluation = { ...x.evaluation, commentaire: texte }
      ecrit = true
    })
    if (ecrit) { remis++; console.log(`  put back        ${qui}: « ${texte} »`) } else { laisses++; console.log(`  left as it is   ${qui}: changed while reading`) }
  }
  console.log(`${lignes.length} « Oui » with words: ${remis} ${write ? 'put back' : 'to put back'}, ${dejaLa} already there, ${laisses} left as they are.`)
  if (!write && remis > 0) console.log('Dry run. Stop the API, then run again with --write.')
} catch (err) {
  console.error(err)
  code = 1
} finally {
  await closeMpsPg()
}
process.exit(code)
