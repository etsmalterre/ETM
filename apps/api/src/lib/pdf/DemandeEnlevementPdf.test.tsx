// The pickup request prints the delivery address's « Consigne de livraison »
// (adresse.consigne_livraison, migration 0096) when there is one, and no block
// at all otherwise. Walks the element tree (claude_doc/pdf_email.md).
import React from 'react'
import { describe, expect, it } from 'vitest'
import { DemandeEnlevementPdf, type DemandeEnlevementPdfData } from './DemandeEnlevementPdf.js'

function textOf(node: unknown): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  const el = node as React.ReactElement<{ children?: unknown }>
  if (typeof el.type === 'function') return textOf((el.type as (p: unknown) => unknown)(el.props))
  return textOf(el.props?.children)
}

const adresse = { nom: 'Client', adresse1: '1 rue X', adresse2: null, adresse3: null, cp: '80110', ville: 'Moreuil', pays: 'France' }
const data: DemandeEnlevementPdfData = {
  numero: 12, dateLong: '1 décembre 2026', expediteur: 'Laetitia - Ets Malterre', transporteurNom: 'LACHAL 59',
  poidsBrut: 640, nbRacks: 2, placesSol: 1, contenu: '20 rouleaux', documents: 'Avis N°12500',
  enlevement: adresse, horaires: '', enlevementSouhaite: '', livraison: adresse,
}

describe('DemandeEnlevementPdf « Consigne de livraison »', () => {
  it('prints the instruction when the address has one', () => {
    const txt = textOf(<DemandeEnlevementPdf data={{ ...data, consigneLivraison: 'RDV à prendre, hayon' }} />)
    expect(txt).toContain('CONSIGNE DE LIVRAISON')
    expect(txt).toContain('RDV à prendre, hayon')
    // Right after the quantity, before the address cards.
    expect(txt.indexOf("MERCI D'ENLEVER")).toBeLessThan(txt.indexOf('CONSIGNE DE LIVRAISON'))
    expect(txt.indexOf('CONSIGNE DE LIVRAISON')).toBeLessThan(txt.indexOf('1 rue X'))
  })
  it('prints no block without one', () => {
    expect(textOf(<DemandeEnlevementPdf data={{ ...data, consigneLivraison: '  ' }} />)).not.toContain('CONSIGNE')
    expect(textOf(<DemandeEnlevementPdf data={data} />)).not.toContain('CONSIGNE')
  })
})
