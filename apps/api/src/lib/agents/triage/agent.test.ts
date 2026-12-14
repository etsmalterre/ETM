import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentRun, AgentState } from '../store.js'
import type { MessageComplet } from '../../gmail-reader.js'

// ── In-memory store, Gmail, Mistral and the two agents behind ──

const runs = new Map<string, AgentRun[]>()
const etats = new Map<string, Partial<AgentState>>()
let n = 0
vi.mock('../store.js', () => ({
  ajouterRun: async (r: AgentRun) => { runs.set(r.slug, [...(runs.get(r.slug) ?? []), r]) },
  ajouterRunsSansDoublon: async (slug: string, xs: AgentRun[]) => {
    const faits = new Set((runs.get(slug) ?? []).filter((r) => r.statut !== 'erreur').map((r) => r.message?.id))
    const gardes = xs.filter((r) => !faits.has(r.message?.id))
    runs.set(slug, [...(runs.get(slug) ?? []), ...gardes])
    return gardes
  },
  lireRuns: async (slug: string) => runs.get(slug) ?? [],
  modifierRun: async (slug: string, id: string, fn: (r: AgentRun) => void) => {
    const r = (runs.get(slug) ?? []).find((x) => x.id === id)
    if (!r) return null
    fn(r)
    return r
  },
  nouvelIdRun: () => `run-${++n}`,
  lireEtat: async (slug: string) => ({ mode: 'off', options: {}, ...etats.get(slug) }),
  optionDe: (s: AgentState, cle: string, d: boolean) => s.options?.[cle] ?? d,
  versionActive: () => ({ version: 1, model: 'mistral-small-latest', prompt: 'p', note: '' }),
}))

const labels: Array<{ op: 'add' | 'remove'; nom: string }> = []
/** Every mailbox Gmail was asked about (read, listed, labelled). */
const boites = new Set<string>()
let fil: MessageComplet[] = []
vi.mock('../../gmail-reader.js', () => ({
  lireFil: async (b: string) => { boites.add(b); return fil },
  lireMessage: async (b: string, id: string) => { boites.add(b); return fil.find((m) => m.id === id) },
  listerTousMessages: async (b: string) => { boites.add(b); return fil.map((m) => ({ id: m.id, threadId: m.threadId })).reverse() }, // Gmail: newest first
  assurerLibelle: async (b: string, nom: string) => { boites.add(b); return nom },
  ajouterLibelle: async (b: string, _id: string, nom: string) => { boites.add(b); labels.push({ op: 'add', nom }) },
  retirerLibelle: async (b: string, _id: string, nom: string) => { boites.add(b); labels.push({ op: 'remove', nom }) },
  sansCitation: (t: string) => t,
}))

let reponse: { raison: string; categories: string[] } = { raison: '', categories: [] }
vi.mock('../../mistral.js', () => ({ chatJson: async () => ({ data: reponse, raw: '', usage: {}, usd: 0.0004 }) }))

vi.mock('./annuaire.js', async (orig) => ({
  ...(await orig<typeof import('./annuaire.js')>()),
  annuaire: async () => [
    { mail: 'mct.celine@mateltextiles.fr', type: 'sous_traitant', id: 9, nom: 'MATEL COULEURS TEXTILES' },
    { mail: 'facturation@mazet.fr', type: 'transporteur', id: 12, nom: 'MAZET' },
  ],
}))

const recusBl: string[] = []
vi.mock('../bl-ennoblisseur.js', () => ({
  BL_ENNOBLISSEUR_BOITE: 'contact@etsmalterre.com',
  BL_ENNOBLISSEUR_SLUG: 'bl-ennoblisseur',
  BL_ENNOBLISSEUR_VERSION_INITIALE: { model: 'm', prompt: 'p', note: '' },
  traiterMessage: async (m: MessageComplet, ctx: { mode: string; source: string }) => {
    recusBl.push(m.id)
    const r = { id: `bl-${m.id}`, slug: 'bl-ennoblisseur', message: { id: m.id }, statut: ctx.mode === 'actif' ? 'ecrit' : 'simule', resume: 'BL lu', source: ctx.source, resultat: { profil: 'matel' } } as unknown as AgentRun
    runs.set('bl-ennoblisseur', [...(runs.get('bl-ennoblisseur') ?? []), r])
    return [r]
  },
}))
const recusFactures: string[] = []
vi.mock('../factures-sst/agent.js', () => ({
  FACTURES_SST_SLUG: 'factures-ennoblisseur',
  FACTURES_SST_VERSION_INITIALE: { model: 'm', prompt: 'p', note: '' },
  traiterMessage: async (m: MessageComplet) => {
    recusFactures.push(m.id)
    const r = { id: `fa-${m.id}`, slug: 'factures-ennoblisseur', message: { id: m.id }, statut: 'a_verifier', resume: 'Facture', resultat: { fournisseur: 'matel' } } as unknown as AgentRun
    runs.set('factures-ennoblisseur', [...(runs.get('factures-ennoblisseur') ?? []), r])
    return [r]
  },
}))

const recusTransport: Array<{ id: string; expediteur: unknown; lancePar: unknown }> = []
vi.mock('../factures-transport/recevoir.js', async (orig) => ({
  ...(await orig<typeof import('../factures-transport/recevoir.js')>()),
  recevoirFactureTransport: async (m: MessageComplet, ctx: { source: string; lancePar: unknown; expediteur: { nom: string } | null }) => {
    recusTransport.push({ id: m.id, expediteur: ctx.expediteur, lancePar: ctx.lancePar })
    const r = { id: `tr-${m.id}`, slug: 'factures-transport', message: { id: m.id }, statut: 'ecrit', resume: 'MAZET · Facture 61118041', source: ctx.source, resultat: { transporteur: ctx.expediteur?.nom } } as unknown as AgentRun
    runs.set('factures-transport', [...(runs.get('factures-transport') ?? []), r])
    return [r]
  },
}))

// « Achats › Divers » (2026-12-14): fed by the Triage of isabelle@.
const recusAchats: Array<{ id: string; boite: string; triageRun: string | null; source: string }> = []
let achatEchoue = false
vi.mock('../achats/agent.js', () => ({
  ACHATS_VERSION_INITIALE: { model: 'm', prompt: 'p', note: '' },
  achatsALArret: (s: { competences?: { suivi?: { mode: string } } }) => (s.competences?.suivi?.mode ?? 'off') === 'off',
  recevoirAchat: async (m: MessageComplet, ctx: { source: string; triage: { boite: string }; triageRun: string | null }) => {
    if (achatEchoue) throw new Error('Mistral indisponible')
    recusAchats.push({ id: m.id, boite: ctx.triage.boite, triageRun: ctx.triageRun, source: ctx.source })
    const r = { id: `ac-${m.id}`, slug: 'suivi-achats', message: { id: m.id }, statut: 'simule', resume: 'Switch PoE : expédié le 13/12/2026', source: ctx.source, resultat: {} } as unknown as AgentRun
    runs.set('suivi-achats', [...(runs.get('suivi-achats') ?? []), r])
    return [r]
  },
}))

const { aTrier, correctionTransmet, corrigerTriage, resultatTriage, sonderBoite, trierMessage, CorrectionInvalide, CORRECTION_TRANSMET_JOURS } = await import('./agent.js')

const { periodeReprise, reprendre, RepriseRefusee } = await import('./reprise.js')
const { TRIAGE_CONTACT } = await import('./constantes.js')

const version = { version: 1, model: 'mistral-small-latest', prompt: 'p', note: '', createdBy: null, createdAt: '' }
const par = { id: 1, nom: 'Vincent Malterre' }
const mail = (id: string, extra: Partial<MessageComplet> = {}): MessageComplet => ({
  id, threadId: 't1', de: 'Céline <mct.celine@mateltextiles.fr>', a: 'contact@etsmalterre.com', cc: '', sujet: 'BL métrages 109235',
  date: '2026-10-05T07:57:00.000Z', envoye: false, libelles: [], texte: 'Bonjour, ci-joint le BL.',
  piecesJointes: [{ nom: 'BL 109235.pdf', mimeType: 'application/pdf', attachmentId: 'a1', taille: 1000 }], ...extra,
})

beforeEach(() => {
  runs.clear(); etats.clear(); labels.length = 0; boites.clear(); recusBl.length = 0; recusFactures.length = 0; recusTransport.length = 0; recusAchats.length = 0; achatEchoue = false
  fil = [mail('m1')]
  reponse = { raison: 'BL de MATEL.', categories: ['bl_ennoblisseur'] }
})

describe('aTrier (which mails a poll triages)', () => {
  const ids = [{ id: 'a', threadId: 't' }, { id: 'b', threadId: 't' }, { id: 'c', threadId: 't' }]
  const run = (mid: string, statut: string) => ({ message: { id: mid }, statut }) as AgentRun
  it('skips triaged mails, retries a failed one up to 3 times', () => {
    expect(aTrier(ids, [run('a', 'trie'), run('b', 'erreur'), run('b', 'erreur')]).map((x) => x.id)).toEqual(['b', 'c'])
    expect(aTrier(ids, [run('b', 'erreur'), run('b', 'erreur'), run('b', 'erreur')]).map((x) => x.id)).toEqual(['a', 'c'])
    expect(aTrier(ids, [run('b', 'erreur'), run('b', 'trie')]).map((x) => x.id)).toEqual(['a', 'c'])
  })
})

describe('trierMessage', () => {
  it('essai: categories stored, no label, no hand-off; the dyer from the sender', async () => {
    etats.set('bl-ennoblisseur', { mode: 'actif', options: {} })
    const r = await trierMessage('m1', 't1', { mode: 'essai', version, source: 'gmail', lancePar: null })
    const res = resultatTriage(r)
    expect(r.statut).toBe('trie')
    expect(res.categories).toEqual(['bl_ennoblisseur'])
    expect(res.sousCategories.bl_ennoblisseur).toBe('MATEL')
    expect(res.expediteur.organisation).toMatchObject({ type: 'sous_traitant', id: 9 })
    expect(labels).toEqual([])
    expect(recusBl).toEqual([])
    expect(r.resume).toBe('BL ennoblisseur (MATEL) — BL métrages 109235')
  })

  it('actif: handed to BL Ennoblisseur (its own mode), labelled with the dyer it read', async () => {
    etats.set('bl-ennoblisseur', { mode: 'essai', options: {} })
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    const res = resultatTriage(r)
    expect(recusBl).toEqual(['m1'])
    expect(res.transmissions).toMatchObject([{ agent: 'bl-ennoblisseur', statut: 'transmis', runs: [{ id: 'bl-m1', statut: 'simule' }] }])
    expect(labels).toEqual([{ op: 'add', nom: 'Tricobot/BL ennoblisseur/MATEL' }])
    expect(runs.get('bl-ennoblisseur')![0].source).toBe('triage')
  })

  it('hands to an agent in service without any option (the old « via_triage » switch is gone), never to one that is off', async () => {
    etats.set('bl-ennoblisseur', { mode: 'actif', options: {} })
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    expect(recusBl).toEqual(['m1'])
    expect(resultatTriage(r).transmissions[0]).toMatchObject({ statut: 'transmis' })
    runs.delete('bl-ennoblisseur'); recusBl.length = 0
    etats.set('bl-ennoblisseur', { mode: 'off', options: {} })
    const r2 = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    expect(recusBl).toEqual([])
    expect(resultatTriage(r2).transmissions[0].raison).toMatch(/à l’arrêt/)
  })

  it('an agent that already has a run for the mail is not called again', async () => {
    etats.set('bl-ennoblisseur', { mode: 'actif', options: {} })
    runs.set('bl-ennoblisseur', [{ id: 'old', message: { id: 'm1' }, statut: 'ecrit', resume: 'x', resultat: {} } as unknown as AgentRun])
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    expect(recusBl).toEqual([])
    expect(resultatTriage(r).transmissions[0]).toMatchObject({ statut: 'deja_traite', runs: [{ id: 'old' }] })
  })

  it('a BL and an invoice in one mail go to both agents', async () => {
    etats.set('bl-ennoblisseur', { mode: 'actif', options: {} })
    etats.set('factures-ennoblisseur', { mode: 'actif', options: {} })
    reponse = { raison: 'BL et facture.', categories: ['bl_ennoblisseur', 'facture_sous_traitant'] }
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    expect(recusBl).toEqual(['m1'])
    expect(recusFactures).toEqual(['m1'])
    expect(labels.map((l) => l.nom)).toEqual(['Tricobot/BL ennoblisseur/MATEL', 'Tricobot/Facture sous-traitant/MATEL'])
    expect(r.resume).toBe('BL ennoblisseur (MATEL) + Facture sous-traitant (MATEL) — BL métrages 109235')
  })

  describe('a carrier’s invoice (Expe’s agent Transport, 2026-12-11)', () => {
    const facture = { de: 'Compta <facturation@mazet.fr>', sujet: 'Facture 61118041', piecesJointes: [{ nom: 'F61118041.pdf', mimeType: 'application/pdf', attachmentId: 'a1', taille: 1000 }] }
    beforeEach(() => { reponse = { raison: 'Facture Mazet.', categories: ['facture_transport'] } })

    it('from a carrier of the annuaire: handed over with the carrier, sub-category = the carrier', async () => {
      etats.set('factures-transport', { mode: 'actif', options: {} })
      fil = [mail('m1', facture)]
      const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
      const res = resultatTriage(r)
      expect(recusTransport).toEqual([{ id: 'm1', expediteur: { type: 'transporteur', id: 12, nom: 'MAZET', par: 'adresse' }, lancePar: null }])
      expect(res.transmissions).toMatchObject([{ categorie: 'facture_transport', agent: 'factures-transport', nom: 'Transport', statut: 'transmis', runs: [{ id: 'tr-m1' }] }])
      expect(res.sousCategories.facture_transport).toBe('MAZET')
      expect(labels).toEqual([{ op: 'add', nom: 'Tricobot/Facture transport' }])
    })

    it('from anyone else: not handed over, « transporteur inconnu »', async () => {
      etats.set('factures-transport', { mode: 'actif', options: {} })
      fil = [mail('m1', { ...facture, de: 'Inconnu <compta@transports-x.fr>' })]
      const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
      expect(recusTransport).toEqual([])
      expect(resultatTriage(r).transmissions[0]).toMatchObject({ agent: 'factures-transport', statut: 'non_transmis' })
      expect(resultatTriage(r).transmissions[0].raison).toMatch(/^transporteur inconnu/)
    })

    it('the agent off: not handed over, « à l’arrêt »', async () => {
      fil = [mail('m1', facture)]
      const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
      expect(recusTransport).toEqual([])
      expect(resultatTriage(r).transmissions[0]).toMatchObject({ statut: 'non_transmis', raison: 'Transport est à l’arrêt' })
    })
  })

  it('a simulation stores nothing and refuses actif', async () => {
    await trierMessage('m1', 't1', { mode: 'essai', version, source: 'gmail', lancePar: null, simulation: true })
    expect(runs.get('triage')).toBeUndefined()
    await expect(trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null, simulation: true })).rejects.toThrow()
  })
})

describe('sonderBoite', () => {
  it('a mail whose triage fails leaves an « erreur » run, retried next time', async () => {
    const state = { mode: 'essai', startedAt: new Date(Date.now() - 3600_000).toISOString() } as AgentState
    fil = [mail('m1'), mail('m2', { date: '2026-10-05T08:00:00.000Z' })]
    reponse = null as unknown as typeof reponse // an unreadable answer: the triage throws
    const r1 = await sonderBoite(state, version)
    expect(r1.map((r) => r.statut)).toEqual(['erreur', 'erreur'])
    reponse = { raison: 'Rien de précis.', categories: [] }
    const r2 = await sonderBoite(state, version)
    expect(r2.map((r) => [r.message?.id, r.statut, resultatTriage(r).categories[0]])).toEqual([['m1', 'trie', 'autre'], ['m2', 'trie', 'autre']])
    expect(await sonderBoite(state, version)).toEqual([])
  })
})

describe('corrigerTriage', () => {
  // The fixture's mail is of 2026-10-05 07:57 UTC: corrected the same morning.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-05T09:00:00.000Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  it('a correction re-labels, hands the mail to the new category’s agent and scores an échec with why', async () => {
    etats.set('factures-ennoblisseur', { mode: 'actif', options: {} })
    reponse = { raison: 'Point du jour.', categories: ['sous_traitant'] }
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    expect(labels).toEqual([{ op: 'add', nom: 'Tricobot/Échange sous-traitant' }])
    labels.length = 0
    const c = await corrigerTriage(r.id, ['facture_sous_traitant'], 'La facture FA2974 est jointe.', par)
    expect(recusFactures).toEqual(['m1'])
    expect(labels).toEqual([{ op: 'remove', nom: 'Tricobot/Échange sous-traitant' }, { op: 'add', nom: 'Tricobot/Facture sous-traitant/MATEL' }])
    const res = resultatTriage(c!.run)
    expect(res.categories).toEqual(['facture_sous_traitant'])
    expect(res.categoriesAgent).toEqual(['sous_traitant'])
    expect(res.corrections).toHaveLength(1)
    expect(c!.run.evaluation).toMatchObject({ note: 'echec', commentaire: 'La facture FA2974 est jointe.' })
  })

  it('a run stored before the rename (« ETM/… ») is corrected under Tricobot/, never an « ETM/X » looked up', async () => {
    reponse = { raison: 'Point du jour.', categories: ['sous_traitant'] }
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    resultatTriage(r).libelles = ['ETM/Échange sous-traitant']
    labels.length = 0
    const c = await corrigerTriage(r.id, ['autre'], 'Rien à voir.', par)
    expect(labels).toEqual([{ op: 'remove', nom: 'Tricobot/Échange sous-traitant' }, { op: 'add', nom: 'Tricobot/Autre' }])
    expect(resultatTriage(c!.run).libelles).toEqual(['Tricobot/Autre'])
  })

  it('removing a category an agent already handled lists it (never undone)', async () => {
    etats.set('bl-ennoblisseur', { mode: 'actif', options: {} })
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    const c = await corrigerTriage(r.id, ['sous_traitant'], 'Pas un BL, une relance.', par)
    expect(c!.dejaTraites).toMatchObject([{ agent: 'bl-ennoblisseur', runs: [{ id: 'bl-m1' }] }])
  })

  it('a why is required; going back to the model’s categories withdraws the score', async () => {
    const r = await trierMessage('m1', 't1', { mode: 'essai', version, source: 'gmail', lancePar: null })
    await expect(corrigerTriage(r.id, ['qualite'], '  ', par)).rejects.toThrow(CorrectionInvalide)
    await expect(corrigerTriage(r.id, ['bl_ennoblisseur'], 'x', par)).rejects.toThrow(CorrectionInvalide)
    await corrigerTriage(r.id, ['qualite'], 'Réclamation.', par)
    const back = await corrigerTriage(r.id, ['bl_ennoblisseur'], '', par)
    expect(back!.run.evaluation).toBeNull()
    expect(resultatTriage(back!.run).corrections).toHaveLength(2)
  })

  it('an old mail: the labels, the log and the score as ever, but nothing is handed to an agent', async () => {
    etats.set('factures-ennoblisseur', { mode: 'actif', options: {} })
    reponse = { raison: 'Point du jour.', categories: ['sous_traitant'] }
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    labels.length = 0
    // Two months later, from the console's mail list.
    vi.setSystemTime(new Date('2026-12-05T16:00:00.000Z'))
    const c = await corrigerTriage(r.id, ['facture_sous_traitant'], 'La facture FA2974 est jointe.', par)
    expect(recusFactures).toEqual([])
    expect(runs.get('factures-ennoblisseur') ?? []).toEqual([])
    const res = resultatTriage(c!.run)
    expect(res.categories).toEqual(['facture_sous_traitant'])
    expect(res.corrections).toHaveLength(1)
    expect(c!.run.evaluation).toMatchObject({ note: 'echec', commentaire: 'La facture FA2974 est jointe.' })
    // The label moves; its sub-category is the sender's company (no agent read the PDF).
    expect(labels.map((l) => l.op)).toEqual(['remove', 'add'])
    expect(labels[1].nom.startsWith('Tricobot/Facture sous-traitant')).toBe(true)
    // What did not happen is said on the run, never retried.
    // (The first one is the triage's own: the BL agent, behind « Échange sous-traitant », was off.)
    expect(res.transmissions).toHaveLength(2)
    expect(res.transmissions[1]).toMatchObject({ categorie: 'facture_sous_traitant', agent: 'factures-ennoblisseur', statut: 'non_transmis', runs: [] })
    expect(res.transmissions[1].raison).toContain(`${CORRECTION_TRANSMET_JOURS} jours`)
  })

  it('correctionTransmet: an « actif » run on a mail of at most 7 days, by the mail’s own date', () => {
    const jour = 86_400_000
    const recu = Date.parse('2026-10-05T07:57:00.000Z')
    const run = (mode: 'actif' | 'essai', date = '2026-10-05T07:57:00.000Z', createdAt = '2026-10-05T07:58:00.000Z') =>
      ({ mode, createdAt, message: { id: 'm', threadId: 't', de: '', sujet: '', date } })
    expect(CORRECTION_TRANSMET_JOURS).toBe(7)
    expect(correctionTransmet(run('actif'), recu + 7 * jour)).toBe(true)
    expect(correctionTransmet(run('actif'), recu + 7 * jour + 1)).toBe(false)
    expect(correctionTransmet(run('essai'), recu)).toBe(false)
    // A mail triaged late (a backfill): its own date counts, not the run's.
    expect(correctionTransmet(run('actif', '2026-10-05T07:57:00.000Z', '2026-12-01T10:00:00.000Z'), Date.parse('2026-12-02T10:00:00.000Z'))).toBe(false)
    // No readable date on the mail: the run's.
    expect(correctionTransmet(run('actif', '', '2026-12-01T10:00:00.000Z'), Date.parse('2026-12-02T10:00:00.000Z'))).toBe(true)
  })

  it('remplace: the author amends the latest correction in place, from what stands now', async () => {
    etats.set('factures-ennoblisseur', { mode: 'actif', options: {} })
    reponse = { raison: 'Point du jour.', categories: ['sous_traitant'] }
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    await corrigerTriage(r.id, ['qualite'], 'Dans le mauvais sens.', par)
    labels.length = 0
    const c = await corrigerTriage(r.id, ['facture_sous_traitant'], 'La facture FA2974 est jointe.', par, undefined, undefined, { remplace: true })
    const res = resultatTriage(c!.run)
    expect(res.categories).toEqual(['facture_sous_traitant'])
    expect(res.corrections).toHaveLength(1)
    expect(res.corrections[0]).toMatchObject({ avant: ['sous_traitant'], apres: ['facture_sous_traitant'], commentaire: 'La facture FA2974 est jointe.' })
    expect(labels.map((l) => l.op)).toEqual(['remove', 'add'])
    expect(labels[1].nom).toBe('Tricobot/Facture sous-traitant/MATEL')
    expect(recusFactures).toEqual(['m1'])
    expect(c!.run.evaluation).toMatchObject({ note: 'echec', commentaire: 'La facture FA2974 est jointe.' })
  })

  it('remplace: the why alone, no label nor hand-over work; a why is still required', async () => {
    reponse = { raison: 'Point du jour.', categories: ['sous_traitant'] }
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    await corrigerTriage(r.id, ['qualite'], 'Réclamtion.', par)
    labels.length = 0
    await expect(corrigerTriage(r.id, ['qualite'], ' ', par, undefined, undefined, { remplace: true })).rejects.toThrow(CorrectionInvalide)
    const c = await corrigerTriage(r.id, ['qualite'], 'Réclamation.', par, undefined, undefined, { remplace: true })
    expect(labels).toEqual([])
    expect(c!.dejaTraites).toEqual([])
    const res = resultatTriage(c!.run)
    expect(res.corrections).toHaveLength(1)
    expect(res.corrections[0]).toMatchObject({ avant: ['sous_traitant'], apres: ['qualite'], commentaire: 'Réclamation.' })
    expect(c!.run.evaluation).toMatchObject({ note: 'echec', commentaire: 'Réclamation.' })
    // Without remplace the same categories are still refused.
    await expect(corrigerTriage(r.id, ['qualite'], 'x', par)).rejects.toThrow(CorrectionInvalide)
  })

  it('remplace: back to the model’s categories withdraws the score, the entry stays', async () => {
    const r = await trierMessage('m1', 't1', { mode: 'essai', version, source: 'gmail', lancePar: null })
    await corrigerTriage(r.id, ['qualite'], 'Réclamation.', par)
    const c = await corrigerTriage(r.id, ['bl_ennoblisseur'], '', par, undefined, undefined, { remplace: true })
    expect(c!.run.evaluation).toBeNull()
    expect(resultatTriage(c!.run).corrections).toHaveLength(1)
    expect(resultatTriage(c!.run).categories).toEqual(['bl_ennoblisseur'])
  })

  it('remplace: refused without a correction, or for someone else’s', async () => {
    const r = await trierMessage('m1', 't1', { mode: 'essai', version, source: 'gmail', lancePar: null })
    await expect(corrigerTriage(r.id, ['qualite'], 'x', par, undefined, undefined, { remplace: true })).rejects.toThrow('pas de correction')
    await corrigerTriage(r.id, ['qualite'], 'Réclamation.', par)
    const autre = { id: 2, nom: 'Isabelle' }
    await expect(corrigerTriage(r.id, ['sous_traitant'], 'y', autre, undefined, undefined, { remplace: true })).rejects.toThrow('auteur')
  })

  it('an essai run is corrected without label nor hand-off', async () => {
    etats.set('factures-ennoblisseur', { mode: 'actif', options: {} })
    const r = await trierMessage('m1', 't1', { mode: 'essai', version, source: 'gmail', lancePar: null })
    await corrigerTriage(r.id, ['facture_sous_traitant'], 'Facture.', par)
    expect(recusFactures).toEqual([])
    expect(labels).toEqual([])
  })
})

// ── One Triage per mailbox (Vincent 2026-12-11) ──────────

const { TRIAGES, TRIAGE_ISABELLE_SLUG, triageDe } = await import('./constantes.js')
const isabelle = triageDe(TRIAGE_ISABELLE_SLUG)!

const { DESTINATAIRES } = await import('./transmission.js')
const { CATEGORIES } = await import('./categories.js')
const { masquerRunTriage } = await import('./acces.js')

describe('Triage of isabelle@ (labels, and its purchases to « Achats › Divers »)', () => {
  const achat = { de: 'Amazon.fr <confirmation-commande@amazon.fr>', sujet: 'Expédié : "TP-Link Omada Switch PoE..."', piecesJointes: [] }
  const enService = () => etats.set('suivi-achats', { mode: 'actif', competences: { suivi: { mode: 'supervise' } } } as unknown as Partial<AgentState>)

  it('actif: labels in isabelle@; a BL landing there is handed to no agent, the dyer from the sender', async () => {
    etats.set('bl-ennoblisseur', { mode: 'actif', options: {} })
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null, triage: isabelle })
    const res = resultatTriage(r)
    expect(r.slug).toBe(TRIAGE_ISABELLE_SLUG)
    expect(res.transmissions).toEqual([])
    expect(recusBl).toEqual([])
    expect(res.sousCategories.bl_ennoblisseur).toBe('MATEL')
    expect(labels).toEqual([{ op: 'add', nom: 'Tricobot/BL ennoblisseur/MATEL' }])
    expect([...boites]).toEqual(['isabelle@etsmalterre.com'])
    expect(runs.get('triage')).toBeUndefined()
  })

  it('a carrier\'s invoice stays in isabelle@: never handed to Transport', async () => {
    fil = [mail('m9', { de: 'MAZET <facturation@mazet.fr>', sujet: 'Facture 61118041' })]
    reponse = { raison: 'Facture Mazet.', categories: ['facture_transport'] }
    const r = await trierMessage('m9', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null, triage: isabelle })
    expect(resultatTriage(r).transmissions).toEqual([])
    expect(recusTransport).toEqual([])
  })

  it('a mail sorted « Achat » is handed to Achats › Divers at once, read in isabelle@, with the Triage run that sorted it', async () => {
    enService()
    fil = [mail('m7', achat)]
    reponse = { raison: 'Suivi d’une commande Amazon.', categories: ['achat'] }
    const r = await trierMessage('m7', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null, triage: isabelle })
    const res = resultatTriage(r)
    expect(recusAchats).toEqual([{ id: 'm7', boite: 'isabelle@etsmalterre.com', triageRun: r.id, source: 'triage' }])
    expect(res.transmissions).toMatchObject([{ categorie: 'achat', agent: 'suivi-achats', nom: 'Achats › Divers', statut: 'transmis', runs: [{ id: 'ac-m7', statut: 'simule' }] }])
    // No sub-category from what he read; one plain label.
    expect(res.sousCategories.achat).toBeNull()
    expect(labels).toEqual([{ op: 'add', nom: 'Tricobot/Achat' }])
    expect([...boites]).toEqual(['isabelle@etsmalterre.com'])
  })

  it('his skill off: not handed over, « à l’arrêt », the mail only labelled', async () => {
    etats.set('suivi-achats', { mode: 'actif', competences: { suivi: { mode: 'off' } } } as unknown as Partial<AgentState>)
    fil = [mail('m7', achat)]
    reponse = { raison: 'x', categories: ['achat'] }
    const r = await trierMessage('m7', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null, triage: isabelle })
    expect(recusAchats).toEqual([])
    expect(resultatTriage(r).transmissions[0]).toMatchObject({ statut: 'non_transmis', raison: 'Achats › Divers est à l’arrêt' })
    expect(labels).toEqual([{ op: 'add', nom: 'Tricobot/Achat' }])
  })

  it('essai: nothing handed over', async () => {
    enService()
    fil = [mail('m7', achat)]
    reponse = { raison: 'x', categories: ['achat'] }
    const r = await trierMessage('m7', 't1', { mode: 'essai', version, source: 'gmail', lancePar: null, triage: isabelle })
    expect(recusAchats).toEqual([])
    expect(resultatTriage(r).transmissions).toEqual([])
  })

  it('contact@ does not feed him: a mail it sorts « Achat » is only labelled', async () => {
    enService()
    fil = [mail('m7', achat)]
    reponse = { raison: 'x', categories: ['achat'] }
    const r = await trierMessage('m7', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null })
    expect(recusAchats).toEqual([])
    expect(resultatTriage(r).transmissions).toEqual([])
    expect(labels).toEqual([{ op: 'add', nom: 'Tricobot/Achat' }])
  })

  it('a reading that fails is the hand-off « erreur », retried by the next polls of isabelle@ (never by contact@\'s)', async () => {
    enService()
    const state = { mode: 'actif', startedAt: new Date(Date.now() - 3_600_000).toISOString() } as AgentState
    fil = [mail('m7', { ...achat, date: new Date().toISOString() })]
    reponse = { raison: 'x', categories: ['achat'] }
    achatEchoue = true
    const [r] = await sonderBoite(state, version, null, isabelle)
    // Tried when sorted, and once more at the end of the same poll (relancer).
    expect(resultatTriage(r).transmissions[0]).toMatchObject({ statut: 'erreur', raison: 'Mistral indisponible', tentatives: 2 })
    expect(runs.get('suivi-achats')).toBeUndefined()
    // contact@'s poll leaves isabelle@'s hand-offs alone.
    fil = []
    await sonderBoite(state, version, null)
    expect(resultatTriage(runs.get(TRIAGE_ISABELLE_SLUG)![0]).transmissions[0]).toMatchObject({ statut: 'erreur', tentatives: 2 })
    // Its own next poll retries, and he reads the mail.
    fil = [mail('m7', { ...achat, date: new Date().toISOString() })]
    achatEchoue = false
    await sonderBoite(state, version, null, isabelle)
    expect(runs.get(TRIAGE_ISABELLE_SLUG)).toHaveLength(1)
    expect(resultatTriage(runs.get(TRIAGE_ISABELLE_SLUG)![0]).transmissions[0]).toMatchObject({ statut: 'transmis', tentatives: 3, runs: [{ id: 'ac-m7' }] })
    expect(recusAchats).toEqual([{ id: 'm7', boite: 'isabelle@etsmalterre.com', triageRun: r.id, source: 'triage' }])
  })

  it('polls its own mailbox into its own runs', async () => {
    const state = { mode: 'actif', startedAt: new Date(Date.now() - 3_600_000).toISOString() } as AgentState
    fil = [mail('m1', { date: new Date().toISOString() })]
    const faits = await sonderBoite(state, version, null, isabelle)
    expect(faits.map((r) => r.slug)).toEqual([TRIAGE_ISABELLE_SLUG])
    expect([...boites]).toEqual(['isabelle@etsmalterre.com'])
    // Its runs are its own: contact@'s Triage would still triage the same id.
    expect(runs.get('triage')).toBeUndefined()
  })

  it('a correction moves its labels, and hands the mail over only for a category this mailbox feeds', async () => {
    enService()
    etats.set('factures-ennoblisseur', { mode: 'actif', options: {} })
    fil = [mail('m1', { date: new Date().toISOString() })]
    reponse = { raison: 'x', categories: ['autre'] }
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null, triage: isabelle })
    expect(correctionTransmet(r)).toBe(true)
    labels.length = 0
    // To an invoice: the agent behind reads contact@, never isabelle@.
    const c = await corrigerTriage(r.id, ['facture_sous_traitant'], 'facture MATEL', par, undefined, undefined, { triage: isabelle })
    expect(c!.run.slug).toBe(TRIAGE_ISABELLE_SLUG)
    expect(resultatTriage(c!.run).transmissions).toEqual([])
    expect(recusFactures).toEqual([])
    expect(labels).toEqual([{ op: 'remove', nom: 'Tricobot/Autre' }, { op: 'add', nom: 'Tricobot/Facture sous-traitant/MATEL' }])
    expect(c!.run.evaluation?.note).toBe('echec')
    // To a purchase: handed to Achats › Divers.
    const c2 = await corrigerTriage(r.id, ['achat'], 'commande Amazon', par, undefined, undefined, { triage: isabelle })
    expect(recusAchats).toEqual([{ id: 'm1', boite: 'isabelle@etsmalterre.com', triageRun: r.id, source: 'triage' }])
    expect(resultatTriage(c2!.run).transmissions).toMatchObject([{ agent: 'suivi-achats', statut: 'transmis' }])
    // contact@'s Triage does not know that run.
    expect(await corrigerTriage(r.id, ['qualite'], 'x', par)).toBeNull()
  })

  it('an old mail corrected to « Achat »: said « non transmis », never read today', async () => {
    enService()
    fil = [mail('m1', { date: '2026-09-20T08:00:00.000Z' })]
    reponse = { raison: 'x', categories: ['indesirable'] }
    const r = await trierMessage('m1', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null, triage: isabelle })
    expect(correctionTransmet(r)).toBe(false)
    const c = await corrigerTriage(r.id, ['achat'], 'commande Amazon', par, undefined, undefined, { triage: isabelle })
    expect(recusAchats).toEqual([])
    expect(resultatTriage(c!.run).transmissions).toMatchObject([{ agent: 'suivi-achats', statut: 'non_transmis' }])
  })

  it('each mailbox names the agents it feeds: contact@ the dyers\' and Transport, isabelle@ Achats › Divers alone', () => {
    expect(TRIAGES.map((t) => [t.slug, t.boite, t.cibles])).toEqual([
      ['triage', 'contact@etsmalterre.com', ['bl-ennoblisseur', 'factures-ennoblisseur', 'factures-transport']],
      ['triage-isabelle', 'isabelle@etsmalterre.com', ['suivi-achats']],
    ])
    // Every agent named is one the Triage can hand to, and every agent behind a category has a mailbox feeding it.
    for (const t of TRIAGES) for (const c of t.cibles) expect(DESTINATAIRES[c]?.slug).toBe(c)
    for (const c of CATEGORIES) if (c.cible) expect(TRIAGES.some((t) => t.cibles.includes(c.cible!))).toBe(true)
  })

  it('a non-reader sees who got the mail, never the line of what the agent read in it', async () => {
    enService()
    fil = [mail('m7', achat)]
    reponse = { raison: 'x', categories: ['achat'] }
    const r = await trierMessage('m7', 't1', { mode: 'actif', version, source: 'gmail', lancePar: null, triage: isabelle })
    expect(resultatTriage(r).transmissions[0].runs[0].resume).toBe('Switch PoE : expédié le 13/12/2026')
    const t = resultatTriage(masquerRunTriage(r)).transmissions[0]
    expect(t).toMatchObject({ agent: 'suivi-achats', nom: 'Achats › Divers', statut: 'transmis', runs: [{ id: 'ac-m7', statut: 'simule', resume: '' }] })
  })
})

describe('reprise (the mails received before the Triage started)', () => {
  const etat = (extra: Record<string, unknown> = {}) => ({
    debut: '', fin: null, lancePar: par, jours: 90, du: '2026-09-12T00:00:00.000Z', au: '2026-12-11T17:20:45.000Z',
    total: 0, deja: 0, tries: 0, erreurs: 0, coutUsd: 0, erreur: null, ...extra,
  })

  it('reads from N days back to the start (+ one minute), only on a Triage in service', () => {
    const maintenant = Date.parse('2026-12-11T20:00:00.000Z')
    const p = periodeReprise({ mode: 'actif', startedAt: '2026-12-11T17:19:45.000Z' }, 90, maintenant)
    expect(new Date(p.du).toISOString()).toBe('2026-09-12T20:00:00.000Z')
    expect(new Date(p.au).toISOString()).toBe('2026-12-11T17:20:45.000Z')
    expect(() => periodeReprise({ mode: 'essai', startedAt: '2026-12-11T17:19:45.000Z' }, 90, maintenant)).toThrow(RepriseRefusee)
    expect(() => periodeReprise({ mode: 'actif', startedAt: null }, 90, maintenant)).toThrow(RepriseRefusee)
    expect(() => periodeReprise({ mode: 'actif', startedAt: '2026-12-11T17:19:45.000Z' }, 91, maintenant)).toThrow(RepriseRefusee)
    expect(() => periodeReprise({ mode: 'actif', startedAt: '2026-09-01T00:00:00.000Z' }, 30, maintenant)).toThrow(/Rien à reprendre/)
  })

  it('labels every mail as in actif, stores « reprise » runs, hands NOTHING over even from contact@, skips a mail already sorted', async () => {
    etats.set('bl-ennoblisseur', { mode: 'actif', options: {} })
    fil = [mail('m1'), mail('m2'), mail('m3')]
    runs.set('triage', [{ id: 'x', slug: 'triage', message: { id: 'm2' }, statut: 'trie', source: 'gmail' } as AgentRun])
    const e = etat()
    await reprendre(TRIAGE_CONTACT, version, e, par)
    const stockes = runs.get('triage')!.filter((r) => r.source === 'reprise')
    expect(stockes.map((r) => r.message!.id)).toEqual(['m1', 'm3'])
    expect(stockes.every((r) => r.mode === 'actif' && r.statut === 'trie')).toBe(true)
    expect(recusBl).toEqual([])
    expect(stockes.every((r) => resultatTriage(r).transmissions.length === 0)).toBe(true)
    expect(labels.filter((l) => l.op === 'add')).toHaveLength(2)
    expect(e).toMatchObject({ total: 3, deja: 1, tries: 2, erreurs: 0 })
    expect(e.coutUsd).toBeCloseTo(0.0008)
  })

  it('launched again, it resumes: nothing sorted twice', async () => {
    fil = [mail('m1'), mail('m2')]
    await reprendre(TRIAGE_CONTACT, version, etat(), par)
    const e = etat()
    await reprendre(TRIAGE_CONTACT, version, e, par)
    expect(runs.get('triage')!.map((r) => r.message!.id)).toEqual(['m1', 'm2'])
    expect(e).toMatchObject({ total: 2, deja: 2, tries: 0 })
  })

  it('a run of a reprise is out of the score, still a correctable run', async () => {
    const { horsScore } = await vi.importActual<typeof import('../store.js')>('../store.js')
    expect(horsScore({ source: 'reprise' })).toBe(true)
    expect(horsScore({ source: 'essai_manuel' })).toBe(true)
    expect(horsScore({ source: 'gmail' })).toBe(false)
    fil = [mail('m1', { date: '2026-09-20T08:00:00.000Z' })]
    await reprendre(TRIAGE_CONTACT, version, etat(), par)
    const r = runs.get('triage')![0]
    // An old mail: correcting it hands nothing over (CORRECTION_TRANSMET_JOURS).
    expect(correctionTransmet(r, Date.parse('2026-12-11T20:00:00.000Z'))).toBe(false)
  })
})
