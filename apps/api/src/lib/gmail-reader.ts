// Gmail READ side — list a mailbox, fetch messages and their attachments, and
// label them. Same service account + domain-wide delegation as lib/gmail.ts
// (send), but a separate scope and client cache.
//
// ⚠️ Needs https://www.googleapis.com/auth/gmail.modify authorised for the
// service account's client ID in Google Admin (Sécurité › Contrôle des API ›
// Délégation au niveau du domaine) — next to the gmail.send it already has.
// Without it every call answers `unauthorized_client`, which gmailLectureErreur()
// turns into a readable message for the Agents IA screen.
//
// Used by the « Agents IA » (lib/agents/*) — first reader: BL Ennoblisseur, mailbox
// contact@etsmalterre.com (the one n8n polled).

import * as fs from 'node:fs'
import { google, type gmail_v1 } from 'googleapis'
import { gmailDevActif, lireFilDev, pieceJointeDev } from './gmail-dev.js'

type JwtClient = InstanceType<typeof google.auth.JWT>

const SCOPES = ['https://www.googleapis.com/auth/gmail.modify']
const clients = new Map<string, JwtClient>()

function client(mailbox: string): gmail_v1.Gmail {
  let auth = clients.get(mailbox)
  if (!auth) {
    const keyPath = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE
    if (!keyPath) throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY_FILE is not set')
    const key = JSON.parse(fs.readFileSync(keyPath, 'utf8')) as { client_email: string; private_key: string }
    auth = new google.auth.JWT({ email: key.client_email, key: key.private_key, scopes: SCOPES, subject: mailbox })
    clients.set(mailbox, auth)
  }
  return google.gmail({ version: 'v1', auth })
}

/** A readable French message for the errors an admin can fix. */
export function gmailLectureErreur(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
  if (/unauthorized_client|insufficient|scope/i.test(msg)) {
    return 'Lecture de la boîte mail refusée : ajouter le droit « gmail.modify » au compte de service dans Google Admin (délégation au niveau du domaine).'
  }
  return msg
}

export interface PieceJointeInfo {
  nom: string
  mimeType: string
  attachmentId: string
  taille: number
}

export interface MessageInfo {
  id: string
  threadId: string
  de: string
  sujet: string
  /** ISO date from internalDate (when Gmail received it). */
  date: string
  piecesJointes: PieceJointeInfo[]
}

/** A message with its body and recipients (the Triage reads the whole thread). */
export interface MessageComplet extends MessageInfo {
  a: string
  cc: string
  /** Sent from this mailbox (Gmail SENT label). */
  envoye: boolean
  /** Gmail label ids on the message. */
  libelles: string[]
  /** Plain text of the body (text/plain part, else stripped text/html). */
  texte: string
  /** RFC Message-ID, angle brackets included: what an answer refers to. */
  messageId?: string
  /** Reply-To header, when the sender asks for answers elsewhere. */
  repondreA?: string
}

/** Message ids matching a Gmail search, newest first (at most `max`). */
export async function listerMessages(mailbox: string, q: string, max = 50): Promise<string[]> {
  const r = await client(mailbox).users.messages.list({ userId: 'me', q, maxResults: max })
  return (r.data.messages ?? []).map((m) => m.id!).filter(Boolean)
}

const b64 = (s: string | null | undefined): string => (s ? Buffer.from(s, 'base64url').toString('utf8') : '')

// Named references a mail body actually carries; an unknown name is left as typed.
const ENTITES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  laquo: '«', raquo: '»', euro: '€', deg: '°', copy: '©', reg: '®', hellip: '…', ndash: '\u2013', mdash: '\u2014',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•', middot: '·',
  agrave: 'à', aacute: 'á', acirc: 'â', auml: 'ä', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
  icirc: 'î', iuml: 'ï', ocirc: 'ô', ouml: 'ö', ugrave: 'ù', ucirc: 'û', uuml: 'ü', yuml: 'ÿ', szlig: 'ß', oelig: 'œ',
  Agrave: 'À', Acirc: 'Â', Auml: 'Ä', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë',
  Icirc: 'Î', Iuml: 'Ï', Ocirc: 'Ô', Ouml: 'Ö', Ugrave: 'Ù', Ucirc: 'Û', Uuml: 'Ü', OElig: 'Œ',
}

/**
 * Decode HTML character references (`&#233;`, `&#xE9;`, `&eacute;`) in ONE pass, so
 * `&amp;#160;` gives `&#160;` and is never decoded twice. A non-breaking space
 * (160) becomes a plain space; an invalid or unknown reference is kept as is.
 */
export function decoderEntites(texte: string): string {
  return texte.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,8});/gi, (brut, ref: string) => {
    if (ref[0] !== '#') return ENTITES[ref] ?? brut
    const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
    if (code === 160) return ' '
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return brut
    return String.fromCodePoint(code)
  })
}

/** A mail's HTML body as plain text (also used by the Superviseur's boites.ts). */
export function htmlVersTexte(html: string): string {
  // Tags go first, references after: a decoded `&lt;` never becomes a tag.
  return decoderEntites(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim()
}

/** Drop the quoted history a reply carries (it is in the earlier messages). */
export function sansCitation(texte: string): string {
  const out: string[] = []
  for (const l of texte.split(/\r?\n/)) {
    if (/^\s*(Le .{3,120} a écrit\s*:|On .{3,120} wrote\s*:|-{2,}\s*(Original|Message d'origine|Forwarded)|De\s*:\s|From\s*:\s|_{8,})/i.test(l)) break
    if (/^\s*>/.test(l)) continue
    out.push(l)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

function corps(part: gmail_v1.Schema$MessagePart | undefined, acc: { plain: string; html: string }): void {
  if (!part) return
  if (!part.filename && part.mimeType === 'text/plain' && !acc.plain) acc.plain = b64(part.body?.data)
  else if (!part.filename && part.mimeType === 'text/html' && !acc.html) acc.html = b64(part.body?.data)
  for (const p of part.parts ?? []) corps(p, acc)
}

function collecter(part: gmail_v1.Schema$MessagePart | undefined, out: PieceJointeInfo[]): void {
  if (!part) return
  if (part.filename && part.body?.attachmentId) {
    out.push({
      nom: part.filename,
      mimeType: part.mimeType ?? 'application/octet-stream',
      attachmentId: part.body.attachmentId,
      taille: part.body.size ?? 0,
    })
  }
  for (const p of part.parts ?? []) collecter(p, out)
}

export async function lireMessage(mailbox: string, id: string): Promise<MessageInfo> {
  const r = await client(mailbox).users.messages.get({ userId: 'me', id, format: 'full' })
  const headers = r.data.payload?.headers ?? []
  const h = (n: string) => headers.find((x) => x.name?.toLowerCase() === n)?.value ?? ''
  const piecesJointes: PieceJointeInfo[] = []
  collecter(r.data.payload, piecesJointes)
  return {
    id,
    threadId: r.data.threadId ?? '',
    de: h('from'),
    sujet: h('subject'),
    date: new Date(Number(r.data.internalDate ?? 0)).toISOString(),
    piecesJointes,
  }
}

function complet(m: gmail_v1.Schema$Message): MessageComplet {
  const headers = m.payload?.headers ?? []
  const h = (n: string) => headers.find((x) => x.name?.toLowerCase() === n)?.value ?? ''
  const piecesJointes: PieceJointeInfo[] = []
  collecter(m.payload, piecesJointes)
  const acc = { plain: '', html: '' }
  corps(m.payload, acc)
  return {
    id: m.id ?? '',
    threadId: m.threadId ?? '',
    de: h('from'),
    a: h('to'),
    cc: h('cc'),
    sujet: h('subject'),
    date: new Date(Number(m.internalDate ?? 0)).toISOString(),
    envoye: (m.labelIds ?? []).includes('SENT'),
    libelles: m.labelIds ?? [],
    messageId: h('message-id'),
    repondreA: h('reply-to'),
    // Some webmails (Orange forwards) put references in the text/plain part too.
    texte: (acc.plain ? decoderEntites(acc.plain) : htmlVersTexte(acc.html)).trim(),
    piecesJointes,
  }
}

/** Every message of a thread with its body, oldest first. */
export async function lireFil(mailbox: string, threadId: string): Promise<MessageComplet[]> {
  if (gmailDevActif()) return lireFilDev(threadId)
  const r = await client(mailbox).users.threads.get({ userId: 'me', id: threadId, format: 'full' })
  return (r.data.messages ?? []).map(complet)
}

/** Messages matching a Gmail search, newest first, paged (at most `max`). */
export async function listerTousMessages(mailbox: string, q: string, max = 1000): Promise<Array<{ id: string; threadId: string }>> {
  const out: Array<{ id: string; threadId: string }> = []
  let pageToken: string | undefined
  do {
    const r = await client(mailbox).users.messages.list({ userId: 'me', q, maxResults: Math.min(500, max - out.length), pageToken })
    for (const m of r.data.messages ?? []) if (m.id) out.push({ id: m.id, threadId: m.threadId ?? '' })
    pageToken = r.data.nextPageToken ?? undefined
  } while (pageToken && out.length < max)
  return out
}

export async function lirePieceJointe(mailbox: string, messageId: string, attachmentId: string): Promise<Buffer> {
  // Dev fixture: the attachment id is « <nom>|<mimeType> », see seed-gmail-dev.ts.
  if (gmailDevActif()) { const [nom, mime] = attachmentId.split('|'); return pieceJointeDev(nom ?? '', mime ?? '') }
  const r = await client(mailbox).users.messages.attachments.get({ userId: 'me', messageId, id: attachmentId })
  return Buffer.from(r.data.data ?? '', 'base64url')
}

// ── Drafts (Tricobot chatbot, lib/tricobot-conversation/brouillons.ts) ──
// A draft only: this file has no send, and must never get one (gmail.modify
// would allow it).

export interface BrouillonGmail {
  /** The draft's id, stable while it is a draft. */
  id: string
  /** The message inside: Gmail gives a new id at every save, a person's too. */
  messageId: string
  threadId: string
}

const enBrouillon = (d: gmail_v1.Schema$Draft): BrouillonGmail => ({
  id: d.id ?? '',
  messageId: d.message?.id ?? '',
  threadId: d.message?.threadId ?? '',
})

export async function creerBrouillonGmail(mailbox: string, mime: Buffer, threadId?: string): Promise<BrouillonGmail> {
  const r = await client(mailbox).users.drafts.create({
    userId: 'me',
    requestBody: { message: { raw: mime.toString('base64url'), ...(threadId ? { threadId } : {}) } },
  })
  return enBrouillon(r.data)
}

/** Null when the draft is gone (sent or deleted). */
export async function lireBrouillonGmail(mailbox: string, id: string): Promise<BrouillonGmail | null> {
  try {
    const r = await client(mailbox).users.drafts.get({ userId: 'me', id, format: 'minimal' })
    return enBrouillon(r.data)
  } catch (err) {
    if ((err as { code?: number | string; status?: number }).status === 404 || Number((err as { code?: number | string }).code) === 404) return null
    throw err
  }
}

export async function remplacerBrouillonGmail(mailbox: string, id: string, mime: Buffer, threadId?: string): Promise<BrouillonGmail> {
  const r = await client(mailbox).users.drafts.update({
    userId: 'me',
    id,
    requestBody: { message: { raw: mime.toString('base64url'), ...(threadId ? { threadId } : {}) } },
  })
  return enBrouillon(r.data)
}

const libelles = new Map<string, string>()

/** Id of a user label, created on first use. A nested name (« Tricobot/Transport »)
 *  creates its parents first, so Gmail shows it under them. */
export async function assurerLibelle(mailbox: string, nom: string): Promise<string> {
  const k = `${mailbox}|${nom}`
  const cached = libelles.get(k)
  if (cached) return cached
  if (nom.includes('/')) await assurerLibelle(mailbox, nom.slice(0, nom.lastIndexOf('/')))
  const g = client(mailbox)
  const list = await g.users.labels.list({ userId: 'me' })
  let id = list.data.labels?.find((l) => l.name === nom)?.id ?? null
  if (!id) {
    const created = await g.users.labels.create({
      userId: 'me',
      requestBody: { name: nom, labelListVisibility: 'labelShow', messageListVisibility: 'show' },
    })
    id = created.data.id ?? null
  }
  if (!id) throw new Error(`libellé Gmail « ${nom} » introuvable`)
  libelles.set(k, id)
  return id
}

export async function ajouterLibelle(mailbox: string, messageId: string, labelId: string): Promise<void> {
  await client(mailbox).users.messages.modify({ userId: 'me', id: messageId, requestBody: { addLabelIds: [labelId] } })
}

export async function retirerLibelle(mailbox: string, messageId: string, labelId: string): Promise<void> {
  await client(mailbox).users.messages.modify({ userId: 'me', id: messageId, requestBody: { removeLabelIds: [labelId] } })
}

/** Archive one mail: it leaves the inbox and stays in « Tous les messages »
 *  with its labels (what Gmail's own « Archiver » does). Its conversation
 *  leaves the inbox once none of its mails is in it. First user: the agent
 *  « Achats divers » (lib/agents/achats/), which calls it in production
 *  only. */
export async function archiverMessage(mailbox: string, messageId: string): Promise<void> {
  await retirerLibelle(mailbox, messageId, 'INBOX')
}

/** Put an archived mail back in the inbox (a person corrected what Tricobot did with it). */
export async function desarchiverMessage(mailbox: string, messageId: string): Promise<void> {
  await ajouterLibelle(mailbox, messageId, 'INBOX')
}

// ── Label administration (scripts/renommer-libelles-tricobot.ts, retirer-libelles-tri.ts) ──

/** The mailbox's user labels (system ones left out). */
export async function listerLibellesUtilisateur(mailbox: string): Promise<Array<{ id: string; nom: string }>> {
  const r = await client(mailbox).users.labels.list({ userId: 'me' })
  return (r.data.labels ?? []).filter((l) => l.type === 'user' && l.id && l.name).map((l) => ({ id: l.id!, nom: l.name! }))
}

/** Renames a label in place: same id, every mail keeps it. */
export async function renommerLibelle(mailbox: string, id: string, nom: string): Promise<void> {
  await client(mailbox).users.labels.patch({ userId: 'me', id, requestBody: { name: nom } })
  for (const [k, v] of libelles) if (v === id) libelles.delete(k)
}

/** Every message that carries a label, spam and trash included. */
export async function messagesDuLibelle(mailbox: string, labelId: string): Promise<string[]> {
  const g = client(mailbox)
  const ids: string[] = []
  let pageToken: string | undefined
  do {
    const r = await g.users.messages.list({ userId: 'me', labelIds: [labelId], includeSpamTrash: true, maxResults: 500, pageToken })
    for (const m of r.data.messages ?? []) if (m.id) ids.push(m.id)
    pageToken = r.data.nextPageToken ?? undefined
  } while (pageToken)
  return ids
}

/** Takes a label off some messages, `versId` put on them instead when given.
 *  Batches of 1000, batchModify's limit. */
export async function retirerLibelleDe(mailbox: string, ids: readonly string[], labelId: string, versId?: string): Promise<void> {
  for (let i = 0; i < ids.length; i += 1000) {
    await client(mailbox).users.messages.batchModify({ userId: 'me', requestBody: { ids: ids.slice(i, i + 1000), ...(versId ? { addLabelIds: [versId] } : {}), removeLabelIds: [labelId] } })
  }
}

/** Moves every message from one label to another; returns how many. */
export async function deplacerMessagesLibelle(mailbox: string, deId: string, versId: string): Promise<number> {
  const ids = await messagesDuLibelle(mailbox, deId)
  await retirerLibelleDe(mailbox, ids, deId, versId)
  return ids.length
}

/** Deletes a label: its messages stay where they are, without it. */

export async function supprimerLibelle(mailbox: string, id: string): Promise<void> {
  await client(mailbox).users.labels.delete({ userId: 'me', id })
  for (const [k, v] of libelles) if (v === id) libelles.delete(k)
}
