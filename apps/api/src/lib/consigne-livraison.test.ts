import { describe, expect, it } from 'vitest'
import { consigneLivraison, corpsAvecConsigne } from './consigne-livraison.js'
import { CORPS_RICHE, estCorpsRiche, htmlEmailEnTexte, nettoyerHtmlEmail } from './email-riche.js'

describe('consigneLivraison', () => {
  it('leaves the column alone when the field was not sent', () => {
    expect(consigneLivraison(undefined)).toBeUndefined()
  })
  it('clears on null or blank', () => {
    expect(consigneLivraison(null)).toBe('')
    expect(consigneLivraison('   \r\n ')).toBe('')
  })
  it('trims and normalises line breaks', () => {
    expect(consigneLivraison('  Appeler 30 min avant\r\nHayon  ')).toBe('Appeler 30 min avant\nHayon')
  })
})

describe('corpsAvecConsigne', () => {
  const avant = ['Bonjour,', 'Livraison chez Dupont & Fils <Lyon>.']
  const apres = ['Merci de nous confirmer.', 'Cordialement,']

  it('stays the plain text body without an instruction', () => {
    expect(corpsAvecConsigne(avant, '  ', apres)).toBe(
      'Bonjour,\n\nLivraison chez Dupont & Fils <Lyon>.\n\nMerci de nous confirmer.\n\nCordialement,',
    )
    expect(corpsAvecConsigne(avant, null, apres)).not.toContain(CORPS_RICHE)
  })

  it('is a rich body, every text escaped, the instruction in bold red', () => {
    const b = corpsAvecConsigne(avant, 'RDV <obligatoire> & hayon', apres)
    expect(estCorpsRiche(b)).toBe(true)
    expect(b).toContain('<p>Livraison chez Dupont &amp; Fils &lt;Lyon&gt;.</p>')
    expect(b).toContain('<strong><span style="color:#c62828">CONSIGNE DE LIVRAISON : RDV &lt;obligatoire&gt; &amp; hayon</span></strong>')
    expect(b.indexOf('CONSIGNE')).toBeLessThan(b.indexOf('Merci de nous confirmer'))
  })

  it('puts each line of a multi-line instruction under the label', () => {
    const b = corpsAvecConsigne(avant, 'RDV à prendre\r\n\r\nAppeler 30 min avant', apres)
    expect(b).toContain('CONSIGNE DE LIVRAISON :<br>RDV à prendre<br>Appeler 30 min avant</span>')
  })

  it('keeps the red colour once cleaned for sending', () => {
    const html = nettoyerHtmlEmail(corpsAvecConsigne(avant, 'Hayon', apres))
    expect(html).toMatch(/<strong><span style="color:\s*#c62828;?">CONSIGNE DE LIVRAISON : Hayon<\/span><\/strong>/)
    expect(htmlEmailEnTexte(html)).toContain('CONSIGNE DE LIVRAISON : Hayon')
  })
})
