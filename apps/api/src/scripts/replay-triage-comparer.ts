// Replay of two Triage prompt versions on the SAME stored production runs:
// what each one decides, against what stands in production (the model's
// categories, or a person's correction). Nothing is written (simulation, essai).
//
//   GOOGLE_SERVICE_ACCOUNT_KEY_FILE=secrets/<key>.json \
//   node --env-file=.env.development --import tsx src/scripts/replay-triage-comparer.ts \
//     --runs=<runs-triage.json copied from production> [--ids=<file of run ids>] [--n=150] [--out=comparaison.md]
//     [--agent=triage-isabelle] [--versions=3,4]
//
// Selection: the runs listed in --ids (one id per line), else the corrected
// runs plus --n others drawn at random. Versions compared: v2 and v3 by default,
// any two of those shipped with the code (prompt.ts) with --versions, on
// mistral-small. --agent: the Triage of another mailbox (its prompt names it).
// ⚠️ A confidential mailbox (isabelle@): the model's reason is not printed nor
// written, only the date, the sender, the subject and the categories (what a
// non-reader sees, triage/acces.ts); --runs may then be a copy reduced to those.
// Costs two mistral-small calls per mail (~0,001 $).
import * as fs from 'node:fs'
import { trierMessage, resultatTriage } from '../lib/agents/triage/agent.js'
import { remplacer, TRIAGE_PROMPT_V1, TRIAGE_PROMPT_V2, TRIAGE_PROMPT_V3, TRIAGE_PROMPT_V4 } from '../lib/agents/triage/prompt.js'
import { TRIAGE_CONTACT, TRIAGE_SLUG, triageDe } from '../lib/agents/triage/constantes.js'
import type { AgentRun, AgentVersion } from '../lib/agents/store.js'
import { closeMpsPg } from '../lib/mps-pg.js'

const opt = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d
const runs = JSON.parse(fs.readFileSync(opt('runs', ''), 'utf8')) as AgentRun[]
const idsFichier = opt('ids', '')
const n = Number(opt('n', '150'))
const out = opt('out', '')
const triage = triageDe(opt('agent', TRIAGE_SLUG))
if (!triage) throw new Error(`--agent : pas un Triage (${TRIAGE_SLUG}, triage-isabelle…)`)
const PROMPTS: Record<number, string> = { 1: TRIAGE_PROMPT_V1, 2: TRIAGE_PROMPT_V2, 3: TRIAGE_PROMPT_V3, 4: TRIAGE_PROMPT_V4 }
const [na, nb] = opt('versions', '2,3').split(',').map(Number)
if (!PROMPTS[na] || !PROMPTS[nb]) throw new Error('--versions : deux versions livrées avec le code, par exemple 3,4')

let choisis: AgentRun[]
if (idsFichier) {
  const ids = new Set(fs.readFileSync(idsFichier, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean))
  choisis = runs.filter((r) => ids.has(r.id))
} else {
  const corriges = runs.filter((r) => r.evaluation?.note === 'echec')
  const autres = runs.filter((r) => r.evaluation?.note !== 'echec').sort(() => Math.random() - 0.5).slice(0, n)
  choisis = [...corriges, ...autres]
}

// Another mailbox's prompt is contact@'s, naming its own mailbox (agent.ts `versionInitialeBoite`).
const promptDe = (v: number) => (triage === TRIAGE_CONTACT ? PROMPTS[v] : remplacer(PROMPTS[v], 'la boîte contact@etsmalterre.com', `la boîte ${triage.boite}`))
const version = (v: number): AgentVersion => ({ version: v, model: 'mistral-small-latest', prompt: promptDe(v), note: '', createdBy: null, createdAt: '' } as AgentVersion)
const V2 = version(na)
const V3 = version(nb)
const confidentiel = triage.lecteurs !== null

const cles = (xs: readonly string[]) => [...xs].sort().join('+')
const lignes: string[] = []
const compte = { total: 0, erreurs: 0, v2Juste: 0, v3Juste: 0, change: 0 }
let cout = 0
for (const r of choisis) {
  const m = r.message
  if (!m) continue
  const ref = resultatTriage(r).categories
  try {
    const [a, b] = await Promise.all([V2, V3].map((v) =>
      trierMessage(m.id, m.threadId, { mode: 'essai', version: v, source: 'essai_manuel', lancePar: null, simulation: true, triage })))
    cout += a.coutUsd + b.coutUsd
    const c2 = resultatTriage(a).categories
    const c3 = resultatTriage(b).categories
    compte.total++
    if (cles(c2) === cles(ref)) compte.v2Juste++
    if (cles(c3) === cles(ref)) compte.v3Juste++
    if (cles(c2) !== cles(c3)) compte.change++
    const marque = cles(c2) === cles(c3) ? '' : cles(c3) === cles(ref) ? 'MIEUX' : cles(c2) === cles(ref) ? 'PIRE' : 'AUTRE'
    const cell = (s: string) => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim()
    const l = `| ${r.id} | ${m.date.slice(0, 10)} | ${cell(m.de).slice(0, 40)} | ${cell(m.sujet).slice(0, 70)} | ${r.evaluation?.note === 'echec' ? 'corrigé ' : ''}${cles(ref)} | ${cles(c2)} | ${cles(c3)} | ${marque} | ${confidentiel ? '' : cell(resultatTriage(b).raison)} |`
    lignes.push(l)
    console.log(`${marque.padEnd(5)} ${m.sujet.slice(0, 50).padEnd(50)} ref=${cles(ref)} v${na}=${cles(c2)} v${nb}=${cles(c3)}`)
  } catch (err) {
    compte.erreurs++
    console.log(`ERREUR ${r.id}: ${err instanceof Error ? err.message : err}`)
  }
}
const bilan = `${compte.total} mails de ${triage.boite} · v${na} rejouée = production : ${compte.v2Juste} · v${nb} = production : ${compte.v3Juste} · v${na} ≠ v${nb} : ${compte.change} · erreurs : ${compte.erreurs} · coût ${cout.toFixed(4)} $`
console.log(`\n${bilan}`)
if (out) {
  fs.writeFileSync(out, [
    `# Triage, v${na} et v${nb} rejouées sur ${compte.total} mails de production`, '', bilan, '',
    `| Run | Reçu | De | Objet | En production | v${na} rejouée | v${nb} | | Raison v${nb} |`,
    '|---|---|---|---|---|---|---|---|---|',
    ...lignes,
  ].join('\n'))
  console.log(`→ ${out}`)
}
await closeMpsPg()
