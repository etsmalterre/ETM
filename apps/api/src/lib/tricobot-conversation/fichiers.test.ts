import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { messagesClaude } from './cerveau.js'
import { MOTS_METIER, corrigerNoms } from './dictee.js'
import { FichierRefuse, blocsFichiers, verifierFichiers, type Fichier } from './fichiers.js'

describe('documents', () => {
  const pdf = async (n: number) => {
    const d = await PDFDocument.create()
    for (let i = 0; i < n; i++) d.addPage()
    return Buffer.from(await d.save()).toString('base64')
  }

  it('takes a PDF, refuses a file that is not what it says, and too many pages', async () => {
    await expect(verifierFichiers([{ nom: 'a.pdf', type: 'application/pdf', contenu: await pdf(2) }])).resolves.toBeUndefined()
    await expect(verifierFichiers([{ nom: 'a.png', type: 'image/png', contenu: await pdf(1) }])).rejects.toThrow(FichierRefuse)
    await expect(verifierFichiers([{ nom: 'a.pdf', type: 'application/pdf', contenu: await pdf(61) }])).rejects.toThrow('61 pages')
  })

  it('puts them before the question, with one cache mark on the last', () => {
    const f = (nom: string): Fichier => ({ nom, type: 'text/plain', contenu: 'x' })
    expect(blocsFichiers([f('a')])).toHaveLength(2)
    const m = messagesClaude(
      [{ role: 'personne', texte: 'lis', fichiers: [f('a'), f('b')] }, { role: 'tricobot', texte: 'lu' }, { role: 'personne', texte: 'et ?' }],
      'CONTEXTE',
    )
    expect(JSON.stringify(m).match(/cache_control/g)).toHaveLength(1)
    expect((m[0].content as { type: string }[]).map((b) => b.type)).toEqual(['text', 'document', 'text', 'document', 'text'])
    expect(m[2].content).toBe('CONTEXTE\n\nQuestion : et ?')
  })
})

describe('dictation', () => {
  it('gives at most 100 words, none with a space or a comma', () => {
    expect(MOTS_METIER.length).toBeLessThanOrEqual(100)
    for (const m of MOTS_METIER) expect(m).not.toMatch(/[\s,]/)
  })
  it('writes MATEL', () => expect(corrigerNoms('le mail de Mattel, du matelas')).toBe('le mail de MATEL, du matelas'))
})
