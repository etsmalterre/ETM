// Backtest of BL v6 on the runs already acquired (2026-12-09). Nothing is
// written. v6 is the first prompt change since v1: every stored OCR text is read
// again by the model with the v5 prompts AND the v6 prompts, today, so the two
// readings differ by the prompt alone (the stored reading may differ from both:
// the model behind « mistral-small-latest » moved since). Then:
//
//   1. Reading: what the v6 prompt changes in what v5 read (order, bordereau,
//      pieces, weights, lengths, observations, totals). Expected: nothing.
//   2. Decisions: the code before (another checkout, --avant) on the stored
//      reading, and this code on the v6 reading, on the same database. Expected:
//      the same decisions, but TAD's combined rolls and the defects to count.
//   3. Defects: what the model counted against the code's own reading of the
//      same observation (lib/bonification.ts lireDefauts), piece by piece.
//   4. The truth: the rolls MATEL measured by hand for Simone Pérèle (prod
//      data/etiquettes-sp.json: tare = defects, brut − net = bonification).
//
//   node --env-file=.env.development --import tsx src/scripts/backtest-bl-v6.ts <runs-bl-ennoblisseur.json>
//        --avant=<checkout>/apps/api/src --etiquettes=<etiquettes-sp.json> --cache=<lectures.json>
//
// Costs one small model call per page and prompt (~0,002 $); --cache keeps the
// readings, so a second run calls nothing.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { closeConnection, query } from '../lib/hfsql-auto.js'
import { chatJson } from '../lib/mistral.js'
import {
  BL_PROMPT_V1, BL_PROMPT_V6, controlerExtraction, estBloquant, fusionnerPages, normaliserExtraction, partiesDuPrompt,
  type BlExtraction, type Controle,
} from '../lib/agents/bl-extraction.js'
import { PROMPTS_PROFILS_V6, profilDe, promptDe, reglesDe, type TypeDocument } from '../lib/agents/bl-profils.js'
import { cleDeLigne, piecesComparees, poidsEcrit, resoudreBl, type Resolution } from '../lib/agents/bl-ennoblisseur-db.js'
import { lireDefautsDesPieces, messageCommentaire } from '../lib/agents/bl-ennoblisseur.js'
import { bonificationDesDefauts, lireDefauts } from '../lib/bonification.js'

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const fichier = process.argv[2]
const avantDir = arg('avant')
const cacheF = arg('cache')
const etiquettesF = arg('etiquettes')
if (!fichier || !avantDir || !cacheF) {
  console.error('usage: backtest-bl-v6.ts <runs.json> --avant=<checkout>/apps/api/src --cache=<file> [--etiquettes=<file>]')
  process.exit(1)
}
const charger = (f: string) => import(pathToFileURL(path.join(avantDir, 'lib/agents', f)).href)
const avant = {
  db: (await charger('bl-ennoblisseur-db.ts')) as { resoudreBl: (e: BlExtraction, p: unknown, t: TypeDocument, o?: unknown) => Promise<Resolution> },
  ex: (await charger('bl-extraction.ts')) as { controlerExtraction: typeof controlerExtraction; estBloquant: typeof estBloquant },
  pr: (await charger('bl-profils.ts')) as { profilDe: typeof profilDe; reglesDe: (p: unknown) => ReturnType<typeof reglesDe> },
}

interface RunLu {
  id: string; createdAt: string; version: number; statut: string; mode: string; source: string; competence?: string; resume: string
  evaluation?: { note: string; commentaire?: string } | null
  resultat: {
    profil?: string | null; typeDocument?: TypeDocument | null; extraction?: BlExtraction | null; resolution?: Partial<Resolution> | null; controles?: Controle[]
    pages?: Array<{ ocr: string | null }>
  }
}
const runs = (JSON.parse(fs.readFileSync(fichier, 'utf8')) as RunLu[])
  .filter((r) => (r.competence ?? 'bl') === 'bl' && r.resultat?.extraction && r.resultat.profil && r.source !== 'essai_manuel'
    && (r.resultat.pages ?? []).length > 0 && (r.resultat.pages ?? []).every((p) => p.ocr))

// ── Readings (model), cached ─────────────────────────────

/** v5 and v6 read each page; d6 = the v6 document once its defects are counted (a second call). */
type Lectures = Record<string, { v5: unknown[]; v6: unknown[]; d6?: BlExtraction }>
const cache: Lectures = fs.existsSync(cacheF) ? JSON.parse(fs.readFileSync(cacheF, 'utf8')) : {}
const V5 = { prompt: BL_PROMPT_V1 }
const V6 = { prompt: BL_PROMPT_V6, promptsProfils: PROMPTS_PROFILS_V6 }
let cout = 0
async function lirePage(ocr: string, cle: string, type: TypeDocument, v: { prompt: string; promptsProfils?: Record<string, string> }): Promise<unknown> {
  const profil = profilDe(cle)!
  const prompt = partiesDuPrompt(promptDe(profil, v)).lecture
  for (let essai = 1; ; essai++) {
    try {
      const r = await chatJson({
        model: 'mistral-small-latest', system: prompt,
        user: `Texte OCR du ${type === 'mise_a_dispo' ? 'document' : 'BL'} :\n\n${ocr}`,
        schemaName: 'bordereau_livraison', schema: profil.schema,
      })
      cout += r.usd
      return r.data
    } catch (err) {
      if (essai >= 4) throw err
      await new Promise((ok) => setTimeout(ok, 2000 * essai))
    }
  }
}
const aLire = runs.filter((r) => !cache[r.id]?.d6)
console.log(`${runs.length} BL lus en production ayant leur texte OCR, ${aLire.length} à relire par le modèle (v5 et v6)…`)
for (let i = 0; i < aLire.length; i += 4) {
  await Promise.all(aLire.slice(i, i + 4).map(async (r) => {
    const cle = r.resultat.profil!
    const type = r.resultat.typeDocument ?? 'bl'
    const ocrs = r.resultat.pages!.map((p) => p.ocr!)
    const v5 = cache[r.id]?.v5 ?? await Promise.all(ocrs.map((o) => lirePage(o, cle, type, V5)))
    const v6 = cache[r.id]?.v6 && cache[r.id].v6.length && !('defauts_ponctuels' in ((cache[r.id].v6[0] as { pieces?: object[] }).pieces?.[0] ?? {}))
      ? cache[r.id].v6 : await Promise.all(ocrs.map((o) => lirePage(o, cle, type, V6)))
    const consigne = partiesDuPrompt(promptDe(profilDe(cle)!, V6)).defauts!
    let d6: BlExtraction | undefined
    for (let essai = 1; !d6; essai++) {
      try {
        const c = await lireDefautsDesPieces(fusionnerPages(v6.map(normaliserExtraction), () => 'un')[0], consigne, process.env.MODELE_DEFAUTS ?? 'mistral-small-latest')
        cout += c.usd
        d6 = c.extraction
      } catch (err) {
        if (essai >= 4) throw err
        await new Promise((ok) => setTimeout(ok, 2000 * essai))
      }
    }
    cache[r.id] = { v5, v6, d6 }
  }))
  fs.writeFileSync(cacheF, JSON.stringify(cache))
  process.stdout.write(`\r  ${Math.min(i + 4, aLire.length)}/${aLire.length} · ${cout.toFixed(3)} $`)
}
console.log('')

/** One document per run: its pages merged, as the run did. */
const document = (pages: unknown[]): BlExtraction => fusionnerPages(pages.map(normaliserExtraction), () => 'un')[0]

// ── 1. Reading ───────────────────────────────────────────

/** What v5 and v6 both read, without the defects. */
const lu = (e: BlExtraction) => ({
  commande: e.numero_commande, bordereau: e.numero_bordereau, ligne: e.ligne, of: e.numero_of ?? '', destinataire: e.destinataire ?? '',
  totaux: [e.nombre_pieces, e.poids_total, e.metrage_total],
  pieces: e.pieces.map((p) => [p.numero_piece, p.poids, p.metrage, p.observations]),
})
const pareil = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
/** Where two readings part, in a few words. */
function ecart(a: BlExtraction, b: BlExtraction): string[] {
  const x = lu(a), y = lu(b), out: string[] = []
  for (const k of ['commande', 'bordereau', 'ligne', 'of', 'destinataire', 'totaux'] as const) {
    if (!pareil(x[k], y[k])) out.push(`${k} ${JSON.stringify(x[k])} → ${JSON.stringify(y[k])}`)
  }
  if (x.pieces.length !== y.pieces.length) out.push(`${x.pieces.length} → ${y.pieces.length} pièces`)
  x.pieces.forEach((p, i) => {
    const q = y.pieces[i]
    if (q && !pareil(p, q)) out.push(`pièce ${JSON.stringify(p)} → ${JSON.stringify(q)}`)
  })
  return out
}

console.log(`\n══ 1. Lecture : le prompt v6 face au prompt v5, même modèle, même texte OCR (${runs.length} documents) ══`)
const lecture = { identiques: 0, observationsSeules: 0, autres: 0, v5CommeStocke: 0, v6CommeStocke: 0 }
const parProfil: Record<string, { n: number; identiques: number }> = {}
for (const r of runs) {
  const v5 = document(cache[r.id].v5)
  const v6 = document(cache[r.id].v6)
  const stocke = r.resultat.extraction!
  if (pareil(lu(v5), lu(stocke))) lecture.v5CommeStocke++
  if (pareil(lu(v6), lu(stocke))) lecture.v6CommeStocke++
  const p = (parProfil[`${r.resultat.profil}/${r.resultat.typeDocument ?? 'bl'}`] ??= { n: 0, identiques: 0 })
  p.n++
  const d = ecart(v5, v6)
  if (d.length === 0) { lecture.identiques++; p.identiques++; continue }
  const sansObs = pareil({ ...lu(v5), pieces: lu(v5).pieces.map((x) => x.slice(0, 3)) }, { ...lu(v6), pieces: lu(v6).pieces.map((x) => x.slice(0, 3)) })
  if (sansObs) lecture.observationsSeules++
  else lecture.autres++
  console.log(`── ${r.createdAt.slice(0, 10)} ${r.resultat.profil} ${stocke.numero_bordereau || stocke.numero_of} (${r.id})${sansObs ? ' [observations seules]' : ''}`)
  for (const l of d.slice(0, 8)) console.log(`     ${l}`)
}
console.log(`identiques : ${lecture.identiques} · seules les observations diffèrent : ${lecture.observationsSeules} · autres différences : ${lecture.autres}`)
console.log(`bruit du modèle : v5 d’aujourd’hui = lecture stockée sur ${lecture.v5CommeStocke}/${runs.length}, v6 = lecture stockée sur ${lecture.v6CommeStocke}/${runs.length}`)
console.log('par ennoblisseur / document :', JSON.stringify(parProfil))

// ── 2. Decisions ─────────────────────────────────────────

type Decision = 'ecrit' | 'deja_importe' | 'a_verifier'
interface Issue { decision: Decision; controles: Controle[]; resolution: Resolution | null }
const decider = (e: BlExtraction, controles: Controle[], resolution: Resolution | null, ecritPoids: (p: number | null) => number, bloquant: typeof estBloquant): Decision => {
  if (bloquant(controles)) return 'a_verifier'
  const deja = new Set(resolution?.dejaImportees ?? [])
  return piecesComparees(e.pieces, resolution?.roules).every((p) => deja.has(cleDeLigne(p.numero_piece, ecritPoids(p.poids), p.metrage))) ? 'deja_importe' : 'ecrit'
}
const commentaireDe = (r: RunLu): Controle[] => {
  const profil = profilDe(r.resultat.profil!)!
  const c = profil.commentaire?.((r.resultat.pages ?? []).map((p) => p.ocr ?? '').join('\n')) ?? null
  return c ? [{ code: 'commentaire_entete', gravite: 'avertissement', message: messageCommentaire(profil.nom, c) }] : []
}
async function ancien(r: RunLu): Promise<Issue> {
  const e = r.resultat.extraction!
  const profil = avant.pr.profilDe(r.resultat.profil!)!
  const controles = [...avant.ex.controlerExtraction(e, avant.pr.reglesDe(profil)), ...commentaireDe(r)]
  const resolution = await avant.db.resoudreBl(e, profil, r.resultat.typeDocument ?? 'bl', { commandeIllisible: controles.some((c) => c.code === 'commande_format') })
  controles.push(...resolution.controles)
  return { decision: decider(e, controles, resolution, (p) => poidsEcrit(profilDe(r.resultat.profil!)!, p), avant.ex.estBloquant), controles, resolution }
}
async function nouveau(r: RunLu, e: BlExtraction): Promise<Issue> {
  const profil = profilDe(r.resultat.profil!)!
  const type = r.resultat.typeDocument ?? 'bl'
  const controles = [...controlerExtraction(e, reglesDe(profil, type)), ...commentaireDe(r)]
  const resolution = await resoudreBl(e, profil, type, { commandeIllisible: controles.some((c) => c.code === 'commande_format') })
  controles.push(...resolution.controles)
  return { decision: decider(e, controles, resolution, (p) => poidsEcrit(profil, p), estBloquant), controles, resolution }
}
const codes = (cs: Controle[]) => cs.map((c) => `${c.gravite === 'bloquant' ? '⛔' : '⚠'}${c.code}`).sort().join(' ')
const montrer = (x: Issue) => [`${x.decision} · commande ${x.resolution?.commandeId ?? '—'} · ligne ${x.resolution?.ligneId ?? '—'} · lot ${x.resolution?.lot || '—'}`,
  ...x.controles.map((c) => `       ${c.gravite === 'bloquant' ? '⛔' : '⚠'} ${c.code} : ${c.message.slice(0, 260)}`)]

for (const [titre, lecture6] of [
  ['2a. Le code seul : ancien et nouveau code sur la lecture stockée', false],
  ['2b. La v6 entière : ancien code sur la lecture stockée, nouveau code sur la lecture v6', true],
] as const) {
  console.log(`\n══ ${titre} (base d’aujourd’hui) ══`)
  const transitions: Record<string, number> = {}
  let memes = 0
  for (const r of runs) {
    const a = await ancien(r)
    const n = await nouveau(r, lecture6 ? cache[r.id].d6! : r.resultat.extraction!)
    const t = `${a.decision} → ${n.decision}`
    transitions[t] = (transitions[t] ?? 0) + 1
    if (a.decision === n.decision && codes(a.controles) === codes(n.controles)) { memes++; continue }
    console.log(`── ${r.createdAt.slice(0, 10)} v${r.version} ${r.resultat.profil} ${r.id} · à l’époque ${r.statut}${r.evaluation ? ` (${r.evaluation.note})` : ''} · ${r.resume.slice(0, 100)}`)
    console.log(`   AVANT  ${montrer(a).join('\n')}`)
    console.log(`   APRÈS  ${montrer(n).join('\n')}`)
  }
  console.log(`même décision et mêmes contrôles : ${memes}/${runs.length}`)
  console.log('décisions (avant → après) :', JSON.stringify(transitions))
}

// ── 3. Defects: the model against the code's reading ─────

console.log('\n══ 3. Défauts : ce que le modèle compte (v6) face à la lecture de l’observation par le code ══')
const def = { pieces: 0, sansObservation: 0, accord: 0, desaccord: 0, aCompter: 0, sansChamps: 0 }
const desaccords: string[] = []
const aCompter: string[] = []
const parEnnoblisseur: Record<string, { pieces: number; accord: number }> = {}
const vues = new Set<string>()
for (const r of runs) {
  const e = cache[r.id].d6!
  for (const p of e.pieces) {
    // One observation per piece and dyer (a BL re-read twice counts once).
    const k = `${r.resultat.profil}|${p.numero_piece}|${p.observations}`
    if (vues.has(k)) continue
    vues.add(k)
    def.pieces++
    const pe = (parEnnoblisseur[r.resultat.profil!] ??= { pieces: 0, accord: 0 })
    pe.pieces++
    if (!p.defauts) { def.sansChamps++; continue }
    const m = bonificationDesDefauts(p.defauts)
    const c = lireDefauts(p.observations)
    if (p.defauts_a_compter) { def.aCompter++; aCompter.push(`   ${r.resultat.profil} ${p.numero_piece} « ${p.observations} » → modèle ${m.nbDefauts} / ${m.bonificationMl} m`) }
    if (!p.observations) def.sansObservation++
    if (m.nbDefauts === c.nbDefauts && Math.abs(m.bonificationMl - c.bonificationMl) < 0.005) { def.accord++; pe.accord++; continue }
    def.desaccord++
    desaccords.push(`   ${r.resultat.profil} ${p.numero_piece.padEnd(9)} « ${p.observations} » : modèle ${m.nbDefauts} défauts ${m.bonificationMl} m ${JSON.stringify(p.defauts)} · code ${c.nbDefauts} défauts ${c.bonificationMl} m${p.defauts_a_compter ? ' · à compter' : ''}`)
  }
}
console.log(JSON.stringify(def), JSON.stringify(parEnnoblisseur))
console.log(`── désaccords (${desaccords.length}) ──`)
for (const d of desaccords) console.log(d)
console.log(`── défauts à compter (${aCompter.length}) ──`)
for (const d of aCompter) console.log(d)

// ── 4. The truth: MATEL's hand measures ──────────────────

if (etiquettesF) {
  const sp = JSON.parse(fs.readFileSync(etiquettesF, 'utf8')) as { rolls: Record<string, { brut: number | null; net: number | null; tare: number | null }> }
  const ids = Object.keys(sp.rolls).map(Number).filter((n) => n > 0)
  const finis = new Map<string, { id: number; obs: string }>()
  for (let i = 0; i < ids.length; i += 50) {
    for (const f of await query<{ IDstock_fini: number; numero: string; observation_sst: string | null }>(
      `SELECT IDstock_fini, numero, observation_sst FROM stock_fini WHERE IDstock_fini IN (${ids.slice(i, i + 50).join(',')})`,
    )) finis.set(String(f.numero).trim(), { id: Number(f.IDstock_fini), obs: String(f.observation_sst ?? '').trim() })
  }
  const mesures = [...finis].map(([numero, f]) => ({ numero, obs: f.obs, ...sp.rolls[String(f.id)] }))
    .filter((m) => m.tare != null && m.brut != null && m.net != null)
  const r2 = (n: number) => Math.round(n * 100) / 100
  console.log(`\n══ 4. La vérité : ${mesures.length} rouleaux mesurés à la main par MATEL (tare, brut − net) ══`)
  // The code's rule on every one of them (the reception's fallback).
  const regle = { juste: 0, faux: [] as string[] }
  for (const m of mesures) {
    const c = lireDefauts(m.obs)
    if (c.nbDefauts === m.tare && Math.abs(c.bonificationMl - r2(m.brut! - m.net!)) < 0.051) regle.juste++
    else regle.faux.push(`   ${m.numero} « ${m.obs} » : MATEL ${m.tare} défauts ${r2(m.brut! - m.net!)} m · code ${c.nbDefauts} / ${c.bonificationMl} m`)
  }
  console.log(`règle du code (lecture de l’observation) : juste sur ${regle.juste}/${mesures.length}`)
  for (const f of regle.faux) console.log(f)
  // Tricobot v6 on those whose BL is among the runs.
  const v6ParPiece = new Map<string, { obs: string; defauts: ReturnType<typeof bonificationDesDefauts> | null }>()
  for (const r of runs.filter((x) => x.resultat.profil === 'matel')) {
    for (const p of cache[r.id].d6!.pieces) v6ParPiece.set(p.numero_piece, { obs: p.observations, defauts: p.defauts ? bonificationDesDefauts(p.defauts) : null })
  }
  const tb = { n: 0, juste: 0, faux: [] as string[] }
  for (const m of mesures) {
    const v = v6ParPiece.get(m.numero)
    if (!v?.defauts) continue
    tb.n++
    if (v.defauts.nbDefauts === m.tare && Math.abs(v.defauts.bonificationMl - r2(m.brut! - m.net!)) < 0.051) tb.juste++
    else tb.faux.push(`   ${m.numero} « ${v.obs} » : MATEL ${m.tare} défauts ${r2(m.brut! - m.net!)} m · Tricobot v6 ${v.defauts.nbDefauts} / ${v.defauts.bonificationMl} m`)
  }
  console.log(`Tricobot v6 (rouleaux dont le BL est dans les exécutions) : juste sur ${tb.juste}/${tb.n}`)
  for (const f of tb.faux) console.log(f)
}

console.log(`\ncoût des lectures de ce passage : ${cout.toFixed(3)} $`)
await closeConnection()
process.exit(0)
