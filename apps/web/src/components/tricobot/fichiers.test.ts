import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { FichierRefuse, preparerFichier, texteWord } from './fichiers'

// jsdom's File has no arrayBuffer(); every browser has.
File.prototype.arrayBuffer ??= function (this: File) {
  return new Promise((ok) => {
    const r = new FileReader()
    r.onload = () => ok(r.result as ArrayBuffer)
    r.readAsArrayBuffer(this)
  })
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const XML = `<w:document ${W}><w:body><w:p><w:r><w:t>Bonjour</w:t></w:r><w:del><w:r><w:t>effacé</w:t></w:r></w:del></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Lot</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`

describe('documents given to Tricobot', () => {
  it('reads a Word document, tables as tabs, deletions left out', () => {
    expect(texteWord(XML)).toBe('Bonjour\nLot\t12')
  })

  it('opens a real .docx (a zip)', async () => {
    const zip = XLSX.CFB.utils.cfb_new({ root: 'R' } as never)
    XLSX.CFB.utils.cfb_add(zip, '/word/document.xml', new TextEncoder().encode(XML) as never)
    const octets = XLSX.CFB.write(zip, { type: 'array', fileType: 'zip' } as never) as unknown as ArrayBuffer
    const f = new File([new Uint8Array(octets)], 'a.docx')
    expect((await preparerFichier(f)).contenu).toBe('Bonjour\nLot\t12')
  })

  it('reads every sheet of a workbook', async () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Réf', 'Kg', 'Le'], ['C2TEC', 12.5, new Date(2026, 11, 3)]]), 'Stock')
    const f = new File([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], 'a.xlsx')
    const j = await preparerFichier(f)
    expect(j.type).toBe('text/plain')
    expect(j.contenu).toBe('Feuille « Stock »\nRéf;Kg;Le\nC2TEC;12.5;03/12/2026')
  })

  it('says what to do with a file it cannot read', async () => {
    await expect(preparerFichier(new File(['x'], 'a.doc'))).rejects.toThrow(/PDF/)
    await expect(preparerFichier(new File(['x'], 'a.zip'))).rejects.toThrow(FichierRefuse)
  })
})
