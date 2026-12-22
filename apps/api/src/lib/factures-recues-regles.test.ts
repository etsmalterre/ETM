import { describe, it, expect } from 'vitest'
import { comptesDeBalance, manque, refusSaisie, round2, saisieSchema, typeDocument } from './factures-recues-regles.js'

const vide = {
  type: 'facture', numero: '', date_facture: null, date_echeance: null, date_livraison: null, numero_commande: '', nature: '',
  devise: 'EUR', fournisseur_nom: '', fournisseur_adresse: '', fournisseur_siren: '', fournisseur_tva: '', compte_fournisseur: '',
  lignes: [], total_ht: null, total_tva: null, total_ttc: null, deja_paye: null, mode_paiement: '', conditions_paiement: '', iban: '',
  tva_debits: false, notes: '',
}

describe('factures reçues', () => {
  it('saves an empty draft, and says what is left to type', () => {
    const s = saisieSchema.parse(vide)
    expect(manque(s)).toEqual(['fournisseur', 'numéro', 'date', 'échéance', 'total HT', 'TVA', 'total TTC', 'compte fournisseur', 'une ligne'])
    expect(manque({ ...s, type: 'recu' })).toEqual(['fournisseur', 'date', 'total HT', 'TVA', 'total TTC', 'compte fournisseur', 'une ligne'])
    const l = { designation: 'Port', quantite: null, prix_unitaire: null, montant_ht: 5, tva: '20' as const, compte: '' }
    expect(manque({ ...s, lignes: [l] })).toContain('compte de charge')
    expect(manque({ ...s, lignes: [{ ...l, compte: '624200' }] })).not.toContain('compte de charge')
    expect(manque({ ...s, type: 'avoir' })).not.toContain('échéance')
    // A nil VAT is typed, not missing.
    expect(manque({ ...s, total_tva: 0 })).not.toContain('TVA')
  })

  it('cleans what people paste', () => {
    const s = saisieSchema.parse({ ...vide, fournisseur_siren: '123 456 789', fournisseur_tva: 'fr 12 123456789', iban: 'fr76 3000 1234', devise: 'usd', total_ht: 10.005 })
    expect([s.fournisseur_siren, s.fournisseur_tva, s.iban, s.devise, s.total_ht]).toEqual(['123456789', 'FR12123456789', 'FR7630001234', 'USD', 10.01])
    expect(round2(-1.005)).toBe(-1.01)
    expect(Object.is(round2(-0), 0)).toBe(true)
  })

  it('refuses a day that does not exist, a wrong SIREN, a negative total, and names them', () => {
    const r = saisieSchema.safeParse({ ...vide, date_facture: '2026-02-30', fournisseur_siren: '123', total_ht: -1 })
    expect(r.success).toBe(false)
    if (!r.success) expect(refusSaisie(r.error)).toBe('À corriger : la date, le SIREN (9 chiffres), le total HT.')
  })

  it('takes a discount line, and only the known VAT codes', () => {
    const l = { designation: 'Remise', quantite: null, prix_unitaire: null, montant_ht: -5, tva: '20', compte: '' }
    expect(saisieSchema.safeParse({ ...vide, lignes: [l] }).success).toBe(true)
    expect(saisieSchema.safeParse({ ...vide, lignes: [{ ...l, tva: '19.6' }] }).success).toBe(false)
  })

  it('reads a document’s type on its bytes', () => {
    expect(typeDocument(Buffer.from('%PDF-1.7'))).toBe('application/pdf')
    expect(typeDocument(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(typeDocument(Buffer.from('<html>'))).toBeNull()
    expect(typeDocument(Buffer.alloc(0))).toBeNull()
  })

  it('draws the supplier and charge accounts from a Sage balance', () => {
    const c = comptesDeBalance(['40MATEL\tMATEL', '40Bont\tBONTEMPS', '411GANT\tGANT', '606100\tÉnergie', '707300\tVentes', '218300\tMatériel', '281830\tAmortissement', '445667\tTVA'])
    expect(c.fournisseurs.map((x) => x.compte)).toEqual(['40Bont', '40MATEL'])
    expect(c.charges.map((x) => x.compte)).toEqual(['606100', '218300'])
  })
})
