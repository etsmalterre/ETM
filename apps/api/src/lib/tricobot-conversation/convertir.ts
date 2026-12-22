// An Excel or Word file as text, for the attachments the Tricobot chatbot opens
// in a mail (pieces.ts). The browser's twin, for the documents a person drops
// in the window: apps/web/src/components/tricobot/fichiers.ts.
//
// ⚠️ These files come from outside, and SheetJS 0.18.5 has known flaws on a
// crafted workbook (prototype pollution, endless regex), a zip can also swell
// without end. So the reading runs in a worker thread of its own: its globals
// are not the API's, its memory is capped, and it is killed after a few
// seconds. Never call SheetJS on a mail's attachment outside it.

import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'

const DELAI_MS = 15_000
const MEMOIRE_MO = 384

// Plain JavaScript in a string: a worker file would need two paths (tsx in dev,
// dist in production).
const CODE = `
const { parentPort, workerData } = require('node:worker_threads')
const XLSX = require(workerData.xlsx)

function classeur(octets) {
  const c = XLSX.read(octets, { type: 'array', cellNF: true })
  // SheetJS writes Excel's plain date the American way (12/3/26 for 3 December).
  for (const nom of c.SheetNames) {
    for (const [adresse, x] of Object.entries(c.Sheets[nom])) {
      if (adresse.startsWith('!') || x.t !== 'n' || !XLSX.SSF.is_date(String(x.z ?? ''))) continue
      const v = Math.round(x.v * 1440) / 1440
      x.w = XLSX.SSF.format(v < 1 ? 'hh:mm' : v % 1 ? 'dd/mm/yyyy hh:mm' : 'dd/mm/yyyy', v)
    }
  }
  return c.SheetNames.map((nom) => {
    const csv = XLSX.utils.sheet_to_csv(c.Sheets[nom], { FS: ';', blankrows: false }).replace(/^;+$/gm, '').trim()
    return csv ? 'Feuille « ' + nom + ' »\\n' + csv : ''
  }).filter(Boolean).join('\\n\\n')
}

const ENTITES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decoder = (s) => s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (brut, r) => {
  if (r[0] !== '#') return ENTITES[r]
  const n = r[1] === 'x' ? parseInt(r.slice(2), 16) : parseInt(r.slice(1), 10)
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : brut
})

function word(octets) {
  const partie = XLSX.CFB.find(XLSX.CFB.read(octets, { type: 'array' }), '/word/document.xml')
  if (!partie) throw new Error('no document.xml')
  const xml = new TextDecoder().decode(new Uint8Array(partie.content))
  let out = ''
  let muet = 0 // inside deleted text or the fallback twin of a drawing
  let cellule = 0
  let texte = false
  for (const m of xml.matchAll(/<(\\/?)(?:[A-Za-z0-9]+:)?([A-Za-z]+)([^>]*)>|([^<]+)/g)) {
    if (m[4] !== undefined) { if (texte && !muet) out += decoder(m[4]); continue }
    const fin = m[1] === '/'
    const seul = m[3].endsWith('/')
    const nom = m[2]
    if (nom === 'del' || nom === 'Fallback') { if (!seul) muet += fin ? -1 : 1 }
    else if (nom === 't') texte = !fin && !seul
    else if (muet) continue
    else if (nom === 'tab' && !fin) out += '\\t'
    else if (nom === 'br' && !fin) out += cellule ? ' ' : '\\n'
    else if (nom === 'tc' && !seul) { cellule += fin ? -1 : 1; if (fin) out = out.trimEnd() + '\\t' }
    else if (nom === 'p' && (fin || seul)) out += cellule ? ' ' : '\\n'
    else if (nom === 'tr' && fin) out = out.trimEnd() + '\\n'
  }
  return out.replace(/\\n{3,}/g, '\\n\\n').trim()
}

const octets = new Uint8Array(workerData.octets)
parentPort.postMessage((workerData.genre === 'word' ? word(octets) : classeur(octets)).slice(0, workerData.max))
`

/** The text of a workbook or a .docx, at most `max` characters. Throws when it cannot be read. */
export function convertirEnTexte(octets: Buffer, genre: 'excel' | 'word', max: number): Promise<string> {
  const xlsx = createRequire(import.meta.url).resolve('xlsx')
  return new Promise((ok, ko) => {
    const w = new Worker(CODE, {
      eval: true,
      env: {}, // no key of the API in there
      execArgv: [],
      workerData: { xlsx, genre, max, octets: new Uint8Array(octets) },
      resourceLimits: { maxOldGenerationSizeMb: MEMOIRE_MO },
    })
    const minuterie = setTimeout(() => fin(() => ko(new Error('conversion too long'))), DELAI_MS)
    let fini = false
    const fin = (suite: () => void) => {
      if (fini) return
      fini = true
      clearTimeout(minuterie)
      void w.terminate()
      suite()
    }
    w.once('message', (t: string) => fin(() => ok(t)))
    w.once('error', (err) => fin(() => ko(err)))
    w.once('exit', () => fin(() => ko(new Error('conversion stopped'))))
  })
}
