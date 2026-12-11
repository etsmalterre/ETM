import { describe, expect, it, vi } from 'vitest'
import type { AgentRun } from '../store.js'

const EMAILS: Record<number, string | null> = { 1: 'Vincent@EtsMalterre.com', 2: 'isabelle@etsmalterre.com', 3: 'laetitia@etsmalterre.com', 4: null }
vi.mock('../../user-emails.js', () => ({ getUserEmail: async (id: number) => EMAILS[id] ?? null }))

const { lecteurAgent, lecteurTriage, masquerRunTriage } = await import('./acces.js')
const { estLecteur, triageDe, triageDeBoite, TRIAGE_CONTACT, TRIAGE_ISABELLE_SLUG } = await import('./constantes.js')
const isabelle = triageDe(TRIAGE_ISABELLE_SLUG)!

/** A request as attachUser leaves it: `idutilisateur` = the person, `userId` = who they look through. */
const req = (personne: number | undefined, vu: number | undefined = personne) =>
  ({ userId: vu, session: personne === undefined ? undefined : { idutilisateur: personne } }) as Parameters<typeof lecteurTriage>[0]

describe('who reads a Triage\'s mails (Vincent 2026-12-11)', () => {
  it('contact@: everyone the usual rights let in', async () => {
    expect(estLecteur(TRIAGE_CONTACT, null)).toBe(true)
    expect(await lecteurTriage(req(3), TRIAGE_CONTACT)).toBe(true)
    expect(await lecteurAgent(req(3), 'bl-ennoblisseur')).toBe(true)
  })

  it('isabelle@: Isabelle and Vincent, case ignored; nobody else, no account without an email, no device', async () => {
    expect(await lecteurTriage(req(2), isabelle)).toBe(true)
    expect(await lecteurTriage(req(1), isabelle)).toBe(true)
    expect(await lecteurTriage(req(3), isabelle)).toBe(false)
    expect(await lecteurTriage(req(4), isabelle)).toBe(false)
    expect(await lecteurTriage(req(undefined), isabelle)).toBe(false)
    expect(await lecteurAgent(req(3), TRIAGE_ISABELLE_SLUG)).toBe(false)
  })

  it('« Voir comme »: both the person and the account looked through must read', async () => {
    // Someone else looking through Isabelle's account reads nothing.
    expect(await lecteurTriage(req(3, 2), isabelle)).toBe(false)
    // Vincent looking through someone else sees what they see.
    expect(await lecteurTriage(req(1, 3), isabelle)).toBe(false)
    expect(await lecteurTriage(req(1, 2), isabelle)).toBe(true)
  })

  it('finds a mailbox\'s Triage, case ignored', () => {
    expect(triageDeBoite('Isabelle@etsmalterre.com')?.slug).toBe(TRIAGE_ISABELLE_SLUG)
    expect(triageDeBoite('contact@etsmalterre.com')?.slug).toBe('triage')
    expect(triageDeBoite('l.tellier@etsmalterre.com')).toBeUndefined()
  })
})

describe('masquerRunTriage', () => {
  const run = {
    id: 'r1', slug: TRIAGE_ISABELLE_SLUG, createdAt: '', source: 'gmail', mode: 'actif', lancePar: null,
    message: { id: 'm', threadId: 't', de: 'Avocat <a@cabinet.fr>', sujet: 'Dossier X', date: '' }, fichiers: [], version: 1, model: 'm', statut: 'trie',
    resultat: {
      expediteur: { adresse: 'a@cabinet.fr', organisation: null }, extrait: 'Le corps du mail', raison: 'Un avocat parle du dossier X',
      piecesJointes: ['conclusions.pdf'], categories: ['administratif'], corrections: [{ avant: ['autre'], apres: ['administratif'], commentaire: 'avocat', par: { id: 2, nom: 'Isabelle' }, le: 'x' }],
    },
    evaluation: { note: 'echec', commentaire: 'avocat', par: { id: 2, nom: 'Isabelle' }, le: 'x' },
    notesDev: [{ commentaire: 'note', par: { id: 1, nom: 'V' }, le: 'y' }],
    resume: 'Administratif — Dossier X', coutUsd: 0, dureeMs: 0,
  } as unknown as AgentRun

  it('keeps date, correspondent, subject and categories; drops every word of the content', () => {
    const m = masquerRunTriage(run)
    const res = m.resultat as Record<string, unknown>
    expect(res.extrait).toBe('')
    expect(res.raison).toBe('')
    expect(res.piecesJointes).toEqual([])
    expect((res.corrections as Array<{ commentaire: string; apres: string[] }>)[0]).toMatchObject({ commentaire: '', apres: ['administratif'] })
    expect(m.evaluation).toMatchObject({ note: 'echec', commentaire: '' })
    expect(m.notesDev?.[0].commentaire).toBe('')
    expect(res.categories).toEqual(['administratif'])
    expect(m.message?.sujet).toBe('Dossier X')
    expect((m as unknown as { contenuMasque: boolean }).contenuMasque).toBe(true)
    // The stored run is untouched.
    expect((run.resultat as Record<string, unknown>).extrait).toBe('Le corps du mail')
  })
})
