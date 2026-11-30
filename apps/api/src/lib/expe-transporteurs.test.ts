import { describe, expect, it } from 'vitest'
import { destinatairesDemande, lireContact, lireModifTransporteur } from './expe-transporteurs.js'

const contact = (id: number, plus: Record<string, unknown> = {}) => ({
  id, prenom: 'Eddy', nom: '', fonction: 'Exploitation', tel: '', mail: 'exploitation59@lachal.com', destinataire_demande: true, ...plus,
})

describe('who a pickup request goes to', () => {
  it('the contacts ticked, the others as suggestions', () => {
    const d = destinatairesDemande({
      nom: 'LACHAL 59', mail: '',
      contacts: [contact(1), contact(2, { prenom: 'Brigitte', mail: 'compta@lachal.com', destinataire_demande: false })],
    })
    expect(d.selected.map((x) => x.email)).toEqual(['exploitation59@lachal.com'])
    expect(d.suggestions.map((x) => x.email)).toEqual(['compta@lachal.com'])
  })
  it('the carrier’s own mail when no contact is ticked', () => {
    const d = destinatairesDemande({ nom: 'LACHAL 59', mail: 'exploitation59@lachal.com', contacts: [] })
    expect(d.selected).toEqual([{ email: 'exploitation59@lachal.com', name: 'LACHAL 59', source: 'manual' }])
  })
  it('never twice the same address, never an invalid one', () => {
    const d = destinatairesDemande({ nom: 'X', mail: 'exploitation59@lachal.com', contacts: [contact(1), contact(2, { mail: 'pas une adresse' })] })
    expect(d.selected).toHaveLength(1)
    expect(d.suggestions).toHaveLength(0)
  })
})

describe('bodies', () => {
  it('a contact needs a name or a mail, and a valid mail', () => {
    expect(lireContact({ prenom: 'Eddy' })).toMatchObject({ prenom: 'Eddy', destinataire_demande: false })
    expect(lireContact({})).toBeNull()
    expect(lireContact({ nom: 'X', mail: 'faux' })).toBeNull()
  })
  it('a carrier change names something', () => {
    expect(lireModifTransporteur({})).toBeNull()
    expect(lireModifTransporteur({ mail: 'exploitation59@lachal.com' })).toEqual({ mail: 'exploitation59@lachal.com' })
    expect(lireModifTransporteur({ nom: '' })).toBeNull()
  })
})
