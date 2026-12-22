// Drafts written by the Tricobot chatbot (Vincent 2026-12-22: Isabelle asks
// for one about a mail, everyone may have some). Its only write:
//
// - ⚠️ A DRAFT, never a send: no function here sends, and none may be added.
//   The person opens it in Gmail, reads it and sends it.
// - Only in a mailbox ticked for the person (the caller checks: boites.ts).
// - Signed by the person who asks, also from contact@.
// - It rewrites only a draft it wrote for that same person, and only while
//   nobody changed it in Gmail (`tricobot_brouillon.message_id`).
//
// ⚠️ Outside production a draft is NEVER written in Gmail, even when the dev
// .env carries the real Google key: it goes to data/gmail-dev/brouillons.json.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { buildMimeMessage } from '../gmail.js'
import { FILS_DEV_FILE } from '../gmail-dev.js'
import {
  creerBrouillonGmail, lireBrouillonGmail, lireFil, remplacerBrouillonGmail,
  type BrouillonGmail, type MessageComplet,
} from '../gmail-reader.js'
import { mpsPg } from '../mps-pg.js'
import { getSignatureForUser } from '../user-profiles.js'

export interface Brouillon {
  id: string
  boite: string
  /** Gmail conversation it sits in. */
  conversation: string
  a: string[]
  cc: string[]
  objet: string
  corps: string
  /** Opens it in Gmail. */
  lien: string
}

export interface DemandeBrouillon {
  boite: string
  /** Answers this conversation; absent = a new mail. */
  conversation?: string
  /** Empty for an answer: the person who wrote last. */
  a: string[]
  cc: string[]
  objet?: string
  corps: string
  /** Rewrites this draft instead of making another. */
  remplace?: string
}

/** A refusal told to Tricobot, which explains it to the person. */
export class BrouillonRefuse extends Error {}

const ADRESSE = /^[^\s@<>,;:"()]+@[^\s@<>,;:"()]+\.[a-z]{2,}$/i

/** The bare addresses of a header (« Nom <a@b.fr>, c@d.fr »). */
export function adresses(entete: string): string[] {
  const out: string[] = []
  // A quoted name may hold a comma or an address: dropped first.
  for (const x of entete.replace(/"[^"]*"/g, '').split(/[,;]/)) {
    const a = (/<([^<>]+)>/.exec(x)?.[1] ?? x).trim().toLowerCase()
    if (ADRESSE.test(a) && !out.includes(a)) out.push(a)
  }
  return out
}

function verifiees(liste: readonly string[]): string[] {
  const out: string[] = []
  for (const x of liste) {
    const [a] = adresses(x)
    if (!a) throw new BrouillonRefuse(`Adresse mail invalide : ${x}`)
    if (!out.includes(a)) out.push(a)
  }
  return out
}

/** One header line: a line break would let a text add headers of its own. */
const uneLigne = (s: string) => s.replace(/[\r\n\t]+/g, ' ').trim()

/** Who an answer goes to: the last mail's sender, or its recipients when we wrote it. */
export function destinatairesReponse(dernier: MessageComplet, boite: string): string[] {
  const ecritParNous = dernier.envoye || adresses(dernier.de).includes(boite)
  const liste = ecritParNous ? adresses(dernier.a) : adresses(dernier.repondreA || dernier.de)
  return liste.filter((a) => a !== boite)
}

export function objetReponse(sujet: string): string {
  const s = uneLigne(sujet)
  return /^re\s*:/i.test(s) ? s : `Re: ${s}`
}

const echapper = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function citer(m: MessageComplet): { texte: string; html: string } {
  const d = new Date(m.date)
  const jour = d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Paris' })
  const heure = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })
  const tete = `Le ${jour} à ${heure}, ${uneLigne(m.de)} a écrit :`
  return {
    texte: `${tete}\r\n${m.texte.split(/\r?\n/).map((l) => `> ${l}`).join('\r\n')}`,
    html:
      `<div class="gmail_quote"><div>${echapper(tete)}</div>` +
      '<blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">' +
      `${echapper(m.texte).replace(/\r?\n/g, '<br>\r\n')}</blockquote></div>`,
  }
}

export function lienGmail(boite: string, b: { threadId: string }, reponse: boolean): string {
  const base = `https://mail.google.com/mail/?authuser=${encodeURIComponent(boite)}`
  return reponse && b.threadId ? `${base}#all/${b.threadId}` : `${base}#drafts`
}

// ── Where a draft is written ─────────────────────────────

interface Depot {
  creer(boite: string, mime: Buffer, threadId?: string): Promise<BrouillonGmail>
  lire(boite: string, id: string): Promise<BrouillonGmail | null>
  remplacer(boite: string, id: string, mime: Buffer, threadId?: string): Promise<BrouillonGmail>
}

const gmail: Depot = { creer: creerBrouillonGmail, lire: lireBrouillonGmail, remplacer: remplacerBrouillonGmail }

const DEV_FILE = path.join(path.dirname(FILS_DEV_FILE), 'brouillons.json')
type EnDev = Record<string, BrouillonGmail & { boite: string; mime: string }>
const lireDev = (): EnDev => {
  try {
    return JSON.parse(fs.readFileSync(DEV_FILE, 'utf8')) as EnDev
  } catch {
    return {}
  }
}
function ecrireDev(boite: string, id: string, mime: Buffer, threadId?: string): BrouillonGmail {
  const b = { id, messageId: `dev-m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, threadId: threadId ?? `dev-t-${id}` }
  fs.mkdirSync(path.dirname(DEV_FILE), { recursive: true })
  fs.writeFileSync(DEV_FILE, JSON.stringify({ ...lireDev(), [id]: { ...b, boite, mime: mime.toString('utf8') } }, null, 2))
  return b
}
const factice: Depot = {
  creer: async (boite, mime, threadId) => ecrireDev(boite, `dev-${Date.now().toString(36)}`, mime, threadId),
  lire: async (_boite, id) => lireDev()[id] ?? null,
  remplacer: async (boite, id, mime, threadId) => ecrireDev(boite, id, mime, threadId),
}

const depot = (): Depot => (process.env.NODE_ENV === 'production' ? gmail : factice)

// ── The one entry point ──────────────────────────────────

export async function ecrireBrouillon(userId: number, d: DemandeBrouillon): Promise<Brouillon> {
  const boite = d.boite.trim().toLowerCase()
  const corps = d.corps.trim()
  if (!corps) throw new BrouillonRefuse('Le texte du brouillon est vide.')

  let a = verifiees(d.a)
  const cc = verifiees(d.cc).filter((x) => x !== boite)
  let objet = uneLigne(d.objet ?? '')

  const ou = depot()
  let conversation = d.conversation
  if (d.remplace) {
    const [connu] = await mpsPg()<{ message_id: string }[]>`
      SELECT message_id FROM tricobot_brouillon
      WHERE boite = ${boite} AND brouillon_id = ${d.remplace} AND idutilisateur = ${userId}`
    if (!connu) throw new BrouillonRefuse('Ce brouillon n’est pas un des tiens pour cette personne et cette boîte : tu ne peux pas le modifier.')
    const actuel = await ou.lire(boite, d.remplace)
    if (!actuel) throw new BrouillonRefuse('Ce brouillon n’existe plus : il a été envoyé ou supprimé. Demande à la personne si elle en veut un nouveau.')
    if (actuel.messageId !== connu.message_id)
      throw new BrouillonRefuse('La personne a modifié ce brouillon dans Gmail : tu ne l’écrases pas. Donne-lui le texte dans ta réponse, ou propose un nouveau brouillon.')
    // A rewritten answer stays in its conversation, whatever the model passed.
    conversation = actuel.threadId
  }

  let dernier: MessageComplet | undefined
  if (conversation) {
    // A draft in the thread (ours, or a person's) is not a mail to answer. A
    // new mail's draft is alone in its thread: nothing to answer there.
    const fil = await lireFil(boite, conversation).catch((err) => {
      if (d.remplace && process.env.NODE_ENV !== 'production') return [] as MessageComplet[]
      throw err
    })
    dernier = fil.filter((m) => !m.libelles.includes('DRAFT')).at(-1)
    if (!dernier && !d.remplace) throw new BrouillonRefuse('Conversation introuvable dans cette boîte.')
  }
  if (dernier) {
    if (!a.length) a = destinatairesReponse(dernier, boite)
    // Gmail keeps an answer in its thread only under the thread's own subject.
    objet = objetReponse(dernier.sujet)
  }
  if (!objet) throw new BrouillonRefuse('Il manque l’objet du mail.')

  const signature = await getSignatureForUser(userId)
  const mime = buildMimeMessage({
    from: boite,
    to: a,
    cc: cc.filter((x) => !a.includes(x)),
    subject: objet,
    body: corps,
    signatureHtml: signature?.html ?? null,
    inlineImages: signature?.html ? signature.inlineImages : [],
    inReplyTo: dernier?.messageId ? uneLigne(dernier.messageId) : undefined,
    citation: dernier ? citer(dernier) : undefined,
  })

  const ecrit = d.remplace ? await ou.remplacer(boite, d.remplace, mime, conversation) : await ou.creer(boite, mime, conversation)
  // The draft exists: losing its row only means it cannot be rewritten later.
  await mpsPg()`
    INSERT INTO tricobot_brouillon (boite, brouillon_id, message_id, idutilisateur)
    VALUES (${boite}, ${ecrit.id}, ${ecrit.messageId}, ${userId})
    ON CONFLICT (boite, brouillon_id) DO UPDATE SET message_id = EXCLUDED.message_id, modifie_le = now()`.catch((err) =>
    console.error('Tricobot draft: row not written', err),
  )
  return {
    id: ecrit.id, boite, conversation: ecrit.threadId, a, cc: cc.filter((x) => !a.includes(x)), objet, corps,
    lien: lienGmail(boite, ecrit, !!dernier),
  }
}
