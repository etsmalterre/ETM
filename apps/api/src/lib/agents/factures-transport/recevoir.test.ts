import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentRun } from '../store.js'
import type { MessageInfo } from '../../gmail-reader.js'
import type { Depot } from '../../expe-factures.js'
import type { Organisation } from '../triage/annuaire.js'

// ── In-memory store; Expe's `deposer` injected ──

const runs: AgentRun[] = []
let n = 0
vi.mock('../store.js', async (orig) => ({
  ...(await orig<typeof import('../store.js')>()),
  ajouterRun: async (r: AgentRun) => { runs.push(r) },
  modifierRun: async (_slug: string, id: string, fn: (r: AgentRun) => void) => {
    const r = runs.find((x) => x.id === id)
    if (r) fn(r)
    return r ?? null
  },
  nouvelIdRun: () => `run-${++n}`,
}))

const { recevoirFactureTransport, refusTransporteur, issueSansFacture } = await import('./recevoir.js')
const { RefusFacture } = await import('../../expe-factures.js')

const mazet: Organisation = { type: 'transporteur', id: 12, nom: 'MAZET', par: 'adresse' }
const version = { version: 2, model: 'mistral-medium-latest', prompt: 'p', note: '', createdBy: null, createdAt: '' }
const ctx = { mode: 'actif' as const, version, source: 'triage' as const, lancePar: null, expediteur: mazet }
const mail = (extra: Partial<MessageInfo> = {}): MessageInfo => ({
  id: 'm1', threadId: 't1', de: 'Compta <facturation@mazet.fr>', sujet: 'Facture 61118041', date: '2026-12-11T08:00:00.000Z',
  piecesJointes: [{ nom: 'F61118041.pdf', mimeType: 'application/pdf', attachmentId: 'a1', taille: 1000 }], ...extra,
})

/** A run as lireFactureTransport leaves it, stored. */
const runLu = (statut: AgentRun['statut']): AgentRun => {
  const r = { id: `lu-${++n}`, slug: 'factures-transport', statut, resume: 'MAZET · Facture', resultat: { transporteur: 'MAZET', idfacture: null }, message: { id: 'm1' } } as unknown as AgentRun
  runs.push(r)
  return r
}

const appels: Array<{ idtransporteur: number; nom: string; par: string; origine: unknown }> = []
const io = (depot: (nom: string) => Promise<Depot>) => ({
  lirePiece: async () => Buffer.from('%PDF-1.4'),
  deposer: (async (idtransporteur: number, f: { nom: string }, par: { nom: string }, _sql: unknown, origine: unknown) => {
    appels.push({ idtransporteur, nom: f.nom, par: par.nom, origine })
    return depot(f.nom)
  }) as never,
})

beforeEach(() => { runs.length = 0; appels.length = 0 })

describe('refusTransporteur (who the Triage hands a carrier invoice from)', () => {
  it('a carrier of the annuaire is taken', () => {
    expect(refusTransporteur(mazet)).toBeNull()
  })
  it('anyone else is « transporteur inconnu », with who it is when known', () => {
    expect(refusTransporteur(null)).toMatch(/^transporteur inconnu/)
    expect(refusTransporteur({ type: 'fournisseur', id: 3, nom: 'FILATURE', par: 'domaine' })).toMatch(/^transporteur inconnu : l’expéditeur est FILATURE/)
  })
})

describe('recevoirFactureTransport', () => {
  it('a carrier’s invoice: dropped in Expe under its carrier, the mail as origin, Tricobot as author', async () => {
    const run = runLu('ecrit')
    const r = await recevoirFactureTransport(mail(), ctx, io(async () => ({ id: 40, lue: true, deja: false, run, motif: null })))
    expect(appels).toEqual([{ idtransporteur: 12, nom: 'F61118041.pdf', par: 'Tricobot', origine: { source: 'triage', message: { id: 'm1', threadId: 't1', de: 'Compta <facturation@mazet.fr>', sujet: 'Facture 61118041', date: '2026-12-11T08:00:00.000Z' } } }])
    expect(r).toEqual([run])
    expect(run.statut).toBe('ecrit')
  })

  it('an invoice already there (dropped by hand): « déjà là », its run ignored, never an error', async () => {
    const run = runLu('ecrit')
    const r = await recevoirFactureTransport(mail(), ctx, io(async () => ({ id: 40, lue: false, deja: true, run, motif: 'La facture 61118041 est déjà là.' })))
    expect(r[0]).toMatchObject({ statut: 'ignore', resume: 'F61118041.pdf : La facture 61118041 est déjà là. Rien de nouveau dans Expe.' })
    expect(runs.find((x) => x.id === run.id)).toMatchObject({ statut: 'ignore', resultat: { deja: 40 } })
  })

  it('a PDF that is no invoice (no number, no line): nothing in Expe, the run says so', async () => {
    const run = runLu('a_verifier')
    const r = await recevoirFactureTransport(mail(), ctx, io(async () => ({ id: null, lue: false, deja: false, run, motif: 'Ni numéro ni ligne lus : ce n’est pas une facture, rien n’est créé dans Expe.' })))
    expect(r[0]).toMatchObject({ statut: 'ignore' })
    expect(r[0].resume).toMatch(/pas une facture/)
  })

  it('a reading that failed keeps « erreur », nothing in Expe', async () => {
    const run = runLu('erreur')
    const r = await recevoirFactureTransport(mail(), ctx, io(async () => ({ id: null, lue: false, deja: false, run, motif: 'Tricobot n’a pas pu lire la facture : rien n’est créé dans Expe.' })))
    expect(r[0].statut).toBe('erreur')
  })

  it('a mail without PDF: one « ignoré » run, nothing read', async () => {
    const r = await recevoirFactureTransport(mail({ piecesJointes: [{ nom: 'logo.png', mimeType: 'image/png', attachmentId: 'x', taille: 10 }] }), ctx, io(async () => { throw new Error('jamais') }))
    expect(appels).toEqual([])
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ statut: 'ignore', source: 'triage', message: { id: 'm1' }, slug: 'factures-transport' })
    expect(r[0].resume).toMatch(/Aucun PDF/)
  })

  it('a « .pdf » that is no PDF: its own « ignoré » run; the other PDFs go on', async () => {
    const run = runLu('ecrit')
    const m = mail({ piecesJointes: [
      { nom: 'faux.pdf', mimeType: 'application/pdf', attachmentId: 'a1', taille: 10 },
      { nom: 'F2.pdf', mimeType: 'application/pdf', attachmentId: 'a2', taille: 10 },
    ] })
    const r = await recevoirFactureTransport(m, ctx, io(async (nom) => {
      if (nom === 'faux.pdf') throw new RefusFacture('pas_un_pdf', 'Ce fichier n’est pas un PDF lisible.')
      return { id: 41, lue: true, deja: false, run, motif: null }
    }))
    expect(r.map((x) => x.statut)).toEqual(['ignore', 'ecrit'])
    expect(r[0].resume).toBe('faux.pdf : Ce fichier n’est pas un PDF lisible.')
  })

  it('the agent switched off meanwhile: nothing (the hand-off says it)', async () => {
    const r = await recevoirFactureTransport(mail(), ctx, io(async () => ({ id: null, lue: false, deja: false, run: null, motif: 'à l’arrêt' })))
    expect(r).toEqual([])
  })
})

describe('issueSansFacture', () => {
  it('an invoice stored: nothing to say', () => {
    expect(issueSansFacture({ id: 1, deja: false, run: null, motif: null }, 'a.pdf')).toBeNull()
  })
})

describe('estUneFacture (what a mail’s PDF must hold to become an invoice in Expe)', async () => {
  const { estUneFacture } = await import('../../expe-factures.js')
  const lue = (numero: string, lignes: number) => ({ numero, lignes: Array.from({ length: lignes }) }) as never
  it('a number or a line', () => {
    expect(estUneFacture(lue('61118041', 0))).toBe(true)
    expect(estUneFacture(lue('', 3))).toBe(true)
    expect(estUneFacture(lue('', 0))).toBe(false)
    expect(estUneFacture(null)).toBe(false)
  })
})
