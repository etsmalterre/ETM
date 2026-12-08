// RH › Entretiens: how an annex joins the printed part (lib/rh-entretiens.ts
// « Annexes », routes/rh-entretiens.ts). A PDF gives its pages; an image is
// fitted on its own A4 page, landscape when the image is.

import { PDFDocument } from 'pdf-lib'

const A4: [number, number] = [595.28, 841.89]
const MARGE_IMAGE = 36

/** Append one annex to a document being built. Throws on a file pdf-lib cannot
 *  read, which the upload refuses (`annexeIllisible`). */
export async function joindreAnnexe(out: PDFDocument, a: { typeMime: string; contenu: Buffer }): Promise<void> {
  if (a.typeMime === 'application/pdf') {
    const src = await PDFDocument.load(a.contenu)
    for (const page of await out.copyPages(src, src.getPageIndices())) out.addPage(page)
    return
  }
  const image = a.typeMime === 'image/png' ? await out.embedPng(a.contenu) : await out.embedJpg(a.contenu)
  const [w, h] = image.width > image.height ? [A4[1], A4[0]] : A4
  const page = out.addPage([w, h])
  // Never enlarged: a small image stays its size, centred.
  const echelle = Math.min((w - 2 * MARGE_IMAGE) / image.width, (h - 2 * MARGE_IMAGE) / image.height, 1)
  const [iw, ih] = [image.width * echelle, image.height * echelle]
  page.drawImage(image, { x: (w - iw) / 2, y: (h - ih) / 2, width: iw, height: ih })
}

/** True when this file could not be appended to a printed part: checked on
 *  upload, so that printing never fails on an annex (an encrypted PDF, a
 *  damaged one, an image that is not what its type says). */
export async function annexeIllisible(typeMime: string, contenu: Buffer): Promise<boolean> {
  try {
    await joindreAnnexe(await PDFDocument.create(), { typeMime, contenu })
    return false
  } catch {
    return true
  }
}
