import { describe, expect, it } from 'vitest'
import { basculer, cleEnOctets, etatDe } from './push'

const reponse = { cle: 'k', types: [{ cle: 'a', titre: 'A', description: '' }], actifs: ['a'] }
const base = { supporte: true, permission: 'granted' as NotificationPermission, abonne: true, reponse }

describe('etatDe', () => {
  it('shows the kinds on when the browser holds a live subscription', () => {
    expect(etatDe(base)).toEqual({ blocage: null, cle: 'k', types: reponse.types, actifs: ['a'] })
  })
  it('shows them off when the browser lost its subscription or permission', () => {
    expect(etatDe({ ...base, abonne: false }).actifs).toEqual([])
    expect(etatDe({ ...base, permission: 'default' }).actifs).toEqual([])
  })
  it('says what blocks', () => {
    expect(etatDe({ ...base, supporte: false }).blocage).toBe('non_supporte')
    expect(etatDe({ ...base, reponse: { ...reponse, cle: null } }).blocage).toBe('non_configure')
    expect(etatDe({ ...base, permission: 'denied' }).blocage).toBe('bloque')
  })
})

describe('basculer', () => {
  it('adds once, removes', () => {
    expect(basculer(['a'], 'a', true)).toEqual(['a'])
    expect(basculer(['a'], 'b', true)).toEqual(['a', 'b'])
    expect(basculer(['a', 'b'], 'a', false)).toEqual(['b'])
  })
})

describe('cleEnOctets', () => {
  it('decodes base64url without padding', () => {
    expect([...cleEnOctets('AQID_-8')]).toEqual([1, 2, 3, 255, 239])
  })
})
