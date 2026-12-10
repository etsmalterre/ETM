import { describe, expect, it } from 'vitest'
import { etatAtelier, loginLibre, memeNom, posteAtelier, posteDuBonnetier, saveTouchesAtelier, type FicheAtelier } from './rh-atelier.js'

const fiche = (f: Partial<FicheAtelier> = {}): FicheAtelier => ({ societe: 'trm', poste: '', archive: false, idbonnetier: null, ...f })

describe('posteAtelier', () => {
  it('reads the three postes, accents and case ignored', () => {
    expect(posteAtelier('Régleur')).toBe('regleur')
    expect(posteAtelier(' regleur ')).toBe('regleur')
    expect(posteAtelier('Bonnetier')).toBe('bonnetier')
    expect(posteAtelier('bonnetier  novice')).toBe('novice')
  })
  it('anything else is not the workshop', () => {
    expect(posteAtelier('Chef d’atelier')).toBeNull()
    expect(posteAtelier('')).toBeNull()
    expect(posteAtelier(null)).toBeNull()
  })
})

describe('posteDuBonnetier', () => {
  it('maps the legacy roles', () => {
    expect(posteDuBonnetier({ regleur: 1, role: 4 })).toBe('regleur')
    expect(posteDuBonnetier({ regleur: 0, role: 1 })).toBe('novice')
    expect(posteDuBonnetier({ regleur: 0, role: 3 })).toBe('bonnetier')
    expect(posteDuBonnetier({ regleur: 0, role: 0 })).toBe('bonnetier')
  })
})

describe('etatAtelier', () => {
  it('never touches an ETS Malterre fiche', () => {
    expect(etatAtelier(fiche({ societe: 'etm', poste: 'Régleur' })).action).toBe('rien')
  })
  it('a workshop poste wants its bonnetier', () => {
    expect(etatAtelier(fiche({ poste: 'Bonnetier novice' }))).toEqual({ action: 'atelier', poste: 'novice' })
  })
  it('« Autre » archives a linked bonnetier only', () => {
    expect(etatAtelier(fiche({ poste: 'Maintenance', idbonnetier: 3 })).action).toBe('hors_atelier')
    expect(etatAtelier(fiche({ poste: 'Maintenance' })).action).toBe('rien')
  })
  it('an empty poste moves nothing', () => {
    expect(etatAtelier(fiche({ idbonnetier: 3 })).action).toBe('rien')
  })
  it('a departure wins over the poste', () => {
    expect(etatAtelier(fiche({ poste: 'Régleur', idbonnetier: 3, archive: true })).action).toBe('depart')
    expect(etatAtelier(fiche({ poste: 'Régleur', archive: true })).action).toBe('rien')
  })
})

describe('saveTouchesAtelier', () => {
  it('not when nothing that decides moves', () => {
    expect(saveTouchesAtelier(fiche({ poste: 'Régleur', idbonnetier: 3 }), fiche({ poste: 'régleur', idbonnetier: 3 }))).toBe(false)
    // An old fiche with an empty poste, saved for its phone number.
    expect(saveTouchesAtelier(fiche({ idbonnetier: 3 }), fiche({ idbonnetier: 3 }))).toBe(false)
  })
  it('a poste or a departure that moves', () => {
    expect(saveTouchesAtelier(fiche({ poste: 'Bonnetier', idbonnetier: 3 }), fiche({ poste: 'Régleur', idbonnetier: 3 }))).toBe(true)
    expect(saveTouchesAtelier(fiche({ poste: 'Bonnetier', idbonnetier: 3 }), fiche({ poste: 'Bonnetier', idbonnetier: 3, archive: true }))).toBe(true)
    expect(saveTouchesAtelier(fiche({ idbonnetier: 3 }), fiche({ poste: 'Maintenance', idbonnetier: 3 }))).toBe(true)
  })
  it('a workshop poste without its bonnetier yet', () => {
    expect(saveTouchesAtelier(fiche({ poste: 'Bonnetier' }), fiche({ poste: 'Bonnetier' }))).toBe(true)
  })
  it('one free-text poste for another, outside the workshop, moves nothing', () => {
    expect(saveTouchesAtelier(fiche({ poste: 'Accueil' }), fiche({ poste: 'Accueil et expéditions' }))).toBe(false)
  })
})

describe('memeNom', () => {
  const liste = [
    { id: 1, prenom: 'Mickaël', nom: 'Grivelet' },
    { id: 2, prenom: 'Anaïs', nom: 'Lagache' },
    { id: 3, prenom: 'Anais', nom: 'LAGACHE' },
  ]
  it('first name and surname, accents and case ignored', () => {
    expect(memeNom('Mickael', 'GRIVELET', liste)?.id).toBe(1)
  })
  it('none, or several: nobody', () => {
    expect(memeNom('Anaïs', 'Lagache', liste)).toBeNull()
    expect(memeNom('Nico', 'Antonino', liste)).toBeNull()
  })
  it('never on a first name alone', () => {
    expect(memeNom('Mickaël', '', liste)).toBeNull()
  })
})

describe('loginLibre', () => {
  it('the surname first, as the legacy did', () => {
    expect(loginLibre('Marie', 'Boursier', [])).toBe('BOU')
  })
  it('then the initials, then a letter and a digit', () => {
    expect(loginLibre('Marie', 'Boursier', ['BOU'])).toBe('MBO')
    expect(loginLibre('Marie', 'Boursier', ['bou', 'MBO', 'MAR'])).toBe('BO1')
  })
  it('a short surname', () => {
    expect(loginLibre('Li', 'Ng', [])).toBe('LNG')
  })
})
