import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { annexeIllisible, joindreAnnexe } from './rh-entretiens-pdf.js'

async function pdfDe(pages: number): Promise<Buffer> {
  const d = await PDFDocument.create()
  for (let i = 0; i < pages; i++) d.addPage([595.28, 841.89])
  return Buffer.from(await d.save())
}

const image = (width: number, height: number, format: 'png' | 'jpeg') =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } } })[format]().toBuffer()

describe('annexes jointes à la partie imprimée', () => {
  it('appends every page of a PDF annex after the part', async () => {
    const out = await PDFDocument.load(await pdfDe(1))
    await joindreAnnexe(out, { typeMime: 'application/pdf', contenu: await pdfDe(3) })
    expect(out.getPageCount()).toBe(4)
  })

  it('puts an image on its own A4 page, landscape when the image is', async () => {
    const out = await PDFDocument.create()
    await joindreAnnexe(out, { typeMime: 'image/png', contenu: await image(300, 900, 'png') })
    await joindreAnnexe(out, { typeMime: 'image/jpeg', contenu: await image(1600, 400, 'jpeg') })
    const [portrait, paysage] = out.getPages().map((p) => p.getSize())
    expect(portrait.width).toBeLessThan(portrait.height)
    expect(paysage.width).toBeGreaterThan(paysage.height)
  })

  it('refuses on upload what could not be printed', async () => {
    expect(await annexeIllisible('application/pdf', await pdfDe(1))).toBe(false)
    expect(await annexeIllisible('image/png', await image(10, 10, 'png'))).toBe(false)
    expect(await annexeIllisible('application/pdf', Buffer.from('pas un pdf'))).toBe(true)
    // A JPEG declared PNG: the bytes decide.
    expect(await annexeIllisible('image/png', await image(10, 10, 'jpeg'))).toBe(true)
  })
})
