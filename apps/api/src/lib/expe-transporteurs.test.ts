import { describe, expect, it } from 'vitest'
import { destinatairesCotation, destinatairesDemande, destinatairesFacture, lireContact, lireModifTransporteur } from './expe-transporteurs.js'

const contact = (id: number, plus: Record<string, unknown> = {}) => ({
  id, prenom: 'Eddy', nom: '', fonction: 'Exploitation', tel: '', mail: 'exploitation59@lachal.com', destinataire_demande: true, destinataire_cotation: false, destinataire_facture: false, ...plus,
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

describe('who a price request goes to', () => {
  it('the contacts ticked « Demandes de prix » (Cognard: cotation@)', () => {
    const d = destinatairesCotation({
      nom: 'COGNARD', mail: 'contact@transports-cognard.fr',
      contacts: [contact(1, { mail: 'sonia@transports-cognard.fr' }), contact(2, { mail: 'cotation@transports-cognard.fr', destinataire_demande: false, destinataire_cotation: true, destinataire_facture: false })],
    })
    expect(d.selected.map((x) => x.email)).toEqual(['cotation@transports-cognard.fr'])
    expect(d.suggestions.map((x) => x.email)).toEqual(['sonia@transports-cognard.fr', 'contact@transports-cognard.fr'])
  })
  it('else those of the pickup requests, else the carrier’s mail', () => {
    expect(destinatairesCotation({ nom: 'LACHAL 59', mail: '', contacts: [contact(1)] }).selected.map((x) => x.email)).toEqual(['exploitation59@lachal.com'])
    expect(destinatairesCotation({ nom: 'BTL', mail: 'affretement@btl-i.fr', contacts: [] }).selected.map((x) => x.email)).toEqual(['affretement@btl-i.fr'])
  })
})

describe('bodies', () => {
  it('a contact needs a name or a mail, and a valid mail', () => {
    expect(lireContact({ prenom: 'Eddy' })).toMatchObject({ prenom: 'Eddy', destinataire_demande: false, destinataire_cotation: false, destinataire_facture: false })
    expect(lireContact({})).toBeNull()
    expect(lireContact({ nom: 'X', mail: 'faux' })).toBeNull()
  })
  it('a carrier change names something', () => {
    expect(lireModifTransporteur({})).toBeNull()
    expect(lireModifTransporteur({ mail: 'exploitation59@lachal.com' })).toEqual({ mail: 'exploitation59@lachal.com' })
    expect(lireModifTransporteur({ nom: '' })).toBeNull()
  })
  it('its tracking link is a web address or nothing', () => {
    expect(lireModifTransporteur({ lien_suivi: ' suivi.transporteur.fr/colis/{numero} ' })).toEqual({ lien_suivi: 'https://suivi.transporteur.fr/colis/{numero}' })
    expect(lireModifTransporteur({ lien_suivi: '' })).toEqual({ lien_suivi: '' })
    expect(lireModifTransporteur({ lien_suivi: 'voir leur site' })).toBeNull()
  })
})

describe('who the clarification of an invoice goes to', () => {
  it('the contacts ticked « Factures », else as a pickup request', () => {
    const f = { nom: 'LACHAL 59', mail: '', contacts: [contact(1), contact(2, { prenom: 'Brigitte', mail: 'compta@lachal.com', destinataire_demande: false })] }
    expect(destinatairesFacture(f).selected.map((x) => x.email)).toEqual(['exploitation59@lachal.com'])
    f.contacts[1] = contact(2, { prenom: 'Brigitte', mail: 'compta@lachal.com', destinataire_demande: false, destinataire_facture: true })
    expect(destinatairesFacture(f).selected.map((x) => x.email)).toEqual(['compta@lachal.com'])
  })
})
