import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildMimeMessage } from '../gmail.js'
import type { MessageComplet } from '../gmail-reader.js'
import { adresses, citer, destinatairesReponse, lienGmail, objetReponse } from './brouillons.js'

const CONTACT = 'contact@etsmalterre.com'
const mail = (x: Partial<MessageComplet> = {}): MessageComplet => ({
  id: 'm1', threadId: 't1', de: 'Paul <paul@matel.fr>', a: CONTACT, cc: '', sujet: 'Délai 9177',
  date: '2026-12-21T09:05:00.000Z', piecesJointes: [], envoye: false, libelles: ['INBOX'], texte: 'Bonjour,\nquand ?', ...x,
})

describe('a draft answering a mail', () => {
  it('reads the addresses of a header, a comma in the name included', () => {
    expect(adresses('"Dupont, Paul" <Paul@Matel.fr>, x@y.com; pas une adresse')).toEqual(['paul@matel.fr', 'x@y.com'])
  })

  it('goes to who wrote last, to Reply-To first, or to our own recipients', () => {
    expect(destinatairesReponse(mail(), CONTACT)).toEqual(['paul@matel.fr'])
    expect(destinatairesReponse(mail({ repondreA: 'adv@matel.fr' }), CONTACT)).toEqual(['adv@matel.fr'])
    expect(destinatairesReponse(mail({ envoye: true, de: CONTACT, a: `paul@matel.fr, ${CONTACT}` }), CONTACT)).toEqual(['paul@matel.fr'])
  })

  it('keeps the subject, on one line', () => {
    expect(objetReponse('Délai')).toBe('Re: Délai')
    expect(objetReponse('RE: Délai')).toBe('RE: Délai')
    expect(objetReponse('Délai\r\nBcc: x@y.com')).toBe('Re: Délai Bcc: x@y.com')
  })

  it('puts the quoted mail under the signature, escaped', () => {
    const mime = buildMimeMessage({
      from: CONTACT, to: [], subject: 'Re: x', body: 'Bonjour', signatureHtml: '<p>Isabelle</p>',
      citation: citer(mail({ texte: '<script>x</script>' })), inReplyTo: '<a@b>',
    }).toString('utf8')
    expect(mime.slice(mime.indexOf('text/html'))).not.toContain('<script>')
    expect(mime).not.toMatch(/^To:/m)
    expect(mime).toContain('In-Reply-To: <a@b>')
    expect(mime.indexOf('mps-signature')).toBeLessThan(mime.indexOf('gmail_quote'))
  })

  it('opens the conversation for an answer, the drafts for a new mail', () => {
    expect(lienGmail(CONTACT, { threadId: 't1' }, true)).toMatch(/#all\/t1$/)
    expect(lienGmail(CONTACT, { threadId: 't1' }, false)).toMatch(/#drafts$/)
  })
})

describe('Tricobot never sends', () => {
  it('no send in the chatbot nor in the reader it uses', () => {
    for (const f of ['./brouillons.ts', './cerveau.ts', './mails.ts', '../gmail-reader.ts']) {
      const code = readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '')
      expect(code, f).not.toMatch(/\.send\(|sendMail/)
    }
  })
})
