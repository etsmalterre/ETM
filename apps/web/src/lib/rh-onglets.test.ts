import { describe, expect, it } from 'vitest'
import { ongletAffiche, ongletOuvert } from './rh'

describe('les onglets d’une fiche RH', () => {
  it('opens a tab unless the API says it is hidden', () => {
    expect(ongletOuvert(undefined, 'suivi')).toBe(true)
    expect(ongletOuvert({ suivi: false, arrets: true }, 'suivi')).toBe(false)
    expect(ongletOuvert({ arrets: true }, 'documents')).toBe(true)
  })

  it('falls back on the first open tab when the one asked for is hidden', () => {
    const ordre = ['suivi', 'arrets', 'entretiens'] as const
    const sansSuivi = (k: string) => k !== 'suivi' && k !== 'entretiens'
    expect(ongletAffiche('suivi', ordre, sansSuivi)).toBe('arrets')
    expect(ongletAffiche('entretiens', ordre, sansSuivi)).toBe('arrets')
    expect(ongletAffiche('suivi', ordre, () => true)).toBe('suivi')
    expect(ongletAffiche('suivi', ordre, () => false)).toBeNull()
  })
})
