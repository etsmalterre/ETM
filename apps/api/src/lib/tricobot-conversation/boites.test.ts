import { describe, expect, it } from 'vitest'
import { intersection } from './boites.js'

describe('Tricobot mailboxes with « Voir comme »', () => {
  it('a person alone reads her ticked mailboxes', () => {
    expect(intersection(['contact@etsmalterre.com', 'isabelle@etsmalterre.com'], null)).toEqual([
      'contact@etsmalterre.com',
      'isabelle@etsmalterre.com',
    ])
  })

  it('looking through someone: only the mailboxes ticked for both', () => {
    const vincent = ['contact@etsmalterre.com', 'isabelle@etsmalterre.com', 'vincent@etsmalterre.com']
    const laetitia: string[] = []
    const isabelle = ['contact@etsmalterre.com', 'isabelle@etsmalterre.com']
    expect(intersection(vincent, laetitia)).toEqual([])
    expect(intersection(vincent, isabelle)).toEqual(['contact@etsmalterre.com', 'isabelle@etsmalterre.com'])
    // Nobody reads Isabelle's mailbox by looking through her account.
    expect(intersection(['contact@etsmalterre.com'], isabelle)).toEqual(['contact@etsmalterre.com'])
  })
})
