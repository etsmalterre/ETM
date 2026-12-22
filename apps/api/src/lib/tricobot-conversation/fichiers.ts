// The documents a person gives to the Tricobot chatbot. They live in the
// window: sent with each question, never written anywhere here (neither the
// file, nor in the journal an answer that read one).
//
// The browser turns Excel and Word into text and shrinks the pictures
// (apps/web/src/components/tricobot/fichiers.ts); the API takes a PDF, a
// picture or text, and checks that the bytes are what they say.

import type Anthropic from '@anthropic-ai/sdk'
import { PDFDocument } from 'pdf-lib'

type Bloc = Anthropic.Beta.Messages.BetaContentBlockParam

export const TYPES_IMAGE = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const
export const TYPES_FICHIER = ['application/pdf', ...TYPES_IMAGE, 'text/plain'] as const
export type TypeFichier = (typeof TYPES_FICHIER)[number]

export interface Fichier {
  nom: string
  type: TypeFichier
  /** Base64, or the text itself for text/plain. */
  contenu: string
}

/** For a whole conversation: each page is read again at each question. */
export const FICHIERS_MAX = 8
export const PAGES_MAX = 60
export const TEXTE_FICHIERS_MAX = 200_000

/** A refusal the person reads as it is. */
export class FichierRefuse extends Error {}

function signature(b: Buffer): TypeFichier | null {
  if (b.subarray(0, 1024).includes('%PDF-')) return 'application/pdf'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif'
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

/** Checks every document of the conversation. Throws FichierRefuse. */
export async function verifierFichiers(fichiers: readonly Fichier[]): Promise<void> {
  if (fichiers.length > FICHIERS_MAX)
    throw new FichierRefuse(`Je lis au plus ${FICHIERS_MAX} documents par conversation. Ouvre une nouvelle conversation pour les suivants.`)
  let pages = 0
  let texte = 0
  for (const f of fichiers) {
    if (f.type === 'text/plain') {
      texte += f.contenu.length
      continue
    }
    const octets = Buffer.from(f.contenu, 'base64')
    if (signature(octets) !== f.type) throw new FichierRefuse(`Je n’arrive pas à lire « ${f.nom} » : le fichier semble abîmé.`)
    if (f.type !== 'application/pdf') continue
    try {
      pages += (await PDFDocument.load(octets, { updateMetadata: false })).getPageCount()
    } catch (err) {
      const protege = /encrypt/i.test(err instanceof Error ? err.message : '')
      throw new FichierRefuse(
        protege ? `« ${f.nom} » est protégé par un mot de passe : je ne peux pas le lire.` : `Je n’arrive pas à lire « ${f.nom} » : le PDF semble abîmé.`,
      )
    }
  }
  if (pages > PAGES_MAX) throw new FichierRefuse(`C’est trop long pour moi : ${pages} pages, et j’en lis au plus ${PAGES_MAX} par conversation.`)
  if (texte > TEXTE_FICHIERS_MAX) throw new FichierRefuse('C’est trop long pour moi : garde seulement la partie utile du fichier.')
}

/** The documents as Claude reads them, each named before it. */
export function blocsFichiers(fichiers: readonly Fichier[]): Bloc[] {
  return fichiers.flatMap((f): Bloc[] => {
    const titre: Bloc = { type: 'text', text: `Document joint : ${f.nom}` }
    if (f.type === 'text/plain') return [titre, { type: 'document', source: { type: 'text', media_type: 'text/plain', data: f.contenu } }]
    if (f.type === 'application/pdf')
      return [titre, { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.contenu } }]
    return [titre, { type: 'image', source: { type: 'base64', media_type: f.type, data: f.contenu } }]
  })
}
