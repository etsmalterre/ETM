import { afterEach, describe, expect, it } from 'vitest'
import { aLire, bilanObservationAchats, discernementDe, entreeAchat, essayerMail, MAX_TENTATIVES, pointsDuRun, ReponseRefusee, referenceAchat, vuePoint, type ResultatAchat } from './agent.js'
import { ACHATS_SLUG, ACHATS_TRIAGES, boiteDesAchats, boiteEssai, boitesEssaiPartagees, boiteSuivie, essaiDev } from './constantes.js'
import type { Achat, PointAchat } from './db.js'
import type { LectureAchat } from './lecture.js'
import { apportMesures, mesurer } from '../competences.js'
import type { AgentRun } from '../store.js'
import { AGENTS } from '../catalog.js'
import { masquerRunTriage } from '../triage/acces.js'

const lecture: LectureAchat = {
  raison: 'Expédition.', type: 'expedition', marchand: 'Amazon', numeroCommande: '404-1', articles: [{ designation: 'Switch PoE', quantite: 1 }], montant: null,
  dateEvenement: '2026-12-13', livraisonPrevue: null, transporteur: '', suivi: '', citation: 'votre colis est en route', certain: true, doute: '',
}

const run = (x: Partial<AgentRun> & { point?: ResultatAchat['point'] } = {}): AgentRun => {
  const { point, ...reste } = x
  return {
    id: 'r1', slug: ACHATS_SLUG, createdAt: '2026-12-13T09:00:00.000Z', source: 'triage', mode: 'actif', message: { id: 'm1', threadId: 't1', de: 'a@amazon.fr', sujet: 'Expédié', date: '2026-12-13T08:00:00.000Z' },
    fichiers: [], version: 1, model: 'm', statut: 'simule', competence: 'suivi', resume: 'Switch PoE : expédié le 13/12/2026', coutUsd: 0, dureeMs: 0,
    resultat: { boite: 'isabelle@etsmalterre.com', triageRun: 'tr1', lecture, doutes: [], phrase: 'Switch PoE : expédié le 13/12/2026', idachat: null, nouveau: true, point: point ?? null } as unknown as Record<string, unknown>,
    ...reste,
  }
}
const tri = (id: string, categories: string[], x: Partial<AgentRun> = {}): AgentRun => ({
  id: `tr-${id}`, slug: 'triage-isabelle', createdAt: '2026-12-13T08:00:00.000Z', source: 'gmail', mode: 'actif', message: { id, threadId: `t-${id}`, de: '', sujet: '', date: '' },
  fichiers: [], version: 2, model: 'm', statut: 'trie', resultat: { categories }, resume: '', coutUsd: 0, dureeMs: 0, ...x,
})

describe('the mailboxes followed', () => {
  it('Isabelle’s first, through her own Triage', () => {
    expect(ACHATS_TRIAGES.map((t) => t.boite)).toEqual(['isabelle@etsmalterre.com'])
    expect(boiteSuivie('Isabelle@etsmalterre.com')?.slug).toBe('triage-isabelle')
    expect(boiteSuivie('contact@etsmalterre.com')).toBeUndefined()
    expect(boiteSuivie(null)).toBeUndefined()
  })
  it('the agent is in the catalog, off until a pilot starts its skill in observation', () => {
    const a = AGENTS.find((x) => x.slug === ACHATS_SLUG)!
    expect(a.competences).toHaveLength(1)
    expect(a.competences![0]).toMatchObject({ cle: 'suivi', defaut: 'off', modes: ['off', 'essai', 'supervise', 'autonomie'] })
    expect(a.declenchement).toMatchObject({ type: 'releve' })
  })
})

describe('aLire (the mails a Triage sorted « Achat »)', () => {
  const depuis = Date.parse('2026-12-13T00:00:00.000Z')
  it('only the mails sorted « Achat », as the categories stand, since the agent started, oldest first', () => {
    const triages = [
      tri('b', ['achat'], { createdAt: '2026-12-13T10:00:00.000Z' }),
      tri('a', ['indesirable', 'achat']),
      tri('c', ['transport']),
      tri('d', ['achat'], { createdAt: '2026-12-12T10:00:00.000Z' }), // before the start
      tri('e', ['achat'], { statut: 'erreur' }),
    ]
    expect(aLire(triages, [], depuis).map((x) => x.id)).toEqual(['a', 'b'])
    expect(aLire(triages, [], depuis)[0]).toEqual({ id: 'a', threadId: 't-a', triageRun: 'tr-a' })
  })
  it('a mail is read once; a failed reading is retried, three times in all', () => {
    const triages = [tri('a', ['achat']), tri('b', ['achat'])]
    const lu = run({ message: { id: 'a', threadId: 't-a', de: '', sujet: '', date: '' } })
    expect(aLire(triages, [lu], depuis).map((x) => x.id)).toEqual(['b'])
    const echec = run({ statut: 'erreur', message: { id: 'b', threadId: 't-b', de: '', sujet: '', date: '' } })
    expect(aLire(triages, [lu, echec, echec], depuis).map((x) => x.id)).toEqual(['b'])
    expect(aLire(triages, [lu, ...Array(MAX_TENTATIVES).fill(echec)], depuis)).toEqual([])
  })
})

describe('the model’s input', () => {
  it('gives the mail’s day in Paris, to resolve « aujourd’hui »', () => {
    const e = entreeAchat({ de: 'Amazon <a@amazon.fr>', sujet: 'Expédié', date: '2026-12-13T23:30:00.000Z', texte: 'Votre colis arrive aujourd’hui.' })
    expect(e).toContain('Date du mail : 2026-12-14 (lundi)')
    expect(e).toContain('Objet : Expédié')
  })
})

describe('pointsDuRun (one point per mail read)', () => {
  const p = (statut: NonNullable<ResultatAchat['point']>['statut'], x: Partial<NonNullable<ResultatAchat['point']>> = {}) => ({ id: 1, decision: 'saisie' as const, statut, autonome: false, douteJustifie: null, ...x })
  it('supervisé: waits, then Oui = validée, Non = supprimée', () => {
    expect(pointsDuRun(run({ point: p('a_revoir') }))).toEqual([{ decision: 'saisie', statut: 'a_revoir', le: '2026-12-13T09:00:00.000Z' }])
    const m = mesurer([...pointsDuRun(run({ point: p('validee') })), ...pointsDuRun(run({ point: p('supprimee') }))])
    expect(m.fiabilite).toMatchObject({ num: 1, den: 2 })
  })
  it('autonomie: done alone, flagged as such', () => {
    expect(pointsDuRun(run({ point: p('autonome', { autonome: true }) }))[0]).toMatchObject({ statut: 'autonome', autonome: true })
  })
  it('an aide is judged by « je ne l’aurais pas traité sans toi. J’aurais bien fait ? »', () => {
    const [pt] = pointsDuRun(run({ statut: 'verifie', point: p('resolue', { decision: 'aide', douteJustifie: true }) }))
    expect(pt).toMatchObject({ decision: 'aide', statut: 'resolue', douteJustifie: true })
    expect(apportMesures([pt]).discernement).toBeTruthy()
  })
  it('observation: invisible until a pilot judges the run in Agents IA', () => {
    const obs = run({ mode: 'essai', point: p('observation') })
    expect(pointsDuRun(obs)).toEqual([{ decision: 'saisie', statut: 'observation', le: obs.createdAt, observation: true }])
    const juge = { ...obs, evaluation: { note: 'echec' as const, commentaire: 'Demande d’avis, pas une livraison.', par: { id: 1, nom: 'V' }, le: '2026-12-14T00:00:00.000Z' } }
    expect(pointsDuRun(juge)[0]).toMatchObject({ statut: 'corrigee', observation: true })
    const aide = { ...run({ mode: 'essai', statut: 'simule', point: p('observation', { decision: 'aide' }) }), evaluation: { ...juge.evaluation, note: 'reussite' as const } }
    expect(pointsDuRun(aide)[0]).toMatchObject({ decision: 'aide', statut: 'resolue', douteJustifie: true, observation: true })
  })
  it('an ignored mail, an error or a manual test brings no point', () => {
    expect(pointsDuRun(run({ statut: 'ignore' }))).toEqual([])
    expect(pointsDuRun(run({ statut: 'erreur', point: p('a_revoir') }))).toEqual([])
    expect(pointsDuRun(run({ source: 'essai_manuel', point: p('a_revoir') }))).toEqual([])
  })
  it('the run’s reference is the merchant and the order', () => {
    expect(referenceAchat(run())).toBe('Amazon 404-1')
  })
})

describe('what a non-reader sees of a run (a confidential mailbox)', () => {
  it('nothing of what was read: no reading, no doubts, no sentence, no résumé', () => {
    const m = masquerRunTriage(run({ point: { id: 1, decision: 'saisie', statut: 'a_revoir', autonome: false, douteJustifie: null } }))
    const res = m.resultat as unknown as ResultatAchat
    expect(res.lecture).toBeNull()
    expect(res.doutes).toEqual([])
    expect(res.phrase).toBe('')
    expect(m.resume).toBe('')
    expect(JSON.stringify(m)).not.toContain('Switch')
    // The numbers stay: the point's state, the mail's date and subject.
    expect(res.point?.statut).toBe('a_revoir')
    expect(m.message?.sujet).toBe('Expédié')
  })
})

describe('vuePoint (what the extension shows on the mail)', () => {
  const point = (x: Partial<PointAchat> = {}): PointAchat => ({
    id: 7, idachat: null, boite: 'isabelle@etsmalterre.com', messageId: 'm1', threadId: 't1', mailLe: '2026-12-13T08:00:00.000Z', sujet: 'Expédié', runId: 'r1', version: 1,
    mode: 'supervise', decision: 'saisie', lecture, doutes: [], statut: 'a_revoir', ecrit: false, archive: false, commentaire: null, douteJustifie: null, douteCommentaire: null,
    revuPar: null, revuLe: null, creeLe: '2026-12-13T09:00:00.000Z', ...x,
  })
  const achat = { id: 3, designation: 'Switch PoE', marchand: 'Amazon', statut: 'expedie' } as Achat
  it('a point read in observation is never shown', () => {
    expect(vuePoint(point({ mode: 'observation', statut: 'observation' }), null)).toBeNull()
  })
  it('supervisé: he waits for « Est-ce correct ? »', () => {
    expect(vuePoint(point(), null)).toMatchObject({ etat: 'attente', question: 'saisie', phrase: 'Switch PoE : expédié le 13/12/2026', seul: false, applicable: true })
  })
  it('Oui: written, archived, nothing more to ask', () => {
    const v = vuePoint(point({ statut: 'validee', ecrit: true, archive: true, idachat: 3, revuPar: 'Isabelle' }), achat)!
    expect(v).toMatchObject({ etat: 'enregistre', question: null, archive: true, reponduPar: 'Isabelle' })
    expect(v.achat).toEqual({ id: 3, designation: 'Switch PoE', marchand: 'Amazon', statut: 'Expédié' })
  })
  it('Non: refused, with the why', () => {
    expect(vuePoint(point({ statut: 'supprimee', commentaire: 'Achat perso.' }), null)).toMatchObject({ etat: 'refuse', question: null, commentaire: 'Achat perso.' })
  })
  it('an aide asks; settled without its judgement, « J’aurais bien fait ? » until answered', () => {
    const aide = point({ decision: 'aide', doutes: ['Pas de numéro de commande.'] })
    expect(vuePoint(aide, null)).toMatchObject({ etat: 'attente', question: 'aide', doutes: ['Pas de numéro de commande.'] })
    expect(vuePoint({ ...aide, statut: 'resolue' }, null)).toMatchObject({ etat: 'laisse', question: 'discernement' })
    expect(vuePoint({ ...aide, statut: 'resolue', ecrit: true, douteJustifie: false }, achat)).toMatchObject({ etat: 'enregistre', question: null })
  })
  it('autonomie: done alone', () => {
    expect(vuePoint(point({ mode: 'autonome', statut: 'autonome', ecrit: true, archive: true }), achat)).toMatchObject({ etat: 'enregistre', seul: true, question: null })
  })
})

describe('bilanObservationAchats (the Score in observation: a pilot says whether he read right)', () => {
  const point = (decision: 'saisie' | 'aide'): ResultatAchat['point'] => ({ id: 1, decision, statut: 'observation', autonome: false, douteJustifie: null })
  const avis = (note: 'reussite' | 'echec', commentaire = '') => ({ note, commentaire, par: { id: 1, nom: 'Vincent' }, le: '2026-12-14T10:00:00.000Z' })
  const runs: AgentRun[] = [
    run({ id: 'a', mode: 'essai', point: point('saisie'), evaluation: avis('reussite') }),
    run({ id: 'b', mode: 'essai', point: point('saisie'), evaluation: avis('echec', 'Ce n’est pas une expédition.') }),
    run({ id: 'c', mode: 'essai', point: point('saisie') }),
    run({ id: 'd', mode: 'essai', point: point('aide') }),
    // Out of it: a supervised mail, a mail with nothing to follow, an error, another version.
    run({ id: 'e', mode: 'actif', point: { id: 2, decision: 'saisie', statut: 'a_revoir', autonome: false, douteJustifie: null } }),
    run({ id: 'f', mode: 'essai', statut: 'ignore' }),
    run({ id: 'g', mode: 'essai', statut: 'erreur', point: point('saisie') }),
    run({ id: 'h', mode: 'essai', version: 2, point: point('saisie') }),
  ]

  it('counts the mails read right, read wrong, to judge, and those he would have asked about', () => {
    const b = bilanObservationAchats(runs, 1)
    expect(b.points).toEqual({ compares: 2, accords: 1, desaccords: 1, omissions: 0, aides: 1, enAttente: 1 })
    expect(b.mails).toEqual({ recus: 4, lus: 4, attente: 1, sansReaction: 0 })
    expect(b.ecarts).toEqual([expect.objectContaining({ type: 'desaccord', quoi: 'Expédié', agent: 'Switch PoE : expédié le 13/12/2026', personne: 'Ce n’est pas une expédition.', citation: 'votre colis est en route' })])
    expect(bilanObservationAchats(runs, null).points.enAttente).toBe(2)
  })

  it('carries no word of the mail for someone who does not read the mailbox', () => {
    const b = bilanObservationAchats(runs.map(masquerRunTriage), 1)
    expect(b.points.desaccords).toBe(1)
    expect(b.ecarts).toEqual([expect.objectContaining({ agent: null, personne: null, citation: '' })])
  })
})

describe('the dev trial (« Essai de dev »: a person\'s own mailbox, never in production)', () => {
  const avant = process.env.NODE_ENV
  afterEach(() => { process.env.NODE_ENV = avant })

  it('offers any mailbox no agent reads, its owner the only reader', () => {
    process.env.NODE_ENV = 'development'
    expect(essaiDev()).toBe(true)
    expect(boiteEssai(' Quelquun@EtsMalterre.com ')).toEqual({ slug: 'essai-dev', boite: 'quelquun@etsmalterre.com', transmet: false, lecteurs: ['quelquun@etsmalterre.com'] })
    expect(boiteDesAchats('quelquun@etsmalterre.com')?.slug).toBe('essai-dev')
  })

  it('the shared mailbox keeps the usual rights (the route asks a pilot); never a personal mailbox followed for real', () => {
    process.env.NODE_ENV = 'development'
    expect(boiteEssai('contact@etsmalterre.com')).toEqual({ slug: 'essai-dev', boite: 'contact@etsmalterre.com', transmet: false, lecteurs: null })
    expect(boitesEssaiPartagees()).toEqual(['contact@etsmalterre.com'])
    expect(boiteEssai('isabelle@etsmalterre.com')).toBeUndefined()
    expect(boiteDesAchats('isabelle@etsmalterre.com')?.slug).toBe('triage-isabelle')
    expect(boiteEssai(null)).toBeUndefined()
  })

  it('does not exist in production', async () => {
    process.env.NODE_ENV = 'production'
    expect(essaiDev()).toBe(false)
    expect(boiteEssai('quelquun@etsmalterre.com')).toBeUndefined()
    expect(boiteDesAchats('quelquun@etsmalterre.com')).toBeUndefined()
    expect(boiteDesAchats('contact@etsmalterre.com')).toBeUndefined()
    expect(boitesEssaiPartagees()).toEqual([])
    await expect(essayerMail({ slug: 'essai-dev', boite: 'quelquun@etsmalterre.com', transmet: false, lecteurs: ['quelquun@etsmalterre.com'] }, 'abc123', 'abc123', { id: 1, nom: 'x' }))
      .rejects.toThrow(/production/)
  })
})

describe('a doubt: « je ne l’aurais pas traité sans toi. J’aurais bien fait ? » sent with the decision', () => {
  it('Oui needs no word, and keeps one when given', () => {
    expect(discernementDe({ justifie: true })).toEqual({ douteJustifie: true, douteCommentaire: null })
    expect(discernementDe({ justifie: true, commentaire: ' Deux commandes le même jour. ' })).toEqual({ douteJustifie: true, douteCommentaire: 'Deux commandes le même jour.' })
  })
  it('Non says what would have let him decide alone, or nothing is taken', () => {
    expect(discernementDe({ justifie: false, commentaire: 'Le numéro est dans l’objet.' })).toEqual({ douteJustifie: false, douteCommentaire: 'Le numéro est dans l’objet.' })
    expect(() => discernementDe({ justifie: false, commentaire: '  ' })).toThrow(ReponseRefusee)
  })
  it('a decision sent alone (an older extension) leaves the judgement to be asked after', () => {
    expect(discernementDe({})).toBeNull()
  })
})
