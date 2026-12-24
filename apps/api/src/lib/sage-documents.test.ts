import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { documentsSchema, fichiersManquants, lireFichier } from './sage-documents.js'

const b = Buffer.from('%PDF-1.4 essai')
const md5 = createHash('md5').update(b).digest('hex')

describe('documents de Sage', () => {
  it('rend le fichier quand son empreinte est la bonne', () => {
    expect(lireFichier({ empreinte: md5, contenu: b.toString('base64') }).equals(b)).toBe(true)
  })
  it('refuse un fichier abîmé', () => {
    expect(() => lireFichier({ empreinte: md5, contenu: Buffer.from('autre').toString('base64') })).toThrow('pas celui annoncé')
  })
  it('refuse un dossier hors de la liste', async () => {
    await expect(fichiersManquants({ dossier: 'LIVA Holding', documents: [] })).rejects.toMatchObject({ statut: 403 })
  })
  it('accepte un document pas encore saisi, refuse un mouvement 0', () => {
    const d = { empreinte: md5, nom: 'a.pdf', depose: '2026-12-24', mouvement: null as number | null }
    expect(documentsSchema.safeParse({ dossier: 'x', documents: [d] }).success).toBe(true)
    expect(documentsSchema.safeParse({ dossier: 'x', documents: [{ ...d, mouvement: 0 }] }).success).toBe(false)
  })
})
