import { describe, expect, it } from 'vitest'
import { lienSuivi, lireLien, numeroPublic, premierNumero, suiviTransport } from './expe-lien-suivi.js'

describe('lireLien', () => {
  it('keeps a web address, with its « {numero} »', () => {
    expect(lireLien(' https://suivi.transporteur.fr/colis/{numero} ')).toBe('https://suivi.transporteur.fr/colis/{numero}')
    expect(lireLien('http://extranet.transporteur.fr/suivi?ref={numero}&lang=fr')).toBe('http://extranet.transporteur.fr/suivi?ref={numero}&lang=fr')
  })
  it('adds https:// to an address typed without it', () => {
    expect(lireLien('www.transporteur.fr/suivi')).toBe('https://www.transporteur.fr/suivi')
  })
  it('empty is empty, anything else than a web address is refused', () => {
    expect(lireLien('')).toBe('')
    expect(lireLien('   ')).toBe('')
    expect(lireLien(null)).toBe('')
    expect(lireLien('javascript:alert(1)')).toBeNull()
    expect(lireLien('mailto:suivi@transporteur.fr')).toBeNull()
    expect(lireLien('voir le site')).toBeNull()
    expect(lireLien('transporteur')).toBeNull()
    expect(lireLien(`https://x.fr/${'a'.repeat(500)}`)).toBeNull()
  })
})

describe('numeroPublic', () => {
  it('the « N° de suivi », else the « Récépissé »', () => {
    expect(numeroPublic('10804002089134', '')).toBe('10804002089134')
    expect(numeroPublic('', ' 1973042 ')).toBe('1973042')
    expect(numeroPublic('10714001231521', '1973042')).toBe('10714001231521')
    expect(numeroPublic(null, undefined)).toBe('')
  })
  it('a note is not a number', () => {
    expect(numeroPublic('Par eux même', '')).toBe('')
    expect(numeroPublic('Par eux même', '1973042')).toBe('1973042')
  })
})

describe('premierNumero', () => {
  it('reads the first number of what was typed', () => {
    expect(premierNumero('10804002079140 et 41')).toBe('10804002079140')
    expect(premierNumero('6A12345678901')).toBe('6A12345678901')
    expect(premierNumero('n° 1972066')).toBe('1972066')
    expect(premierNumero('et 41')).toBe('')
  })
})

describe('lienSuivi', () => {
  const modele = 'https://suivi.transporteur.fr/colis/{numero}'
  it('puts the number in the carrier’s link', () => {
    expect(lienSuivi({ modele, numero: '10804002089134' })).toBe('https://suivi.transporteur.fr/colis/10804002089134')
    expect(lienSuivi({ modele, numero: '10804002079140 et 41' })).toBe('https://suivi.transporteur.fr/colis/10804002079140')
  })
  it('no number, no link', () => {
    expect(lienSuivi({ modele, numero: '' })).toBe('')
    expect(lienSuivi({ modele: '', numero: '1972066' })).toBe('')
    expect(lienSuivi({ numero: '1972066' })).toBe('')
  })
  it('a carrier’s page without « {numero} » is given once there is a number to type there', () => {
    expect(lienSuivi({ modele: 'https://extranet.transporteur.fr/suiviexpedition', numero: '65482017' })).toBe('https://extranet.transporteur.fr/suiviexpedition')
    expect(lienSuivi({ modele: 'https://extranet.transporteur.fr/suiviexpedition', numero: '' })).toBe('')
  })
  it('the link pasted on the transport wins, number or not', () => {
    expect(lienSuivi({ lien: 'https://autre.fr/t/ABC', modele, numero: '10804002089134' })).toBe('https://autre.fr/t/ABC')
    expect(lienSuivi({ lien: 'https://autre.fr/t/ABC', numero: '' })).toBe('https://autre.fr/t/ABC')
  })
  it('never a link that is not a web address', () => {
    expect(lienSuivi({ lien: 'javascript:alert(1)', numero: '1' })).toBe('')
    expect(lienSuivi({ modele: 'javascript:alert({numero})', numero: '1972066' })).toBe('')
  })
})

describe('suiviTransport', () => {
  const DPD = 'https://www.dpd.fr/trace/{numero}'
  it('a carrier with a tracking page: its link once a number is typed', () => {
    expect(suiviTransport({ modele: DPD, numero: '10714001249159' })).toEqual({ lien: 'https://www.dpd.fr/trace/10714001249159', en_ligne: true })
    expect(suiviTransport({ modele: DPD, numero: '' })).toEqual({ lien: '', en_ligne: true })
  })
  it('a carrier without one (or no carrier) has no tracking on line', () => {
    expect(suiviTransport({ modele: undefined, numero: '1973042' })).toEqual({ lien: '', en_ligne: false })
    expect(suiviTransport({ modele: '', numero: '' })).toEqual({ lien: '', en_ligne: false })
  })
  it('a link pasted on the transport still opens, whatever the carrier', () => {
    expect(suiviTransport({ lien: 'https://suivi.autre.fr/abc', modele: undefined, numero: '' })).toEqual({ lien: 'https://suivi.autre.fr/abc', en_ligne: false })
  })
})
