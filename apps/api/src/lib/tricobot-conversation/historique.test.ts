import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../mps-schema.js'
import { messagesClaude } from './cerveau.js'
import { extrait, motif, proprietaire, titreFil } from './historique.js'

describe('proprietaire', () => {
  it('is the person, and nobody in « Voir comme »', () => {
    const s = (idutilisateur: number) => ({ idutilisateur }) as never
    expect(proprietaire({ userId: 4, session: s(4) })).toBe(4)
    expect(proprietaire({ userId: 4, session: s(1) })).toBeNull()
    expect(proprietaire({ userId: undefined, session: undefined })).toBeNull()
  })
})

describe('titreFil', () => {
  it('keeps a short question, cuts a long one at a word', () => {
    expect(titreFil('  Où en est\n MATEL ? ')).toBe('Où en est MATEL ?')
    const t = titreFil('mot '.repeat(60))
    expect(t.length).toBeLessThanOrEqual(81)
    expect(t.endsWith('mot…')).toBe(true)
  })
})

describe('motif, extrait', () => {
  it('takes the signs of LIKE literally', () => expect(motif(' 50%_a\\ ')).toBe('%50\\%\\_a\\\\%'))
  it('shows the text around the word', () => {
    const e = extrait(`${'a '.repeat(200)}MATEL livre jeudi${' b'.repeat(200)}`, ['matel'])
    expect(e).toContain('MATEL livre jeudi')
    expect(e.startsWith('…') && e.endsWith('…')).toBe(true)
  })
})

describe('messagesClaude', () => {
  it('says which documents of a reopened conversation are gone', () => {
    const m = messagesClaude([{ role: 'personne', texte: 'Et la page 2 ?', documents: ['devis.pdf'] }], 'CONTEXTE')
    expect(m[0].content).toMatch(/^CONTEXTE[\s\S]*devis\.pdf[\s\S]*Et la page 2 \?$/)
  })
})

describe('migration 0132', () => {
  it('erases the messages with their conversation', () => {
    expect(MIGRATIONS.find((m) => m.name === '0132_tricobot_historique')!.sql).toContain('REFERENCES tricobot_fil ON DELETE CASCADE')
  })
})
