import { describe, expect, it } from 'vitest'
import { MAX_DOCUMENTS, MAX_LIBELLE, afficheEnLigne, categorieDocument, libelleDocument, refusAjoutDocument } from './rh-documents.js'

describe('libellé d’un document', () => {
  it('keeps what was typed, trimmed', () => {
    expect(libelleDocument('  Contrat de travail  ', 'scan0042.pdf')).toBe('Contrat de travail')
  })

  it('falls back on the file name without its extension', () => {
    expect(libelleDocument('', 'Avenant 2026.pdf')).toBe('Avenant 2026')
    expect(libelleDocument(undefined, 'diplôme.v2.JPEG')).toBe('diplôme.v2')
    expect(libelleDocument('   ', 'sans-extension')).toBe('sans-extension')
  })

  it('never returns an empty label', () => {
    expect(libelleDocument('', '.pdf')).toBe('.pdf')
    expect(libelleDocument(null, '   ')).toBe('Document')
  })

  it('caps the length', () => {
    expect(libelleDocument('x'.repeat(500), 'a.pdf')).toHaveLength(MAX_LIBELLE)
    expect(libelleDocument('', `${'y'.repeat(500)}.pdf`)).toHaveLength(MAX_LIBELLE)
  })
})

describe('ajout d’un document', () => {
  it('refuses an empty file first', () => {
    expect(refusAjoutDocument(0, 0)).toBe('fichier_manquant')
    expect(refusAjoutDocument(MAX_DOCUMENTS, 0)).toBe('fichier_manquant')
  })

  it('refuses beyond the cap of a fiche', () => {
    expect(refusAjoutDocument(MAX_DOCUMENTS - 1, 1200)).toBeNull()
    expect(refusAjoutDocument(MAX_DOCUMENTS, 1200)).toBe('trop_de_documents')
  })
})

describe('catégorie d’un document', () => {
  it('un contrat seulement quand la requête le dit', () => {
    expect(categorieDocument('contrat')).toBe('contrat')
    expect(categorieDocument('autre')).toBe('autre')
  })

  it('sans catégorie, ou une inconnue : un document ordinaire', () => {
    expect(categorieDocument(undefined)).toBe('autre')
    expect(categorieDocument('')).toBe('autre')
    expect(categorieDocument('Contrat')).toBe('autre')
    expect(categorieDocument(1)).toBe('autre')
  })
})

describe('affichage dans le navigateur', () => {
  it('shows a PDF and common images inline', () => {
    for (const t of ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
      expect(afficheEnLigne(t)).toBe(true)
    }
  })

  it('downloads everything else, scripts in disguise included', () => {
    for (const t of ['text/html', 'image/svg+xml', 'application/msword', 'application/octet-stream', '']) {
      expect(afficheEnLigne(t)).toBe(false)
    }
  })
})
