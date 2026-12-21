import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PointAchat } from './db.js'

// « Tricobot/Achat » (Vincent 2026-12-21): on a mail whose purchase is written in ETM, set
// by the agent that wrote it, and on no other mail.

const gmail: string[] = []
vi.mock('../../gmail-reader.js', () => ({
  assurerLibelle: async (_b: string, nom: string) => nom,
  ajouterLibelle: async (b: string, id: string, nom: string) => { gmail.push(`+ ${nom} ${b} ${id}`) },
  retirerLibelle: async (b: string, id: string, nom: string) => { gmail.push(`- ${nom} ${b} ${id}`) },
  archiverMessage: async () => {},
  desarchiverMessage: async () => {},
}))
vi.mock('../retours.js', () => ({ enregistrerRetour: async () => {} }))
vi.mock('../store.js', async (orig) => ({ ...(await orig<typeof import('../store.js')>()), modifierRun: async () => null }))

let p: Partial<PointAchat>
let ecritureImpossible = false
vi.mock('./db.js', () => {
  class EcritureImpossible extends Error {}
  return {
    EcritureImpossible,
    point: async () => p,
    ecrire: async () => { if (ecritureImpossible) throw new EcritureImpossible('rien à écrire'); p.ecrit = true; return { id: 1 } },
    retirer: async () => { p.ecrit = false },
    noterReponse: async (_id: number, x: Partial<PointAchat>) => { Object.assign(p, { statut: x.statut }) },
  }
})

const { repondre } = await import('./agent.js')
const par = { id: 1, nom: 'Isabelle' }
const MAIL = 'isabelle@etsmalterre.com m1'

describe('« Tricobot/Achat » on a purchase mail', () => {
  beforeEach(() => {
    gmail.length = 0
    ecritureImpossible = false
    p = { id: 7, boite: 'isabelle@etsmalterre.com', messageId: 'm1', runId: 'r1', mode: 'supervise', decision: 'saisie', statut: 'a_revoir', ecrit: false, archive: false }
    vi.stubEnv('NODE_ENV', 'production')
  })
  afterEach(() => { vi.unstubAllEnvs() })

  it('set on « Oui », taken off when the information is taken back', async () => {
    await repondre(7, { type: 'oui' }, par)
    expect(gmail).toEqual([`+ Tricobot/Achat ${MAIL}`])
    await repondre(7, { type: 'corriger', pourquoi: 'Pas cet achat.' }, par)
    expect(gmail).toEqual([`+ Tricobot/Achat ${MAIL}`, `- Tricobot/Achat ${MAIL}`])
  })
  it('never on a « Non », a mail left as is, or a purchase that could not be written', async () => {
    await repondre(7, { type: 'non', pourquoi: 'Faux.' }, par)
    Object.assign(p, { statut: 'a_revoir', decision: 'aide' })
    await repondre(7, { type: 'laisser' }, par)
    Object.assign(p, { statut: 'a_revoir', decision: 'saisie' })
    ecritureImpossible = true
    await expect(repondre(7, { type: 'oui' }, par)).rejects.toThrow('rien à écrire')
    expect(gmail).toEqual([])
  })
  it('never from a dev API', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    await repondre(7, { type: 'oui' }, par)
    expect(gmail).toEqual([])
  })
})
