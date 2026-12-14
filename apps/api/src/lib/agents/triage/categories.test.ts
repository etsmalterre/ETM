import { describe, expect, it } from 'vitest'
import { categorie, CATEGORIES, libelleGmail, normaliserCategories } from './categories.js'
import { CHANGEMENTS_V3, CHANGEMENTS_V4, TRIAGE_PROMPT_V1, TRIAGE_PROMPT_V2, TRIAGE_PROMPT_V3, TRIAGE_PROMPT_V4, TRIAGE_SCHEMA } from './prompt.js'

describe('categories', () => {
  it('unknown keys dropped, duplicates removed, order kept, « autre » when empty', () => {
    expect(normaliserCategories(['qualite', 'bidon', 'qualite', 'transport'])).toEqual(['qualite', 'transport'])
    expect(normaliserCategories([])).toEqual(['autre'])
    expect(normaliserCategories([42, null])).toEqual(['autre'])
  })
  it('Gmail labels under Tricobot/, nested by dyer for BL and invoices only', () => {
    expect(libelleGmail(categorie('transport')!, 'DSV')).toBe('Tricobot/Transport')
    expect(libelleGmail(categorie('bl_ennoblisseur')!, 'MATEL')).toBe('Tricobot/BL ennoblisseur/MATEL')
    expect(libelleGmail(categorie('facture_sous_traitant')!, null)).toBe('Tricobot/Facture sous-traitant/Inconnu')
    expect(libelleGmail(categorie('bl_ennoblisseur')!, 'A/B')).toBe('Tricobot/BL ennoblisseur/A-B')
  })
  it('never a bare system label name (MFProd « Spam » outage)', () => {
    for (const c of CATEGORIES) expect(libelleGmail(c, 'X').startsWith('Tricobot/')).toBe(true)
    expect(CATEGORIES.some((c) => /^(spam|inbox|trash|sent|draft|important|starred)$/i.test(c.libelle))).toBe(false)
  })
  it('the prompt defines every category and the schema enumerates them all', () => {
    for (const c of CATEGORIES) expect(TRIAGE_PROMPT_V4).toContain(`- ${c.cle} :`)
    // v3: every category but achat (born with v4).
    for (const c of CATEGORIES) if (c.cle !== 'achat') expect(TRIAGE_PROMPT_V3).toContain(`- ${c.cle} :`)
    expect(TRIAGE_PROMPT_V3).not.toContain('- achat :')
    // Before v3, neither facture_transport (born with v3).
    for (const p of [TRIAGE_PROMPT_V1, TRIAGE_PROMPT_V2]) {
      for (const c of CATEGORIES) if (c.cle !== 'facture_transport' && c.cle !== 'achat') expect(p).toContain(`- ${c.cle} :`)
      expect(p).not.toContain('- facture_transport :')
      expect(p).not.toContain('- achat :')
    }
    expect(TRIAGE_SCHEMA.properties.categories.items.enum).toEqual(CATEGORIES.map((c) => c.cle))
  })
})

describe('entreeTriage', () => {
  it('never sends a lone surrogate (an emoji cut at the body limit → Mistral 400)', async () => {
    const { entreeTriage, MAX_CORPS } = await import('./prompt.js')
    const texte = `${'a'.repeat(MAX_CORPS - 1)}😀 suite`
    const m = { id: 'm', threadId: 't', de: 'x@y.fr', a: '', cc: '', sujet: 's', date: '2026-10-05T00:00:00Z', envoye: false, libelles: [], texte, piecesJointes: [] }
    const out = entreeTriage(m, null, [])
    expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
    // The unsanitised cut does contain one (the test is not vacuous).
    expect(`${texte.slice(0, MAX_CORPS)}`).toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(out).toContain('a…')
  })
})

describe('prompt v2', () => {
  it('is v1 with the two fixes of 06/10: an unannounced dyer PDF and our reply in a BL thread are no BL', () => {
    expect(TRIAGE_PROMPT_V2).not.toBe(TRIAGE_PROMPT_V1)
    expect(TRIAGE_PROMPT_V2).toContain('« TAD INFOS CLIENTS »')
    expect(TRIAGE_PROMPT_V2).toContain('sans nouveau document joint est interne')
    expect(TRIAGE_PROMPT_V2.split('\n').length).toBe(TRIAGE_PROMPT_V1.split('\n').length)
  })
})

describe('prompt v3 (2026-12-10)', () => {
  it('is v2 with its passages rewritten, each one once', () => {
    let p = TRIAGE_PROMPT_V3
    for (const [avant, apres] of CHANGEMENTS_V3) {
      expect(p.split(apres).length - 1).toBe(1)
      p = p.replace(apres, avant)
    }
    expect(p).toBe(TRIAGE_PROMPT_V2)
  })
  it('sends TAD’s shipment BL to the BL agent and to transport, carriers’ invoices to facture_transport', () => {
    expect(TRIAGE_PROMPT_V3).toContain('→ bl_ennoblisseur et transport')
    expect(TRIAGE_PROMPT_V3).not.toContain('seule la mise à disposition')
    expect(TRIAGE_PROMPT_V3).toContain('- facture_transport : facture')
    expect(TRIAGE_PROMPT_V3).toContain('PAS des ennoblisseurs ni des transporteurs')
  })
  it('adds no em dash', () => {
    for (const [, apres] of CHANGEMENTS_V3) expect(apres).not.toMatch(/[—–]/)
  })
})

describe('prompt v4 (2026-12-14)', () => {
  it('is v3 with its passages rewritten, each one once', () => {
    let p = TRIAGE_PROMPT_V4
    for (const [avant, apres] of [...CHANGEMENTS_V4].reverse()) {
      expect(p.split(apres).length - 1).toBe(1)
      p = p.replace(apres, avant)
    }
    expect(p).toBe(TRIAGE_PROMPT_V3)
  })
  it('gives the purchases their own category, out of indesirable and transport, handed to Achats › Divers', () => {
    expect(TRIAGE_PROMPT_V4).toContain('- achat : suivi d’un achat en ligne')
    expect(TRIAGE_PROMPT_V4).toContain('8. Le suivi d’un achat en ligne')
    expect(TRIAGE_PROMPT_V4).not.toContain('achat personnel')
    expect(categorie('achat')).toMatchObject({ libelle: 'Achat' })
    expect(categorie('achat')!.cible).toBe('suivi-achats')
    expect(libelleGmail(categorie('achat')!, null)).toBe('Tricobot/Achat')
  })
  it('adds no em dash', () => {
    for (const [, apres] of CHANGEMENTS_V4) expect(apres).not.toMatch(/[—–]/)
  })
})
