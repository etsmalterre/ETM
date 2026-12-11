// Replay of the defects' reading (BL v6 corrected in place, 2026-12-11). Nothing is written.
//
// The code before (a copy of lib/bonification.ts, --avant) and this code on every observation a
// dyer wrote: the BL runs acquired in prod, and (--observations) any other list, such as every
// stock_fini.observation_sst. Then, on the v6 runs, the defects' warnings as stored and as this code
// would give them. With --modele, the observations this code still leaves to the model are counted
// again by the model with the v6 consigne as stored (--state, prod's state.json) and with this one.
//
//   node --env-file=.env.development --import tsx src/scripts/backtest-defauts-bl.ts <runs-bl-ennoblisseur.json>
//        --avant=<old bonification.ts> [--observations=<json array of strings>] [--state=<state.json> --modele]
//
// --modele costs one small model call per dyer and consigne (~0,001 $).

import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chatJson } from '../lib/mistral.js'
import { BL_PROMPT_V6, DEFAUTS_SCHEMA, avecDefautsLus, controlerExtraction, partiesDuPrompt, type BlExtraction, type Controle } from '../lib/agents/bl-extraction.js'
import { PROMPTS_PROFILS_V6, profilDe, promptDe } from '../lib/agents/bl-profils.js'
import * as apres from '../lib/bonification.js'

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const fichier = process.argv[2]
const avantF = arg('avant')
if (!fichier || !avantF) {
  console.error('usage: backtest-defauts-bl.ts <runs.json> --avant=<old bonification.ts> [--observations=<file>] [--state=<file> --modele]')
  process.exit(1)
}
const avant = (await import(pathToFileURL(path.resolve(avantF)).href)) as typeof apres

interface RunLu {
  id: string; createdAt: string; version: number; competence?: string
  resultat?: { profil?: string | null; extraction?: BlExtraction | null; controles?: Controle[] }
}
const runs = (JSON.parse(fs.readFileSync(fichier, 'utf8')) as RunLu[]).filter((r) => (r.competence ?? 'bl') === 'bl' && r.resultat?.extraction)
const dire = (d: { nbDefauts: number; bonificationMl: number }) => `${d.nbDefauts} (${String(d.bonificationMl).replace('.', ',')} m)`

// ── 1. The code, observation by observation ──────────────

const parDyer = new Map<string, string>()
for (const r of runs) for (const p of r.resultat!.extraction!.pieces) if (p.observations.trim()) parDyer.set(p.observations.trim(), r.resultat!.profil ?? 'matel')
const extra = arg('observations') ? (JSON.parse(fs.readFileSync(arg('observations')!, 'utf8')) as string[]) : []
const toutes = [...new Set([...parDyer.keys(), ...extra.map((o) => o.trim()).filter(Boolean)])]
console.log(`\n=== 1. Lecture du code : ${toutes.length} observations distinctes (${parDyer.size} des runs BL, ${extra.length} de --observations) ===`)
let change = 0, versCode = 0, versModele = 0
for (const o of toutes) {
  const a = avant.lireDefauts(o), b = apres.lireDefauts(o)
  const ca = avant.analyserDefauts(o).complet, cb = apres.analyserDefauts(o).complet
  if (!ca && cb) { versCode++; console.log(`  lue par le code désormais : « ${o} » → ${dire(b)}`) }
  if (ca && !cb) { versModele++; console.log(`  rendue au modèle : « ${o} » (le code lisait ${dire(a)})`) }
  if (a.nbDefauts !== b.nbDefauts || Math.abs(a.bonificationMl - b.bonificationMl) > 0.005) {
    change++
    console.log(`  bonification changée : « ${o} » : ${dire(a)} → ${dire(b)}`)
  }
}
const nComplet = toutes.filter((o) => apres.analyserDefauts(o).complet).length
console.log(`  ${change} lecture(s) changée(s) ; ${versCode} lue(s) par le code désormais, ${versModele} rendue(s) au modèle ; le code lit ${nComplet}/${toutes.length} observations en entier`)

// ── 2. The v6 runs' defects warnings ─────────────────────

console.log('\n=== 2. Runs v6 : avertissements sur les défauts, stockés → avec ce code ===')
const codesDefauts = (cs: readonly Controle[] | undefined) => (cs ?? []).filter((c) => c.code.startsWith('defauts_'))
for (const r of runs.filter((x) => x.version >= 6)) {
  const e = r.resultat!.extraction!
  // The model's answer as stored, for the pieces this code still leaves to it.
  const modele = { pieces: e.pieces.filter((p) => p.defauts).map((p) => ({
    numero_piece: p.numero_piece, defauts_ponctuels: p.defauts!.ponctuels,
    defauts_longs: p.defauts!.longs.map((l) => ({ nombre: l.nombre, longueur_m: l.longueurM, zone: l.zone === true })),
    defauts_a_compter: p.defauts_a_compter === true,
  })) }
  const nouveau = avecDefautsLus(e, modele)
  const avantW = codesDefauts(r.resultat!.controles).map((c) => c.message)
  const apresW = codesDefauts(controlerExtraction(nouveau)).map((c) => c.message)
  console.log(`  run ${r.id} (${r.createdAt.slice(0, 16)}, ${r.resultat!.profil}) : ${avantW.length} → ${apresW.length}`)
  for (const m of avantW) if (!apresW.includes(m)) console.log(`    disparaît : ${m}`)
  for (const m of apresW) if (!avantW.includes(m)) console.log(`    apparaît : ${m}`)
  for (const [i, p] of e.pieces.entries()) {
    const a = p.defauts ? avant.bonificationDesDefauts(p.defauts) : null
    const b = nouveau.pieces[i].defauts ? apres.bonificationDesDefauts(nouveau.pieces[i].defauts!) : null
    if (JSON.stringify(a) !== JSON.stringify(b)) console.log(`    ${p.numero_piece} « ${p.observations} » : ${a ? dire(a) : '-'} → ${b ? dire(b) : '-'}`)
  }
}

// ── 3. The model, on what the code still leaves to it ────

if (process.argv.includes('--modele')) {
  const stateF = arg('state')
  if (!stateF) { console.error('--modele needs --state=<state.json>'); process.exit(1) }
  const st = JSON.parse(fs.readFileSync(stateF, 'utf8')) as Record<string, { versions: Array<{ version: number; model: string; prompt: string; promptsProfils?: Record<string, string> }> }>
  const v6 = st['bl-ennoblisseur'].versions.find((v) => v.version === 6)!
  const neuf = { prompt: BL_PROMPT_V6, promptsProfils: PROMPTS_PROFILS_V6 }
  console.log('\n=== 3. Modèle : consigne v6 stockée → consigne corrigée, sur ce que le code ne lit pas en entier ===')
  let cout = 0
  // As in prod: a few pieces per call (a BL), never all at once. An observation only in
  // --observations has no dyer: MATEL's consigne (most of them). Two tries per consigne, so the
  // model's own noise shows apart from the consigne's effect.
  const aLire = new Map(parDyer)
  for (const o of toutes) if (!aLire.has(o)) aLire.set(o, 'matel')
  const TAILLE = 6, ESSAIS = 2
  let stable = 0, differe = 0
  for (const dyer of [...new Set(aLire.values())]) {
    const profil = profilDe(dyer)
    if (!profil) continue
    const obs = [...aLire].filter(([o, d]) => d === dyer && !apres.analyserDefauts(o).complet).map(([o]) => o)
    if (!obs.length) continue
    console.log(`  ${dyer} : ${obs.length} observation(s) ; consigne stockée (${ESSAIS} essais) → corrigée (${ESSAIS} essais)`)
    const consignes = [partiesDuPrompt(promptDe(profil, v6)).defauts!, partiesDuPrompt(promptDe(profil, neuf)).defauts!]
    for (let k = 0; k < obs.length; k += TAILLE) {
      const pieces = obs.slice(k, k + TAILLE).map((observation, i) => ({ numero_piece: `P${i + 1}`, observation }))
      const lire = async (consigne: string) => {
        const r = await chatJson({ model: v6.model, system: consigne, user: `Pièces et observations :\n\n${JSON.stringify(pieces, null, 1)}`, schemaName: 'defauts_pieces', schema: DEFAUTS_SCHEMA })
        cout += r.usd
        const lus = ((r.data as { pieces?: Array<Record<string, unknown>> }).pieces ?? [])
        return new Map(lus.map((x) => [String(x.numero_piece), x]))
      }
      const lu = (m: Map<string, Record<string, unknown>>, n: string) => {
        const x = m.get(n)
        if (!x) return '-'
        if (x.defauts_a_compter === true) return 'à compter'
        return dire(apres.bonificationDesDefauts(apres.defautsDuModele(x.defauts_ponctuels ?? 0, x.defauts_longs ?? [])!))
      }
      const res: string[][][] = []
      for (const c of consignes) {
        const essais: string[][] = []
        for (let e = 0; e < ESSAIS; e++) { const m = await lire(c); essais.push(pieces.map((p) => lu(m, p.numero_piece))) }
        res.push(essais)
      }
      for (const [i, p] of pieces.entries()) {
        const a = [...new Set(res[0].map((e) => e[i]))], b = [...new Set(res[1].map((e) => e[i]))]
        const pareil = a.length === 1 && b.length === 1 && a[0] === b[0]
        if (pareil) stable++
        else differe++
        console.log(`    ${pareil ? ' ' : '≠'} « ${p.observation} » : ${a.join(' | ')} → ${b.join(' | ')}`)
      }
    }
  }
  console.log(`  ${stable} identiques, ${differe} différentes (ou instables)`)
  console.log(`  coût : ${cout.toFixed(4)} $`)
}
