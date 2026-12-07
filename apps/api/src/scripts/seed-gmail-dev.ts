// Writes the DEV Gmail fixture data/gmail-dev/fils.json from the Triage runs
// (data/agents/runs-triage.json), so the console's Triage window shows a thread
// without any Google key (lib/gmail-dev.ts serves it, never in production).
//
//   npx tsx src/scripts/seed-gmail-dev.ts        (from apps/api)
//
// Per run: the triaged message (the run's ids, sender, subject, date, extract),
// plus 0 to 3 invented messages, deterministic per message id: older exchanges
// between contact@ and the sender, sometimes a reply AFTER the triaged one,
// sometimes fake attachments. Short neutral French texts; no data beyond what
// the run already holds.
//
// Each invented RECEIVED message also gets a fake Triage run appended to
// data/agents/runs-triage.json (id `seed-<message id>`, its marker): every run
// launch removes the previous fake runs first, real runs are never changed.
// A copy runs-triage.json.bak is kept before the first write. Run it with the
// dev API idle on the Triage (no correction in flight): the store's queue is
// in-process only.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { AGENTS_DIR } from '../lib/agents/store.js'
import { FILS_DEV_FILE } from '../lib/gmail-dev.js'
import type { MessageComplet, PieceJointeInfo } from '../lib/gmail-reader.js'
import type { AgentRun } from '../lib/agents/store.js'
import { CLES_CATEGORIES } from '../lib/agents/triage/categories.js'

const CONTACT = 'Ets Malterre <contact@etsmalterre.com>'

interface ResultatLu { a?: string; cc?: string; extrait?: string; piecesJointes?: string[]; categories?: string[]; expediteur?: { adresse: string } }

const PREFIXE_FACTICE = 'seed-'
const estFactice = (r: AgentRun) => r.id.startsWith(PREFIXE_FACTICE)

/** Deterministic pseudo-random sequence seeded on a string. */
function hasard(graine: string): () => number {
  let i = 0
  return () => createHash('sha256').update(`${graine}:${i++}`).digest().readUInt32BE(0) / 0x1_0000_0000
}

const AVANT = [
  'Bonjour,\n\nPouvez-vous nous indiquer où en est ce dossier ?\n\nCordialement,',
  'Bonjour,\n\nVous trouverez ci-joint les éléments demandés.\n\nBonne journée,',
  'Bonjour,\n\nMerci pour votre retour, nous revenons vers vous rapidement.\n\nCordialement,',
  'Bonjour,\n\nNous vous confirmons la bonne réception de votre message.\n\nBien à vous,',
]
const APRES = [
  'Bonjour,\n\nBien reçu, merci.\n\nCordialement,',
  'Bonjour,\n\nNous traitons votre demande et revenons vers vous dans la journée.\n\nBonne journée,',
  'Merci, c’est noté.',
]

function mimeDe(nom: string): string {
  const ext = path.extname(nom).toLowerCase()
  if (ext === '.pdf') return 'application/pdf'
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  if (ext === '.xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  return 'application/octet-stream'
}

/** attachmentId = « nom|mimeType »: lib/gmail-dev.ts rebuilds a fake file from it. */
function piece(nom: string, taille: number): PieceJointeInfo {
  const mimeType = mimeDe(nom)
  return { nom, mimeType, attachmentId: `${nom}|${mimeType}`, taille }
}

function message(m: Omit<MessageComplet, 'libelles' | 'cc'> & { cc?: string }): MessageComplet {
  return { cc: '', libelles: m.envoye ? ['SENT'] : ['INBOX'], ...m }
}

const RUNS_FILE = path.join(AGENTS_DIR, 'runs-triage.json')
const tous = JSON.parse(fs.readFileSync(RUNS_FILE, 'utf8')) as AgentRun[]
const runs = tous.filter((r) => !estFactice(r))
const fils: Record<string, MessageComplet[]> = {}
const factices: AgentRun[] = []

/** A fake Triage run for an invented received message, shaped on the thread's real run. */
function runFactice(reel: AgentRun, m: MessageComplet, triees: string[], r: () => number): AgentRun {
  // Mostly the thread's own categories, sometimes another one of the catalog.
  const categories = triees.length && r() < 0.7 ? triees : [CLES_CATEGORIES[Math.floor(r() * CLES_CATEGORIES.length)]!]
  const memeExpediteur = reel.message?.de === m.de
  return {
    id: `${PREFIXE_FACTICE}${m.id}`, slug: 'triage', createdAt: m.date, source: reel.source, mode: reel.mode, lancePar: null,
    message: { id: m.id, threadId: m.threadId, de: m.de, sujet: m.sujet, date: m.date },
    fichiers: [], version: reel.version, model: reel.model, statut: 'trie',
    resultat: {
      expediteur: memeExpediteur ? reel.resultat.expediteur : { adresse: m.de.replace(/^.*<|>.*$/g, '').toLowerCase(), organisation: null },
      a: m.a, cc: m.cc, piecesJointes: m.piecesJointes.map((p) => p.nom), extrait: m.texte.slice(0, 200),
      raison: 'Run factice (seed dev).', categoriesAgent: categories, categories,
      sousCategories: Object.fromEntries(categories.map((c) => [c, null])),
      transmissions: [], libelles: [], erreurLibelles: null, corrections: [],
    },
    resume: `${categories.join(', ')} : ${m.sujet}`, coutUsd: 0, dureeMs: 0,
  }
}

for (const run of runs) {
  const m = run.message
  if (!m?.threadId || !m.id) continue
  const resultat = run.resultat as ResultatLu
  const r = hasard(m.id)
  const deContact = /contact@etsmalterre\.com/i.test(m.de)
  const autre = deContact ? (resultat.a?.split(',')[0]?.trim() || 'Correspondant <correspondant@exemple.fr>') : m.de
  const sujetSansRe = m.sujet.replace(/^((re|tr|fwd?)\s*:\s*)+/i, '')
  const t = Date.parse(m.date) || Date.now()

  const trie = message({
    id: m.id, threadId: m.threadId, de: m.de, a: resultat.a || (deContact ? autre : CONTACT),
    cc: resultat.cc ?? '', sujet: m.sujet, date: m.date, envoye: deContact,
    texte: resultat.extrait?.trim() || 'Bonjour,\n\nVeuillez trouver ci-joint notre document.\n\nCordialement,',
    piecesJointes: (resultat.piecesJointes ?? []).map((nom) => piece(nom, 20_000 + Math.floor(r() * 200_000))),
  })

  const fil: MessageComplet[] = []
  const x = r()
  // About one thread in four keeps the triaged message alone.
  const nbAvant = x < 0.25 ? 0 : 1 + Math.floor(r() * 2)
  for (let k = nbAvant; k >= 1; k--) {
    // Alternate senders, the message just before the triaged one from the other side.
    const deNous = k % 2 === 1 ? !deContact : deContact
    fil.push(message({
      id: `${m.id}-a${k}`, threadId: m.threadId,
      de: deNous ? CONTACT : autre, a: deNous ? autre : CONTACT,
      sujet: k === nbAvant ? sujetSansRe : `RE: ${sujetSansRe}`,
      date: new Date(t - k * (3 + Math.floor(r() * 48)) * 3_600_000).toISOString(),
      envoye: deNous, texte: AVANT[Math.floor(r() * AVANT.length)]!,
      piecesJointes: r() < 0.2 ? [piece(`document-${k}.pdf`, 15_000 + Math.floor(r() * 100_000))] : [],
    }))
  }
  fil.push(trie)
  // About one thread in five: the triaged message is not the last one.
  if (x >= 0.25 && r() < 0.25) {
    fil.push(message({
      id: `${m.id}-p1`, threadId: m.threadId,
      de: deContact ? autre : CONTACT, a: deContact ? CONTACT : autre,
      sujet: `RE: ${sujetSansRe}`, date: new Date(t + (1 + Math.floor(r() * 6)) * 3_600_000).toISOString(),
      envoye: !deContact, texte: APRES[Math.floor(r() * APRES.length)]!, piecesJointes: [],
    }))
  }
  for (const x of fil) if (x !== trie && !x.envoye) factices.push(runFactice(run, x, resultat.categories ?? [], r))
  // Two runs may share a thread: merge, oldest first, no duplicate id.
  const deja = fils[m.threadId] ?? []
  const parId = new Map([...deja, ...fil].map((y) => [y.id, y]))
  fils[m.threadId] = [...parId.values()].sort((a, b) => a.date.localeCompare(b.date))
}

fs.mkdirSync(path.dirname(FILS_DEV_FILE), { recursive: true })
fs.writeFileSync(FILS_DEV_FILE, JSON.stringify(fils, null, 1))
const nbMessages = Object.values(fils).reduce((s, f) => s + f.length, 0)
console.log(`${Object.keys(fils).length} fils, ${nbMessages} messages → ${FILS_DEV_FILE}`)

// Fake runs: the real runs untouched and in their order, the fakes slotted in
// by date (the store keeps runs oldest first): a merge, never a re-sort of the real ones.
if (!fs.existsSync(`${RUNS_FILE}.bak`)) fs.copyFileSync(RUNS_FILE, `${RUNS_FILE}.bak`)
const reels = new Set(runs.map((x) => x.message?.id))
const ajout = [...new Map(factices.filter((f) => !reels.has(f.message!.id)).map((f) => [f.id, f])).values()]
ajout.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
const sortie: AgentRun[] = []
let k = 0
for (const x of runs) {
  while (k < ajout.length && ajout[k]!.createdAt < x.createdAt) sortie.push(ajout[k++]!)
  sortie.push(x)
}
sortie.push(...ajout.slice(k))
const tmp = `${RUNS_FILE}.${process.pid}.tmp`
fs.writeFileSync(tmp, JSON.stringify(sortie, null, 1))
fs.renameSync(tmp, RUNS_FILE)
console.log(`${runs.length} runs réels gardés, ${tous.length - runs.length} runs factices retirés, ${ajout.length} écrits → ${RUNS_FILE}`)
