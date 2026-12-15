import { describe, it, expect } from 'vitest'
import type { AgentRun } from '../store.js'
import type { Saisie } from './saisies.js'
import { presenceBl } from './presence-mail.js'
import { mailRegle } from './archivage-mail.js'
import { texteReception } from './reception-bl.js'

const MAIL = { id: '1a134ff08898f793', threadId: '1a134ff08898f793', de: 'Céline <celine@matel.example>', sujet: 'BL 109401', date: '2026-12-12T08:00:00.000Z' }

function run(id: string, statut: AgentRun['statut'], extra: Partial<AgentRun> = {}, resultat: Record<string, unknown> = {}): AgentRun {
  return {
    id, slug: 'bl-ennoblisseur', createdAt: `2026-12-12T08:0${id.length}:00.000Z`, source: 'triage', mode: 'actif', message: MAIL, fichiers: [],
    version: 6, model: 'm', statut, resume: '', coutUsd: 0, dureeMs: 0,
    resultat: { extraction: { numero_bordereau: '109401A', pieces: [{}, {}, {}] }, resolution: { commandeId: 9040, lot: 'MA109401' }, controles: [], ...resultat },
    ...extra,
  }
}

const proposition = texteReception({
  bordereau: '109401A', lot: 'MA109401', ennoblisseur: 'MATEL',
  pieces: [1, 2, 3].map((n) => ({ numero: `3510/${n}`, poids: 20, metrage: 45, observations: '' })),
})

function saisie(runId: string, statut: Saisie['statut'], extra: Partial<Saisie> = {}): Saisie {
  return {
    id: 1, agent: 'bl-ennoblisseur', competence: 'bl', version: 6, runId, messageId: MAIL.id, threadId: MAIL.threadId, creeLe: '2026-12-12T08:01:00.000Z',
    mode: 'supervise', decision: 'saisie', idsousTraitant: 9, idcommande: 9040, idligne: 77, champ: 'reception', valeurAvant: null,
    proposition, ecrit: false, explication: '', citation: '', statut, valeurFinale: null, commentaire: null,
    douteJustifie: null, douteCommentaire: null, revuPar: null, revuLe: null, ...extra,
  }
}

describe('presenceBl: Tricobot on the mail of a BL', () => {
  it('waits over the mail for whoever validates the réception he prepared', () => {
    const p = presenceBl([run('a', 'ecrit')], [saisie('a', 'a_revoir')], true)!
    expect(p.etat).toBe('attend')
    expect(p.pourToi).toBe(true)
    expect(p.titre).toBe('J’ai traité ce mail.')
    expect(p.lignes).toEqual(['J’ai préparé la réception du BL 109401A sur la commande 9040 : 3 rouleaux, lot MA109401.'])
    expect(p.consigne).toBe('Merci de vérifier ma saisie dans ETM : rien n’est réceptionné tant que tu n’as pas validé.')
    expect(p.lien).toEqual({ libelle: 'Ouvrir la commande 9040', chemin: '/sous-traitants/ennoblissement?commande=9040' })
    expect(p.archive).toBe(false)
  })

  it('only says it to someone who cannot validate', () => {
    const p = presenceBl([run('a', 'ecrit')], [saisie('a', 'a_revoir')], false)!
    expect(p.etat).toBe('attend')
    expect(p.pourToi).toBe(false)
    expect(p.consigne).toBe('Rien n’est réceptionné tant que ma saisie n’a pas été validée dans ETM.')
  })

  it('asks for help on a blocked BL, with his reason', () => {
    const p = presenceBl([run('a', 'a_verifier')], [saisie('a', 'a_revoir', { decision: 'aide', explication: 'La pièce 3510/4 n’est pas sur cette commande.\nAutre ligne.\nTroisième.' })], true)!
    expect(p.titre).toBe('J’ai lu ce mail, mais j’ai besoin de toi.')
    expect(p.lignes[0]).toBe('BL 109401A, commande 9040 : je n’ai pas pu préparer sa réception seul. La pièce 3510/4 n’est pas sur cette commande. Autre ligne.')
    expect(p.consigne).toBe('Dis-moi quoi faire dans ETM.')
    expect(p.lien?.libelle).toBe('Ouvrir la commande 9040')
  })

  it('has no order to open for a BL he could not attach', () => {
    const p = presenceBl([run('a', 'a_verifier')], [saisie('a', 'a_revoir', { decision: 'aide', idcommande: 0, explication: 'Commande inconnue' })], true)!
    expect(p.lien).toBeNull()
    expect(p.lignes).toEqual(['BL 109401A : je n’ai pas su le rattacher à une commande. Commande inconnue.'])
    expect(p.consigne).toBe('Il est à réceptionner à la main dans ETM.')
  })

  it('stays calm once validated, and says who did', () => {
    const r = run('a', 'ecrit', {}, { mailArchive: { le: '2026-12-12T10:00:00.000Z' } })
    const p = presenceBl([r], [saisie('a', 'validee', { revuPar: 'Isabelle Dupont', revuLe: '2026-12-12T10:00:00.000Z' })], true)!
    expect(p).toEqual({
      etat: 'fait', pourToi: false, titre: 'C’est bon, j’ai géré ce mail.',
      lignes: ['BL 109401A : 3 rouleaux réceptionnés sur la commande 9040, validé par Isabelle Dupont le 12/12.', 'J’ai archivé ce mail.'],
      consigne: null,
      lien: { libelle: 'Voir la commande 9040', chemin: '/sous-traitants/ennoblissement?commande=9040' },
      archive: true,
    })
  })

  it('says what he did alone', () => {
    const p = presenceBl([run('a', 'ecrit')], [saisie('a', 'autonome', { mode: 'autonome', ecrit: true })], true)!
    expect(p.etat).toBe('fait')
    expect(p.lignes).toEqual(['J’ai réceptionné seul le BL 109401A sur la commande 9040 : 3 rouleaux, lot MA109401.'])
  })

  it('tells a correction, a refusal and an aide settled', () => {
    const qui = { revuPar: 'Isabelle', revuLe: '2026-12-12T10:00:00.000Z' }
    expect(presenceBl([run('a', 'ecrit')], [saisie('a', 'corrigee', qui)], true)!.lignes[0]).toBe('BL 109401A : réceptionné sur la commande 9040, corrigé par Isabelle le 12/12.')
    expect(presenceBl([run('a', 'ecrit')], [saisie('a', 'supprimee', qui)], true)!.lignes[0]).toBe('BL 109401A : pas à réceptionner, décidé par Isabelle le 12/12.')
    expect(presenceBl([run('a', 'a_verifier')], [saisie('a', 'resolue', { ...qui, decision: 'aide', valeurFinale: proposition })], true)!.lignes[0]).toBe('BL 109401A : réceptionné sur la commande 9040 par Isabelle le 12/12.')
    expect(presenceBl([run('a', 'a_verifier')], [saisie('a', 'resolue', { ...qui, decision: 'aide' })], true)!.lignes[0]).toBe('BL 109401A : rien à réceptionner, décidé par Isabelle le 12/12.')
  })

  it('waits as long as one BL of the mail waits', () => {
    const p = presenceBl([run('a', 'ecrit'), run('bb', 'ecrit')], [saisie('a', 'validee', { revuPar: 'Isabelle' }), saisie('bb', 'a_revoir', { id: 2 })], true)!
    expect(p.etat).toBe('attend')
    expect(p.lignes).toHaveLength(2)
    expect(p.lignes[0]).toMatch(/^J’ai préparé la réception/)
  })

  it('says nothing of a mail read in observation, of a test, of a PDF that was no BL', () => {
    expect(presenceBl([run('a', 'simule', { mode: 'essai' })], [], true)).toBeNull()
    expect(presenceBl([run('a', 'ecrit', { source: 'essai_manuel' })], [], true)).toBeNull()
    expect(presenceBl([run('a', 'ignore')], [], true)).toBeNull()
    expect(presenceBl([], [], true)).toBeNull()
  })

  it('lets a re-processed run be told by the one that replaced it', () => {
    const p = presenceBl([run('a', 'a_verifier'), run('bb', 'ecrit', { retraiteDe: 'a' })], [saisie('bb', 'a_revoir')], true)!
    expect(p.lignes).toHaveLength(1)
    expect(p.titre).toBe('J’ai traité ce mail.')
  })

  it('reads a run older than the points', () => {
    expect(presenceBl([run('a', 'ecrit')], [], true)).toMatchObject({ etat: 'fait', lignes: ['BL 109401A : réception préparée sur la commande 9040.'] })
  })
})

describe('mailRegle: when the mail of a BL leaves the inbox', () => {
  const bl = ['bl_ennoblisseur']
  const base = { runs: [run('a', 'ecrit')], points: [{ runId: 'a', statut: 'validee' }], categories: bl, autreAgent: false }

  it('archives once the réception is validated', () => {
    expect(mailRegle(base)).toEqual({ archiver: true, raison: '', seul: false })
  })

  it('archives a BL received alone, and says nobody touched it', () => {
    expect(mailRegle({ ...base, points: [{ runId: 'a', statut: 'autonome' }] })).toMatchObject({ archiver: true, seul: true })
  })

  it('never while a BL of the mail waits for a person', () => {
    expect(mailRegle({ ...base, points: [{ runId: 'a', statut: 'a_revoir' }] }).archiver).toBe(false)
    const deux = { ...base, runs: [run('a', 'ecrit'), run('bb', 'ecrit')], points: [{ runId: 'a', statut: 'validee' }, { runId: 'bb', statut: 'a_revoir' }] }
    expect(mailRegle(deux).archiver).toBe(false)
    expect(mailRegle({ ...deux, points: [{ runId: 'a', statut: 'validee' }, { runId: 'bb', statut: 'corrigee' }] }).archiver).toBe(true)
  })

  it('never a mail that is more than a BL', () => {
    expect(mailRegle({ ...base, categories: ['bl_ennoblisseur', 'sous_traitant'] }).archiver).toBe(false)
    expect(mailRegle({ ...base, categories: ['facture_fournisseur', 'bl_ennoblisseur'] }).archiver).toBe(false)
    expect(mailRegle({ ...base, categories: null }).raison).toBe('le Triage n’a pas trié ce mail')
    expect(mailRegle({ ...base, autreAgent: true }).archiver).toBe(false)
  })

  it('never a run written or blocked without its point, nor an error', () => {
    expect(mailRegle({ ...base, runs: [run('a', 'ecrit'), run('bb', 'ecrit')] }).archiver).toBe(false)
    expect(mailRegle({ ...base, runs: [run('a', 'ecrit'), run('bb', 'erreur')] }).archiver).toBe(false)
    // A second PDF that was no BL does not hold the mail.
    expect(mailRegle({ ...base, runs: [run('a', 'ecrit'), run('bb', 'ignore')] }).archiver).toBe(true)
  })

  it('never twice, never an observation, never a mail where he handled nothing', () => {
    expect(mailRegle({ ...base, runs: [run('a', 'ecrit', {}, { mailArchive: { le: '2026-12-12T10:00:00.000Z' } })] }).raison).toBe('déjà archivé par Tricobot')
    expect(mailRegle({ ...base, runs: [run('a', 'simule', { mode: 'essai' })] }).archiver).toBe(false)
    expect(mailRegle({ ...base, runs: [run('a', 'deja_importe')], points: [] }).archiver).toBe(false)
  })

  it('reads a re-processed run through the one that replaced it', () => {
    const e = { ...base, runs: [run('a', 'a_verifier'), run('bb', 'ecrit', { retraiteDe: 'a' })], points: [{ runId: 'bb', statut: 'validee' }] }
    expect(mailRegle(e).archiver).toBe(true)
  })
})
