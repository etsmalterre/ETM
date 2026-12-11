import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { formatDe, lireSaisieTarif, texteClasseur, valableLe } from './expe-tarifs.js'

describe('a tariff file', () => {
  it('is known by its first bytes', () => {
    expect(formatDe('t.pdf', Buffer.from('%PDF-1.7 ...'))).toBe('pdf')
    expect(formatDe('t.xls', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]))).toBe('xls')
    expect(formatDe('t.xlsx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]))).toBe('xlsx')
    expect(formatDe('t.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]))).toBeNull()
    expect(formatDe('t.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]))).toBeNull()
    expect(formatDe('t.pdf', Buffer.from('bonjour'))).toBeNull()
  })
  it('a spreadsheet becomes text, sheet by sheet, each cell with its column letter, no empty row', () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Dépt', '100-199'], [], ['60', 36.79]]), 'Tarif poids')
    const texte = texteClasseur(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer)
    expect(texte).toBe('## Feuille « Tarif poids »\nA=Dépt | B=100-199\nA=60 | B=36.79')
  })
})

describe('the period of a tariff', () => {
  it('an empty « au » is no end; « au » before « du » is refused', () => {
    expect(lireSaisieTarif({ libelle: 'Mazet 2027', valable_du: '2026-12-01', valable_au: '' })).toEqual({ libelle: 'Mazet 2027', valable_du: '2026-12-01', valable_au: null })
    expect(lireSaisieTarif({ valable_du: '2026-12-01', valable_au: '2026-11-30' })).toBeNull()
    expect(lireSaisieTarif({ valable_du: 'demain' })).toBeNull()
  })
  it('valid on both its ends', () => {
    const t = { valable_du: '2026-12-01', valable_au: '2027-11-30' }
    expect([valableLe(t, '2026-12-01'), valableLe(t, '2027-11-30'), valableLe(t, '2027-12-01')]).toEqual([true, true, false])
  })
})
