import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { blocsPiece, genrePiece, listePieces } from './pieces.js'

const texteDe = async (octets: Buffer, nom: string) => {
  const b = (await blocsPiece(octets, nom, 60)).blocs[1]
  return b.type === 'text' ? b.text : ''
}

function docx(xml: string): Buffer {
  const zip = XLSX.CFB.utils.cfb_new({ fileType: 'zip' } as never)
  XLSX.CFB.utils.cfb_add(zip, '/word/document.xml', Buffer.from(xml, 'utf8'))
  return Buffer.from(XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip' } as never) as Uint8Array)
}

describe('listePieces', () => {
  it('leaves out the small pictures of a signature and keeps the reference of the others', () => {
    const p = (nom: string, mimeType: string, taille: number) => ({ nom, mimeType, taille, attachmentId: 'a' })
    const l = listePieces({ id: 'abcdef12', piecesJointes: [p('logo.png', 'image/png', 3_000), p('devis.xlsx', 'application/x', 3_000), p('photo.jpg', 'image/jpeg', 90_000)] })
    expect(l.map((x) => x.ref)).toEqual(['abcdef12/1', 'abcdef12/2'])
  })
})

describe('blocsPiece', () => {
  it('reads a workbook, its dates the French way', async () => {
    const c = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(c, XLSX.utils.aoa_to_sheet([['Réf', 'Prix', 'Le'], ['C2TEC', 4.35, { t: 'n', v: 46359, z: 'm/d/yy' }]]), 'Tarif')
    const t = await texteDe(Buffer.from(XLSX.write(c, { type: 'buffer', bookType: 'xlsx' })), 'tarif.xlsx')
    expect(t).toContain('Feuille « Tarif »')
    expect(t).toContain('C2TEC;4.35;03/12/2026')
  })

  it('reads a Word document, its table and entities, without the deleted text', async () => {
    const t = await texteDe(docx(
      '<w:document><w:body><w:p><w:pPr/><w:r><w:t>Fil &amp; maille</w:t></w:r><w:del><w:r><w:t>vieux</w:t></w:r></w:del></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Réf</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Kg</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
    ), 'note.docx')
    expect(t).toBe('Fil & maille\nRéf\tKg')
  })

  it('reads a Windows CSV', async () => {
    expect(await texteDe(Buffer.from('Réf;Qté', 'latin1'), 'a.csv')).toBe('Réf;Qté')
  })

  it('gives a PDF whole and counts its pages, refuses past the limit', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage(); pdf.addPage()
    const octets = Buffer.from(await pdf.save())
    expect(await blocsPiece(octets, 'a.pdf', 60)).toMatchObject({ pages: 2, blocs: [{}, { type: 'document' }] })
    await expect(blocsPiece(octets, 'a.pdf', 1)).rejects.toThrow(/trop long/)
  })

  it('shrinks a picture', async () => {
    const png = await sharp({ create: { width: 3000, height: 100, channels: 3, background: '#fff' } }).png().toBuffer()
    expect((await blocsPiece(png, 'p.png', 60)).blocs[1]).toMatchObject({ type: 'image', source: { media_type: 'image/jpeg' } })
  })

  it('refuses what it cannot read, in words', async () => {
    await expect(blocsPiece(Buffer.from('PK'), 'a.zip', 60)).rejects.toThrow(/ne se lit pas/)
    await expect(blocsPiece(Buffer.from('pas un zip'), 'a.docx', 60)).rejects.toThrow(/ne se lit pas/)
    await expect(blocsPiece(Buffer.alloc(0), 'a.pdf', 60)).rejects.toThrow(/vide/)
    expect(genrePiece(Buffer.from('MZ'), 'facture.pdf')).toBeNull()
  })
})
