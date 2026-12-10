import { describe, expect, it } from 'vitest'
import { blocageProspect, destinataireProspect, destinationProspect, lireSaisieEchantillons, resumeLignes } from './expe-echantillons.js'
import { changementsColis, lireSaisieColis } from './expe-colis.js'
import { blocage, trajetDe } from './expe-transport.js'
import { LIEU_USINE } from './expe-departs.js'

const prospect = {
  societe: 'Atelier Test', prenom: 'Jeanne', nom: 'Martin',
  adresse: '12 rue des Lilas\nBâtiment B', code_postal: '42380', ville: 'Saint-Bonnet-le-Château', pays: 'France',
}

describe('destinationProspect', () => {
  it('addresses the company, the person under it, the street on its lines', () => {
    expect(destinationProspect(prospect)).toEqual({
      nom: 'Atelier Test (Jeanne Martin)', adresse1: '12 rue des Lilas', adresse2: 'Bâtiment B', adresse3: '',
      cp: '42380', ville: 'Saint-Bonnet-le-Château', pays: 'France', a_definir: false,
    })
  })
  it('names the person when there is no company', () => {
    expect(destinataireProspect({ societe: '', prenom: 'Jeanne', nom: 'Martin' })).toBe('Jeanne Martin')
    expect(destinationProspect({ ...prospect, societe: null })?.nom).toBe('Jeanne Martin')
  })
  it('is null without any address', () => {
    expect(destinationProspect({ ...prospect, adresse: '', code_postal: '', ville: '' })).toBeNull()
  })
})

describe('blocage of samples', () => {
  it('asks for a street, a postcode and a town', () => {
    expect(blocageProspect(destinationProspect(prospect))).toBeNull()
    expect(blocageProspect(destinationProspect({ ...prospect, code_postal: '' }))).toMatch(/Adresse du prospect incomplète/)
    expect(blocage({ type: 'echantillons', lieu: LIEU_USINE, destination: null, idadresse: 0 })).toMatch(/ETM › Prospects/)
  })
  it('keeps the address rule of the other documents', () => {
    expect(blocage({ type: 'avis', lieu: LIEU_USINE, destination: null, idadresse: 0 })).toMatch(/Aucune adresse de livraison/)
  })
})

describe('trajetDe', () => {
  it('puts the samples of one prospect on one trip, apart from any avis', () => {
    expect(trajetDe({ type: 'echantillons', lieu: LIEU_USINE, idadresse: 0, idprospect: 7 })).toBe('l0_p7')
    expect(trajetDe({ type: 'avis', lieu: LIEU_USINE, idadresse: 24 })).toBe('l0_a24')
  })
})

describe('lireSaisieEchantillons', () => {
  it('reads the lines and what joins them', () => {
    expect(lireSaisieEchantillons({ lignes: [{ idref_fini: 12, precision: '  Que   B ' }, { idref_fini: 13, idref_fini_colori: 5 }], a_joindre: ' cols + bande \r\n' }))
      .toEqual({ lignes: [{ idref_fini: 12, idref_fini_colori: 0, precision: 'Que B' }, { idref_fini: 13, idref_fini_colori: 5, precision: '' }], a_joindre: 'cols + bande' })
  })
  it('accepts something to join alone, refuses an empty sending', () => {
    expect(lireSaisieEchantillons({ lignes: [], a_joindre: 'Fiche tarif' })).toEqual({ lignes: [], a_joindre: 'Fiche tarif' })
    expect(lireSaisieEchantillons({ lignes: [], a_joindre: '  ' })).toBeNull()
    expect(lireSaisieEchantillons({ lignes: [{ idref_fini: 0 }] })).toBeNull()
  })
  it('sums up the references with their coloris', () => {
    expect(resumeLignes([{ reference: '040B', coloris: 'marine' }, { reference: '129A', coloris: '' }])).toBe('040B marine, 129A')
  })
})

describe('lireSaisieColis', () => {
  const base = { idlieu: 0, destinataire: ' Cousine  Malterre ', adresse1: '3 rue Haute', cp: '80110', ville: 'Moreuil' }
  it('needs who receives it and where', () => {
    expect(lireSaisieColis(base)).toEqual({
      idlieu: 0, destinataire: 'Cousine Malterre', adresse1: '3 rue Haute', adresse2: '', cp: '80110', ville: 'Moreuil', pays: 'France', contenu: '',
    })
    expect(lireSaisieColis({ ...base, ville: ' ' })).toBeNull()
    expect(lireSaisieColis({ ...base, destinataire: '' })).toBeNull()
  })
  it('journals the parcel fields that changed', () => {
    const avant = { ...lireSaisieColis(base)!, lieu: 'Usine' }
    expect(changementsColis(avant, { ...avant, lieu: 'MATEL', contenu: 'Types\nétude 812' })).toEqual([
      { champ: 'Départ de', avant: 'Usine', apres: 'MATEL' },
      { champ: 'Contenu', avant: '', apres: 'Types / étude 812' },
    ])
  })
})
