import { describe, expect, it } from 'vitest'
import { AGENTS, DOSSIER_TRIAGE, dossierDef, dossiersDe, agentsDe } from './catalog.js'
import { TRIAGE_PROMPT_V3, TRIAGE_PROMPT_V4 } from './triage/prompt.js'
import { NOTE_MAX } from './notes-courtes.js'

describe('the folder « Triage » (Vincent 2026-12-11)', () => {
  const triages = AGENTS.filter((a) => a.groupe === DOSSIER_TRIAGE)

  it('is a folder, no agent: its key is no slug, it has no prompt, mode nor score', () => {
    const d = dossierDef(DOSSIER_TRIAGE, 'etm')!
    expect(d.nom).toBe('Triage')
    expect(AGENTS.some((a) => a.slug === d.cle)).toBe(false)
    expect(Object.keys(d).sort()).toEqual(['cle', 'description', 'nom'])
    expect(dossiersDe('trm')).toEqual([])
  })

  it('holds two equal agents named by their mailbox, contact@ keeping the slug `triage`', () => {
    expect(triages.map((a) => [a.slug, a.nom])).toEqual([
      ['triage', 'contact@etsmalterre.com'],
      ['triage-isabelle', 'isabelle@etsmalterre.com'],
    ])
    expect(agentsDe('etm').filter((a) => a.groupe === DOSSIER_TRIAGE)).toHaveLength(2)
  })

  it('isabelle@ starts from contact@\'s v3, naming its own mailbox; v4 (the category Achat) is shipped for it alone', () => {
    const i = triages.find((a) => a.slug === 'triage-isabelle')!
    expect(i.versionInitiale.prompt).toBe(TRIAGE_PROMPT_V3.replace('la boîte contact@etsmalterre.com', 'la boîte isabelle@etsmalterre.com'))
    // Its purchases are followed (lib/agents/achats/): the Triage must sort « Achat ».
    expect(i.promptLivre?.prompt).toBe(TRIAGE_PROMPT_V4.replace('la boîte contact@etsmalterre.com', 'la boîte isabelle@etsmalterre.com'))
    expect(i.promptLivre!.note.length).toBeLessThanOrEqual(NOTE_MAX)
    // contact@ is not followed: it stays on v3.
    expect(triages.find((a) => a.slug === 'triage')!.promptLivre?.prompt).toBe(TRIAGE_PROMPT_V3)
    expect(i.confianceParDefaut).toBe(true)
    // It feeds one agent, and says which; contact@ stays the head of the dyers' agents.
    expect(i.modes.actif).toBe('Trie, pose les libellés Gmail et transmet à Achats › Divers.')
    expect(i.description).toMatch(/Achat → Achats › Divers/)
    expect(i.ecritures.join(' ')).not.toMatch(/Flux Ennoblisseur/)
    const c = triages.find((a) => a.slug === 'triage')!
    expect(c.modes.actif).toBe('Trie, pose les libellés Gmail et transmet aux agents.')
    expect(c.ecritures.join(' ')).toMatch(/BL ennoblisseur → Flux Ennoblisseur/)
    expect(c.ecritures.join(' ')).not.toMatch(/Achats › Divers/)
    expect(i.description).toMatch(/réservés à isabelle@etsmalterre\.com et vincent@etsmalterre\.com/)
  })

  it('every other group still names an agent', () => {
    for (const a of AGENTS) {
      if (!a.groupe || a.groupe === DOSSIER_TRIAGE) continue
      expect(AGENTS.some((x) => x.slug === a.groupe)).toBe(true)
    }
  })
})
