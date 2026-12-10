import { describe, expect, it } from 'vitest'
import { documentVisible, ecransRh, ongletDepot, ongletDuChemin, personneRh } from './rh-acces.js'

describe('qui est qui pour RH (identité, pas accès)', () => {
  it('keeps the historical keys of Vincent and Isabelle, whatever the case or the PC row', () => {
    expect(personneRh({ prenom: 'Vincent', nom: 'Malterre' })?.cle).toBe('vincent')
    expect(personneRh({ prenom: ' isabelle ', nom: 'MALTERRE' })?.cle).toBe('isabelle')
  })

  it('gives anyone else a u- key that can never take a historical one', () => {
    expect(personneRh({ prenom: 'Laetitia', nom: 'Tellier' })?.cle).toBe('u-laetitia-tellier')
    expect(personneRh({ prenom: 'Isabelle', nom: null })?.cle).toBe('u-isabelle')
    expect(personneRh({ prenom: 'Vincent', nom: 'Roux' })?.cle).toBe('u-vincent-roux')
  })

  it('folds accents and never puts a dot in a key', () => {
    expect(personneRh({ prenom: 'Pierre-Emmanuel', nom: 'Lefèvre' })?.cle).toBe('u-pierre-emmanuel-lefevre')
    expect(personneRh({ prenom: 'J.', nom: 'Dupont' })?.cle).not.toContain('.')
    expect(personneRh({ prenom: '  ', nom: null })).toBeNull()
  })
})

describe('les onglets d’une fiche derrière ses routes', () => {
  it('tells the tab of a route under /employes/:id', () => {
    expect(ongletDuChemin('/evenements')).toBe('suivi')
    expect(ongletDuChemin('/evenements/export.pdf')).toBe('suivi')
    expect(ongletDuChemin('/evenements/3/pieces/4')).toBe('suivi')
    expect(ongletDuChemin('/arrets')).toBe('arrets')
    expect(ongletDuChemin('/arrets/2/prolongation')).toBe('arrets')
    expect(ongletDuChemin('/entretiens')).toBe('entretiens')
    // The fiche itself, and the documents (decided per document).
    expect(ongletDuChemin('/')).toBeNull()
    expect(ongletDuChemin('/photo')).toBeNull()
    expect(ongletDuChemin('/charge')).toBeNull()
    expect(ongletDuChemin('/documents/5')).toBeNull()
    expect(ongletDuChemin('/evenementsx')).toBeNull()
  })

  it('shows a document by its own tab, an avis by its arrêt too', () => {
    const seuls = (...o: string[]) => (x: string) => o.includes(x)
    const contrat = { categorie: 'contrat', arret: null }
    const autre = { categorie: 'autre', arret: null }
    const avis = { categorie: 'autre', arret: 12 }
    expect(documentVisible(contrat, seuls('contrat'))).toBe(true)
    expect(documentVisible(contrat, seuls('documents', 'arrets'))).toBe(false)
    expect(documentVisible(autre, seuls('documents'))).toBe(true)
    expect(documentVisible(autre, seuls('contrat', 'arrets'))).toBe(false)
    expect(documentVisible(avis, seuls('arrets'))).toBe(true)
    expect(documentVisible(avis, seuls('documents'))).toBe(true)
    expect(documentVisible(avis, seuls('contrat'))).toBe(false)
    expect(ongletDepot('contrat')).toBe('contrat')
    expect(ongletDepot('autre')).toBe('documents')
  })

  it('tells the screens each company’s tabs', () => {
    const e = ecransRh(() => true, (s, o) => !(s === 'trm' && (o === 'suivi' || o === 'entretiens')))
    expect(e.trm.onglets).toEqual({ suivi: false, arrets: true, entretiens: false, contrat: true, documents: true })
    expect(Object.values(e.etm.onglets).every(Boolean)).toBe(true)
  })
})
