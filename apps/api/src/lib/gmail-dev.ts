// DEV ONLY: fake Gmail threads for lib/gmail-reader.ts when there is no
// service-account key (a dev API must never hold one: it could send real mails).
//
// Active when NODE_ENV !== 'production' AND GOOGLE_SERVICE_ACCOUNT_KEY_FILE is
// unset. Threads come from data/gmail-dev/fils.json (gitignored with data/),
// written by src/scripts/seed-gmail-dev.ts from the Triage runs:
// { [threadId]: MessageComplet[] }, oldest first. A thread missing from the
// fixture fails like Gmail without a key would.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { MessageComplet } from './gmail-reader.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const FILS_DEV_FILE = path.resolve(__dirname, '../../data/gmail-dev/fils.json')

export function gmailDevActif(): boolean {
  return process.env.NODE_ENV !== 'production' && !process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE
}

/** Read on every call: re-running the seed needs no API restart. */
export function lireFilDev(threadId: string): MessageComplet[] {
  let fils: Record<string, MessageComplet[]> = {}
  try { fils = JSON.parse(fs.readFileSync(FILS_DEV_FILE, 'utf8')) } catch { /* no fixture yet */ }
  const fil = fils[threadId]
  if (!fil) throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY_FILE is not set (fil absent du fixture dev data/gmail-dev/fils.json)')
  return fil
}

/** A minimal one-page PDF saying it is fake, or plain text for other types. */
export function pieceJointeDev(nom: string, mimeType: string): Buffer {
  if (mimeType !== 'application/pdf') return Buffer.from(`Pièce jointe factice (dev) : ${nom}\n`, 'utf8')
  const texte = `Piece jointe factice (dev) : ${nom.replace(/[^\x20-\x7e]/g, '_').replace(/[()\\]/g, '_')}`
  const flux = `BT /F1 14 Tf 60 760 Td (${texte}) Tj ET`
  const objets = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${flux.length} >>\nstream\n${flux}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objets.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = pdf.length
  pdf += `xref\n0 ${objets.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) pdf += `${String(o).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}
