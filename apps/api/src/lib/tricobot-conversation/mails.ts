// Tricobot's two mail readings (feature ia-general): search a mailbox, read a
// conversation. Read-only, through lib/gmail-reader.ts (the company's Google
// service account, the same that reads the Triage's mailboxes). Which
// mailbox is allowed is decided by the caller (boites.ts), never here.
//
// In dev there is no Google key (a dev API must never hold one): the search
// and the reading answer from the fake threads of data/gmail-dev/fils.json.

import * as fs from 'node:fs'
import { listePieces } from './pieces.js'
import { gmailDevActif, FILS_DEV_FILE } from '../gmail-dev.js'
import { listerMessages, lireFil, lireMessage, sansCitation, type MessageComplet } from '../gmail-reader.js'

// Bounded for cost: the first real try (2026-12-22) read 31 things, 173 k tokens.
const RESULTATS_MAX = 10
const MESSAGES_MAX = 6
const TEXTE_MAX = 1_500

export interface MailTrouve {
  conversation: string
  date: string
  de: string
  sujet: string
}

function filsDev(): Record<string, MessageComplet[]> {
  try {
    return JSON.parse(fs.readFileSync(FILS_DEV_FILE, 'utf8'))
  } catch {
    return {}
  }
}

/** Mails matching a Gmail search (the syntax of Gmail's search bar), newest first. */
export async function chercherMails(boite: string, recherche: string): Promise<MailTrouve[]> {
  if (gmailDevActif()) {
    const mots = recherche.toLowerCase().split(/\s+/).filter((m) => m && !m.includes(':'))
    const out: MailTrouve[] = []
    for (const [id, fil] of Object.entries(filsDev())) {
      const m = fil[fil.length - 1]
      if (!m) continue
      const texte = fil.map((x) => `${x.de} ${x.sujet} ${x.texte}`).join(' ').toLowerCase()
      if (mots.every((w) => texte.includes(w))) out.push({ conversation: id, date: m.date, de: m.de, sujet: m.sujet })
    }
    return out.sort((a, b) => b.date.localeCompare(a.date)).slice(0, RESULTATS_MAX)
  }
  const ids = await listerMessages(boite, recherche, RESULTATS_MAX)
  const infos = await Promise.all(ids.map((id) => lireMessage(boite, id)))
  // One line per conversation, its newest message.
  const vus = new Set<string>()
  return infos
    .filter((m) => (vus.has(m.threadId) ? false : (vus.add(m.threadId), true)))
    .map((m) => ({ conversation: m.threadId, date: m.date, de: m.de, sujet: m.sujet }))
}

/** A conversation, oldest first, each message without the quoted history. */
export async function lireConversation(boite: string, conversation: string): Promise<string> {
  const fil = await lireFil(boite, conversation)
  const garde = fil.slice(-MESSAGES_MAX)
  const lignes = garde.map((m) => {
    const brouillon = m.libelles.includes('DRAFT')
    const corps = sansCitation(m.texte)
    const texte = corps.length > TEXTE_MAX ? `${corps.slice(0, TEXTE_MAX)}… [coupé]` : corps
    const pieces = listePieces(m)
    const pj = pieces.length ? `\nPièces jointes : ${pieces.map(({ ref, piece }) => `${piece.nom} [référence ${ref}]`).join(', ')}` : ''
    return `— ${m.date.slice(0, 16).replace('T', ' ')} · De : ${m.de} · À : ${m.a}${m.cc ? ` · Cc : ${m.cc}` : ''}${brouillon ? ' (brouillon, pas envoyé)' : m.envoye ? ' (envoyé)' : ''}\nSujet : ${m.sujet}\n${texte}${pj}`
  })
  const avant = fil.length > garde.length ? `(${fil.length - garde.length} messages plus anciens non montrés)\n\n` : ''
  return avant + lignes.join('\n\n')
}
