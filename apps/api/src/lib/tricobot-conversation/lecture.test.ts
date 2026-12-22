import { describe, expect, it } from 'vitest'
import { CATALOGUE } from './catalogue.js'
import { LIGNES_MAX, lectureAutorisee, raccourcir } from './lecture.js'

describe('Tricobot reads only the catalogue', () => {
  it('accepts every catalogue address with an id, and its query string', () => {
    for (const l of CATALOGUE) {
      const exemple = l.chemin.replace(/:([a-zA-Z]+)/g, (_, nom: string) => l.valeurs?.[nom]?.[0] ?? '123')
      const ok = lectureAutorisee(`${exemple}?q=abc`)
      expect('refus' in ok, exemple).toBe(false)
    }
  })

  it('accepts the /api prefix', () => {
    const premier = CATALOGUE.find((l) => !l.chemin.includes(':'))
    if (premier) expect('refus' in lectureAutorisee(`/api${premier.chemin}`)).toBe(false)
  })

  it('refuses what is not listed, and tricks', () => {
    for (const a of [
      '/auth/me',
      '/rh/employes',
      '/tricobot-conversation/etat',
      '/commandes-client/1/../../auth/me',
      '/commandes-client/%2e%2e/x',
      'commandes-client',
      '/commandes-client/1 2',
      '/commandes-client/1/pdf',
    ]) {
      expect('refus' in lectureAutorisee(a), a).toBe(true)
    }
  })

  it('a literal path wins over a pattern, and an id is digits', () => {
    const r = lectureAutorisee('/commandes-client/du-jour')
    expect('refus' in r ? null : r.lecture.acces).toEqual([{ permission: 'dashboard_commandes_jour' }])
    expect('refus' in lectureAutorisee('/commandes-client/abc')).toBe(true)
  })

  it('never lists the bell, which writes', () => {
    expect('refus' in lectureAutorisee('/abonnements/notifications')).toBe(true)
  })

  it('refuses a :kind outside its values', () => {
    const l = CATALOGUE.find((x) => x.valeurs)
    if (!l) return
    const exemple = l.chemin.replace(/:([a-zA-Z]+)/g, (_, nom: string) => (l.valeurs?.[nom] ? 'pirate' : '1'))
    expect('refus' in lectureAutorisee(exemple)).toBe(true)
  })
})

describe('raccourcir', () => {
  it('cuts long lists and says how many are left', () => {
    const r = raccourcir(Array.from({ length: LIGNES_MAX + 5 }, (_, i) => i)) as unknown[]
    expect(r).toHaveLength(LIGNES_MAX + 1)
    expect(String(r[LIGNES_MAX])).toContain('5 autres')
  })

  it('cuts long strings (photos) inside objects', () => {
    const r = raccourcir({ a: { photo: 'x'.repeat(5000) }, b: 'court' }) as { a: { photo: string }; b: string }
    expect(r.a.photo.length).toBeLessThan(300)
    expect(r.b).toBe('court')
  })
})
