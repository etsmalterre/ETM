import { describe, expect, it } from 'vitest'
import { dateSouhaiteeUrgence, delaiAuPlusTot, ennoblissementApresTricotage, ETAPE_ATTENTE, type EntreeDelai } from './delai-au-plus-tot.js'
import { STANDARDS_DEFAUT } from './delais-standards.js'
import { ajouterJoursOuvres } from './jours-ouvres.js'

const base = (p: Partial<EntreeDelai>): EntreeDelai => ({
  kind: 'fini', quantite: 1000, fini: 0, ecru: 0, tricotage: 0, fil: 0, filAttenduLe: null, kgParUnite: 1 / 3.5,
  aujourdhui: '20261102', // a Monday
  tricoteur: { standards: STANDARDS_DEFAUT, fermetures: [] },
  ennoblisseur: { standards: STANDARDS_DEFAUT, fermetures: [] },
  ...p,
})

describe('délai au plus tôt (doctrine des délais §5 ter)', () => {
  it('nothing reserved: yarn estimate + knitter + dyer + control + reserve', () => {
    const d = delaiAuPlusTot(base({}))!
    expect(d.sansMatiere).toBe(true)
    expect(d.etapes.map((x) => x.libelle)).toEqual(['Fil', 'Tricotage', 'Ennoblissement', 'Contrôle qualité', 'Réserve Malterre'])
    expect(d.date).toBe('20270119') // 20 + 5 (286 kg ≤ 500) + 15 + 5 control + 8 working days, 11/11, 25/12, 01/01 off
  })
  it('all écru reserved: dyer + control + reserve only', () => {
    const d = delaiAuPlusTot(base({ ecru: 1000 }))!
    expect(d.sansMatiere).toBe(false)
    expect(d.etapes.map((x) => x.libelle)).toEqual(['Ennoblissement', 'Contrôle qualité', 'Réserve Malterre'])
    expect(d.date).toBe('20261211') // 15 j → 24/11 (11/11 off), + 5 j control → 01/12, + 8 j → 11/12
  })
  it('matter covering 90 % of the line serves it: the rest is ignored', () => {
    const d = delaiAuPlusTot(base({ ecru: 995 }))!
    expect(d.sansMatiere).toBe(false)
    expect(d.etapes.map((x) => x.libelle)).toEqual(['Ennoblissement', 'Contrôle qualité', 'Réserve Malterre'])
    expect(delaiAuPlusTot(base({ ecru: 899 }))!.sansMatiere).toBe(true)
  })
  it('a reference shipped « dès la réception » (#1351) has no control step ahead', () => {
    // Écru reserved: the dyer alone, then the reserve (15 j → 24/11, + 8 j → 04/12; with the control: 11/12).
    const d = delaiAuPlusTot(base({ ecru: 1000, sansControle: true }))!
    expect(d.etapes.map((x) => x.libelle)).toEqual(['Ennoblissement', 'Réserve Malterre'])
    expect(d.date).toBe('20261204')
    // Nothing reserved: the whole chain without the control.
    expect(delaiAuPlusTot(base({ sansControle: true }))!.etapes.map((x) => x.libelle)).toEqual(['Fil', 'Tricotage', 'Ennoblissement', 'Réserve Malterre'])
    // Écru at the dyer on a launched order, order « En cours »: ready on the dyer's délai (order 3905).
    const lance = delaiAuPlusTot(base({
      ecru: 1000, sansControle: true, enCours: true,
      ecruChezEnnoblisseur: [{ quantite: 1000, partenaire: 'MATEL', delai: '20261201' }],
    }))!
    expect(lance.etapes.map((x) => x.libelle)).toEqual(['Ennoblissement'])
    expect(lance.date).toBe('20261201')
    // Rolls of that reference that still cannot ship (reprise, attente décision) keep their control step.
    expect(delaiAuPlusTot(base({ fini: 1000, finiEnControle: 1000, finiRecuLe: '20261029', sansControle: true }))!.etapes[0].libelle).toBe('Contrôle qualité')
  })
  it('all fini rolls validated: ready today, no reserve', () => {
    expect(delaiAuPlusTot(base({ fini: 1000 }))).toEqual({ date: '20261102', etapes: [], sansMatiere: false })
  })
  it('fini rolls not validated: the rest of the control from their entry, then the reserve', () => {
    const d = delaiAuPlusTot(base({ fini: 1000, finiEnControle: 1000, finiRecuLe: '20261029' }))!
    expect(d.etapes.map((x) => x.libelle)).toEqual(['Contrôle qualité', 'Réserve Malterre'])
    expect(d.etapes[0]).toMatchObject({ du: '20261029', au: '20261105' }) // 29/10 + 5 working days (no 01/11 effect: Sunday)
    // A control past its standard ends today at best.
    expect(delaiAuPlusTot(base({ fini: 1000, finiEnControle: 1000, finiRecuLe: '20261001' }))!.etapes[0].au).toBe('20261102')
    // Unknown entry: counted from today.
    expect(delaiAuPlusTot(base({ fini: 1000, finiEnControle: 1000, finiRecuLe: null }))!.etapes[0]).toMatchObject({ du: '20261102', au: '20261109' })
    // Validated rolls covering the line win over the ones still in control.
    expect(delaiAuPlusTot(base({ fini: 1000, finiEnControle: 50 }))!.etapes).toEqual([])
  })
  it('the slowest portion decides; yarn on order starts at its date', () => {
    const d = delaiAuPlusTot(base({ ecru: 500, fil: 500, filAttenduLe: '20261116' }))!
    expect(d.etapes[0]).toMatchObject({ libelle: 'Fil', au: '20261116' })
    expect(d.etapes.map((x) => x.libelle)).toEqual(['Fil', 'Tricotage', 'Ennoblissement', 'Contrôle qualité', 'Réserve Malterre'])
  })
  it('yarn on a supplier order: its date, its delay on its engagement, « if it delivers today » once past', () => {
    // Mundifios promised 13/11, pushed to 27/11: 10 working days late, the line reads from the 27th.
    const d = delaiAuPlusTot(base({ fil: 1000, filAttenduLe: '20261127', filCommande: { partenaire: 'Mundifios', delai: '20261127', engagement: '20261113' } }))!
    expect(d.etapes[0]).toMatchObject({ libelle: 'Fil', au: '20261127', partenaire: 'Mundifios', engagement: '20261113', retard: 10 })
    expect(d.etapes[1]).toMatchObject({ libelle: 'Tricotage', du: '20261127' })
    // Same end date as the plain reading of filAttenduLe.
    expect(d.date).toBe(delaiAuPlusTot(base({ fil: 1000, filAttenduLe: '20261127' }))!.date)
    // On time: no delay printed.
    expect(delaiAuPlusTot(base({ fil: 1000, filCommande: { partenaire: 'Mundifios', delai: '20261127', engagement: '20261127' } }))!.etapes[0].retard).toBeUndefined()
    // Past its date: the yarn arrives today at best, the step is flagged.
    const tard = delaiAuPlusTot(base({ fil: 1000, filAttenduLe: '20261030', filCommande: { partenaire: 'Mundifios', delai: '20261030', engagement: '20261030' } }))!
    expect(tard.etapes[0]).toMatchObject({ libelle: 'Fil', au: '20261102', depasse: true, jours: 0 })
    expect(tard.date).toBe(delaiAuPlusTot(base({ fil: 1000, filAttenduLe: '20261030' }))!.date)
    // No date given: the yarn estimate.
    expect(delaiAuPlusTot(base({ fil: 1000, filCommande: { partenaire: 'Mundifios', delai: null } }))!.etapes[0]).toMatchObject({ libelle: 'Fil', estime: true, jours: 20 })
  })
  it('an urgency asked of the yarn supplier: the « Fil » step ends on the date wished, as an estimate', () => {
    // Order 3959 / yarn order 733: the supplier gave 27/11, we ask for 20/11 and wait for its answer.
    const urgence = { demandeeLe: '20261102', reponseAttendue: '20261104', aRelancer: false, dateSouhaitee: '20261120' }
    const sans = delaiAuPlusTot(base({ fil: 1000, filCommande: { partenaire: 'Weber', delai: '20261127', engagement: '20261127' } }))!
    const avec = delaiAuPlusTot(base({ fil: 1000, filCommande: { partenaire: 'Weber', delai: '20261127', engagement: '20261127', urgence } }))!
    expect(avec.etapes[0]).toMatchObject({ libelle: 'Fil', au: '20261120', estime: true, delai: '20261127', urgence })
    expect(avec.etapes[1]).toMatchObject({ libelle: 'Tricotage', du: '20261120' })
    expect(avec.date < sans.date).toBe(true)
    // On a line without a date too: the date wished stands for the yarn estimate.
    expect(delaiAuPlusTot(base({ fil: 1000, filCommande: { partenaire: 'Weber', delai: null, urgence } }))!.etapes[0])
      .toMatchObject({ libelle: 'Fil', au: '20261120', estime: true })
  })
  it('an écru line has no dyer step', () => {
    const d = delaiAuPlusTot(base({ kind: 'ecru', kgParUnite: 1, tricotage: 1000 }))!
    expect(d.etapes.map((x) => x.libelle)).toEqual(['Tricotage', 'Réserve Malterre'])
    expect(d.etapes[0].jours).toBe(10) // 1 000 kg: second band
  })
  it("a dyer's closure pushes the date", () => {
    const sans = delaiAuPlusTot(base({ ecru: 1000 }))!
    const avec = delaiAuPlusTot(base({ ecru: 1000, ennoblisseur: { standards: STANDARDS_DEFAUT, fermetures: [{ du: '20261109', au: '20261113' }] } }))!
    expect(avec.date > sans.date).toBe(true)
  })
  it('unknown kg conversion reads the longest knitter band', () => {
    const d = delaiAuPlusTot(base({ kgParUnite: null, tricotage: 1000 }))!
    expect(d.etapes[0]).toMatchObject({ libelle: 'Tricotage', jours: 15 })
  })
  // A date retained N working days after the earliest one.
  const apres = (p: Partial<EntreeDelai>, n: number) => ajouterJoursOuvres(delaiAuPlusTot(base(p))!.date, n)
  it('plan: the knitter gets its standard alone, the whole margin is écru waiting before the dyeing', () => {
    // Vincent 2026-11-16: a knitting order names no date, so no margin is handed to the knitter.
    const d10 = delaiAuPlusTot(base({ tricotage: 1000, dateRetenue: apres({ tricotage: 1000 }, 10) }))!
    const finTricot = d10.etapes.find((x) => x.libelle === 'Tricotage')!.au
    expect(d10.plan).toMatchObject({ marge: 10, attenteEcru: 10 })
    expect(d10.plan!.ennoblirLe).toBe(ajouterJoursOuvres(finTricot, 10))
    expect(d10.plan).not.toHaveProperty('tricotage')
  })
  it('plan: écru reserved, the whole margin waits before the dyeing', () => {
    const p = delaiAuPlusTot(base({ ecru: 1000, dateRetenue: apres({ ecru: 1000 }, 10) }))!.plan!
    expect(p).toMatchObject({ marge: 10, attenteEcru: 10, ennoblirLe: '20261117' }) // 02/11 + 10 working days, 11/11 off
  })
  it('no plan at the earliest date', () => {
    expect(delaiAuPlusTot(base({ ecru: 1000, dateRetenue: apres({ ecru: 1000 }, 0) }))!.plan).toBeNull()
  })
  describe('en cours (Vincent 2026-11-02): no reserve, partners on their délai', () => {
    it('écru at a dyer: its délai, then the control, no reserve', () => {
      const d = delaiAuPlusTot(base({ ecru: 1000, enCours: true, ecruChezEnnoblisseur: [{ quantite: 1000, partenaire: 'MATEL', delai: '20261110' }] }))!
      expect(d.etapes.map((x) => x.libelle)).toEqual(['Ennoblissement', 'Contrôle qualité'])
      expect(d.etapes[0]).toMatchObject({ partenaire: 'MATEL', delai: '20261110', au: '20261110', depasse: false })
      expect(d.date).toBe('20261118') // 10/11 + 5 working days, 11/11 off
    })
    it('a délai past: the dyer delivers today at best (3895 THUASNE, MATEL 30/10)', () => {
      const d = delaiAuPlusTot(base({ ecru: 1000, enCours: true, ecruChezEnnoblisseur: [{ quantite: 1000, partenaire: 'MATEL', delai: '20261030' }] }))!
      expect(d.etapes[0]).toMatchObject({ libelle: 'Ennoblissement', au: '20261102', depasse: true, jours: 0 })
      expect(d.date).toBe('20261109')
    })
    it('a délai pushed back carries its delay on the engagement (LIVA #1364: « retard MATEL 3 j »)', () => {
      const d = delaiAuPlusTot(base({ ecru: 1000, enCours: true, ecruChezEnnoblisseur: [{ quantite: 1000, partenaire: 'MATEL', delai: '20261113', engagement: '20261110' }] }))!
      expect(d.etapes[0]).toMatchObject({ engagement: '20261110', retard: 2 }) // 11/11 off
      const atemps = delaiAuPlusTot(base({ ecru: 1000, enCours: true, ecruChezEnnoblisseur: [{ quantite: 1000, partenaire: 'MATEL', delai: '20261110', engagement: '20261110' }] }))!
      expect(atemps.etapes[0].retard).toBeUndefined()
    })
    it('a dyer order without délai: its standard from today, estimated', () => {
      const d = delaiAuPlusTot(base({ ecru: 1000, enCours: true, ecruChezEnnoblisseur: [{ quantite: 1000, partenaire: 'MATEL', delai: null }] }))!
      expect(d.etapes[0]).toMatchObject({ estime: true, jours: 15, au: '20261124' })
    })
    it('écru not at a dyer yet keeps the standard; the slowest portion decides', () => {
      const d = delaiAuPlusTot(base({ ecru: 1000, enCours: true, ecruChezEnnoblisseur: [{ quantite: 500, partenaire: 'MATEL', delai: '20261030' }] }))!
      expect(d.etapes[0]).toMatchObject({ libelle: 'Ennoblissement', au: '20261124' })
      expect(d.etapes[0].partenaire).toBeUndefined()
    })
    it('knitting launched: its délai, then the dyer standard and the control', () => {
      const d = delaiAuPlusTot(base({ tricotage: 1000, enCours: true, tricotageLance: { partenaire: 'Tricotage Malterre', delai: '20261106' } }))!
      expect(d.etapes.map((x) => x.libelle)).toEqual(['Tricotage', 'Ennoblissement', 'Contrôle qualité'])
      expect(d.etapes[0]).toMatchObject({ au: '20261106', partenaire: 'Tricotage Malterre' })
    })
    it('knitting launched without a délai: the standard as an estimate, carrying the urgency asked', () => {
      const urgence = { demandeeLe: '20261102', reponseAttendue: '20261104', aRelancer: false }
      const sans = delaiAuPlusTot(base({ tricotage: 1000, enCours: true, tricotageLance: { partenaire: 'Tricotage Malterre', delai: null } }))!
      const avec = delaiAuPlusTot(base({ tricotage: 1000, enCours: true, tricotageLance: { partenaire: 'Tricotage Malterre', delai: null, urgence } }))!
      expect(sans.etapes[0]).toMatchObject({ libelle: 'Tricotage', estime: true })
      expect(sans.etapes[0].urgence).toBeUndefined()
      expect(avec.etapes[0]).toMatchObject({ libelle: 'Tricotage', estime: true, urgence })
      // An urgency without a date wished changes nothing to the estimate.
      expect(avec.date).toBe(sans.date)
      // Asked on a délai already given (« can you go faster? ») without a date: the step keeps that délai
      // and carries the urgency. Which urgency still awaits is the caller's to say (lib/urgence-sst.ts).
      const donne = delaiAuPlusTot(base({ tricotage: 1000, enCours: true, tricotageLance: { partenaire: 'Tricotage Malterre', delai: '20261106', urgence } }))!
      expect(donne.etapes[0]).toMatchObject({ au: '20261106', delai: '20261106', urgence })
      expect(donne.etapes[0].estime).toBeUndefined()
    })
    it('an urgency awaited: the step ends on the date wished, as an estimate (order 3949)', () => {
      // Tuesday 24/11: the écru at MATEL without a délai, asked for Friday 11/12 so that the line is
      // ready on 18/12 after the 5 days of control. The standard would give 15/12 → 22/12.
      const urgence = { demandeeLe: '20261124', reponseAttendue: '20261126', aRelancer: false, dateSouhaitee: '20261211' }
      const chez = (p: object) => delaiAuPlusTot(base({ aujourdhui: '20261124', ecru: 1000, enCours: true, ecruChezEnnoblisseur: [{ quantite: 1000, partenaire: 'MATEL', delai: null, ...p }] }))!
      expect(chez({}).date).toBe('20261222')
      const d = chez({ urgence })
      expect(d.etapes[0]).toEqual({ libelle: 'Ennoblissement', du: '20261124', au: '20261211', jours: 13, estime: true, partenaire: 'MATEL', delai: null, urgence })
      expect(d.date).toBe('20261218')
      // On a délai already given, asked earlier: the date wished too, still an estimate.
      const donne = chez({ delai: '20261216', urgence })
      expect(donne.etapes[0]).toMatchObject({ au: '20261211', estime: true, delai: '20261216', depasse: false })
      // A date wished already passed: the step ends today at best.
      expect(chez({ urgence: { ...urgence, dateSouhaitee: '20261120' } }).etapes[0]).toMatchObject({ au: '20261124', jours: 0 })
    })
    it('a rounding residue is not free écru: the dyer’s order decides, with its urgency (order 3945)', () => {
      // Thursday 03/12: 339,14 Ml of écru on the line, counted 339,1356 at MATEL (délai 22/12, asked
      // for 20/12). The 4 mm between the two made a step « to launch » at the standard, ending last.
      const urgence = { demandeeLe: '20261203', reponseAttendue: '20261207', aRelancer: false, dateSouhaitee: '20261220' }
      const d = delaiAuPlusTot(base({
        quantite: 347, aujourdhui: '20261203', ecru: 339.14, enCours: true,
        ecruChezEnnoblisseur: [{ quantite: 339.1356, partenaire: 'MATEL', delai: '20261222', engagement: '20261222', urgence }],
      }))!
      expect(d.etapes.map((x) => x.libelle)).toEqual(['Ennoblissement', 'Contrôle qualité'])
      expect(d.etapes[0]).toMatchObject({ au: '20261220', estime: true, partenaire: 'MATEL', delai: '20261222', urgence })
      // Écru really free beside the dyer's order still has its own step, at the standard.
      const libre = delaiAuPlusTot(base({
        quantite: 347, aujourdhui: '20261203', ecru: 339.14, enCours: true,
        ecruChezEnnoblisseur: [{ quantite: 300, partenaire: 'MATEL', delai: '20261222', urgence }],
      }))!
      expect(libre.etapes[0]).toMatchObject({ libelle: 'Ennoblissement', au: '20261224' })
      expect(libre.etapes[0].partenaire).toBeUndefined()
    })
    it('the last few % of a line never decide its date: the dyer’s order does, with its urgency (order 3966)', () => {
      // Friday 11/12: 1 300 Ml, 1 296,79 at Bontemps (no délai yet, asked for 04/01), 3,21 Ml still on
      // the knitting order (délai today). Those 3 Ml went through the dyer's standard and ended last.
      const urgence = { demandeeLe: '20261211', reponseAttendue: '20261215', aRelancer: false, dateSouhaitee: '20270104' }
      const ligne = (chez: number, tricotage: number) => delaiAuPlusTot(base({
        quantite: 1300, aujourdhui: '20261211', ecru: chez, tricotage, enCours: true,
        ecruChezEnnoblisseur: [{ quantite: chez, partenaire: 'Bontemps', delai: null, urgence }],
        tricotageLance: { partenaire: 'Tricotage Malterre', delai: '20261211' },
      }))!
      const d = ligne(1296.79, 3.21)
      expect(d.etapes.map((x) => x.libelle)).toEqual(['Ennoblissement', 'Contrôle qualité'])
      expect(d.etapes[0]).toMatchObject({ au: '20270104', partenaire: 'Bontemps', urgence })
      // Above the threshold the rest still decides: 200 Ml still to knit go through the dyer's standard.
      const reste = ligne(1100, 200)
      expect(reste.etapes.map((x) => x.libelle)).toEqual(['Tricotage', 'Ennoblissement', 'Contrôle qualité'])
      expect(reste.etapes[1].partenaire).toBeUndefined()
    })
    it('validated rolls covering the threshold make the line ready now', () => {
      const d = delaiAuPlusTot(base({ quantite: 1000, fini: 950, ecru: 50, enCours: true }))!
      expect(d.etapes).toEqual([])
      expect(d.date).toBe('20261102')
    })
    it('a float residue of the cascade is not matter still to knit', () => {
      // 347,3 − 100,1 − 247,2 leaves 2.8e-14 in floats: no knitting step for it.
      expect(347.3 - 100.1 - 247.2).toBeGreaterThan(0)
      const d = delaiAuPlusTot(base({ quantite: 347.3, fini: 100.1, ecru: 247.2, tricotage: 50, enCours: true }))!
      expect(d.etapes.map((x) => x.libelle)).toEqual(['Ennoblissement', 'Contrôle qualité'])
    })
    it('préparation keeps the reserve', () => {
      const d = delaiAuPlusTot(base({ ecru: 1000, ecruChezEnnoblisseur: [{ quantite: 1000, partenaire: 'MATEL', delai: '20261110' }] }))!
      expect(d.etapes.at(-1)!.libelle).toBe('Réserve Malterre')
    })
  })

  // Order 3949 (Vincent 2026-11-23): écru reserved, « Prête le » Friday 18/12, planned on Monday 23/11
  // to be dyed from Wednesday 25/11.
  describe('a launch date to come, and the urgency planned with it', () => {
    const partenaires = { tricoteur: base({}).tricoteur, ennoblisseur: base({}).ennoblisseur }
    const ligne = (p: Partial<EntreeDelai> = {}) => base({ ecru: 1000, enCours: true, aujourdhui: '20261125', attenteDepuis: '20261123', ...p })
    it('the timeline opens on the wait, then runs from the launch date', () => {
      const d = delaiAuPlusTot(ligne())!
      expect(d.etapes.map((x) => [x.libelle, x.du, x.au, x.jours])).toEqual([
        [ETAPE_ATTENTE, '20261123', '20261125', 2],
        ['Ennoblissement', '20261125', '20261216', 15],
        ['Contrôle qualité', '20261216', '20261223', 5],
      ])
      expect(d.date).toBe('20261223') // 3 working days after the 18/12
      // Launched today (no wait): 21/12, what « lancée aujourd'hui » reads.
      expect(delaiAuPlusTot(base({ ecru: 1000, enCours: true, aujourdhui: '20261123' }))!.date).toBe('20261221')
      // The launch day itself: no wait left to draw.
      expect(delaiAuPlusTot(ligne({ attenteDepuis: '20261125' }))!.etapes[0].libelle).toBe('Ennoblissement')
    })
    it('the date to ask of the dyer = the client date minus our control', () => {
      const p = { kind: 'fini' as const, delaiClient: '20261218', ...partenaires }
      expect(dateSouhaiteeUrgence({ ...p, etape: 'Ennoblissement' })).toBe('20261211')
      // No control on a reference shipped dès la réception: the dyer may deliver on the day.
      expect(dateSouhaiteeUrgence({ ...p, etape: 'Ennoblissement', sansControle: true })).toBe('20261218')
      // The knitter pressed instead: the dyer keeps its 15 working days after it.
      expect(dateSouhaiteeUrgence({ ...p, etape: 'Tricotage' })).toBe('20261120')
      // An écru line: no dyer to press, the knitter delivers on the day.
      expect(dateSouhaiteeUrgence({ ...p, kind: 'ecru', etape: 'Ennoblissement' })).toBeNull()
      expect(dateSouhaiteeUrgence({ ...p, kind: 'ecru', etape: 'Tricotage' })).toBe('20261218')
    })
    it('planned « en urgence », the step ends on that date and the line is ready on time', () => {
      const d = delaiAuPlusTot(ligne({ urgencePrevue: { etape: 'Ennoblissement', souhaitee: '20261211' } }))!
      expect(d.etapes[1]).toEqual({ libelle: 'Ennoblissement', du: '20261125', au: '20261211', jours: 12, urgencePrevue: true })
      expect(d.date).toBe('20261218')
    })
    it('an urgency that asks nothing (the standard is enough) or names another step changes nothing', () => {
      const std = delaiAuPlusTot(ligne())!
      expect(delaiAuPlusTot(ligne({ urgencePrevue: { etape: 'Ennoblissement', souhaitee: '20261216' } }))).toEqual(std)
      expect(delaiAuPlusTot(ligne({ urgencePrevue: { etape: 'Tricotage', souhaitee: '20261201' } }))).toEqual(std)
      // …nor one before the step starts: nothing to ask.
      expect(delaiAuPlusTot(ligne({ urgencePrevue: { etape: 'Ennoblissement', souhaitee: '20261125' } }))).toEqual(std)
    })
  })

  // Order 3911, line 040A - bleu 1721 (LIVA #1396, Tuesday 24/11): « Prête le » Friday 11/12, knitting
  // at TRM due Wednesday 25/11, no écru yet — the dyeing follows the knitting, there is no launch date.
  describe('the dyeing after a knitting in progress, planned « en urgence » without a launch date', () => {
    const partenaires = { tricoteur: base({}).tricoteur, ennoblisseur: base({}).ennoblisseur }
    const ligne = (p: Partial<EntreeDelai> = {}) => base({
      tricotage: 1000, enCours: true, aujourdhui: '20261124',
      tricotageLance: { partenaire: 'Tricotage Malterre', delai: '20261125' }, ...p,
    })
    it('at the dyer’s standard the line is 8 working days late, its dyeing starting when the knitting ends', () => {
      const d = delaiAuPlusTot(ligne())!
      expect(d.etapes.map((x) => [x.libelle, x.du, x.au, x.jours])).toEqual([
        ['Tricotage', '20261124', '20261125', 1],
        ['Ennoblissement', '20261125', '20261216', 15],
        ['Contrôle qualité', '20261216', '20261223', 5],
      ])
      expect(ennoblissementApresTricotage(d)).toMatchObject({ libelle: 'Ennoblissement', du: '20261125' })
    })
    it('the date to ask leaves the dyer 7 working days and holds the client’s date', () => {
      const souhaitee = dateSouhaiteeUrgence({ kind: 'fini', etape: 'Ennoblissement', delaiClient: '20261211', ...partenaires })!
      expect(souhaitee).toBe('20261204')
      const d = delaiAuPlusTot(ligne({ urgencePrevue: { etape: 'Ennoblissement', souhaitee } }))!
      expect(d.etapes[1]).toEqual({ libelle: 'Ennoblissement', du: '20261125', au: '20261204', jours: 7, urgencePrevue: true })
      expect(d.date).toBe('20261211')
      // The step is still the one to press: planned, nobody was asked.
      expect(ennoblissementApresTricotage(d)).not.toBeNull()
    })
    it('a knitting one day late leaves the dyer 6 days: the same date to ask, a day less', () => {
      const d = delaiAuPlusTot(ligne({ aujourdhui: '20261126', urgencePrevue: { etape: 'Ennoblissement', souhaitee: '20261204' } }))!
      expect(d.etapes[1]).toMatchObject({ du: '20261126', au: '20261204', jours: 6 })
    })
    it('not offered when the dyeing does not follow a launched knitting', () => {
      // Écru already knitted, to dye now: a launch, not the end of a knitting.
      expect(ennoblissementApresTricotage(delaiAuPlusTot(base({ ecru: 1000, enCours: true })))).toBeNull()
      // Yarn reserved but no knitting order yet: the knitting itself is still to launch.
      expect(ennoblissementApresTricotage(delaiAuPlusTot(base({ fil: 1000, enCours: true })))).toBeNull()
      // Écru already at the dyer on its order: a délai, not a standard to press.
      expect(ennoblissementApresTricotage(delaiAuPlusTot(base({
        ecru: 1000, enCours: true, ecruChezEnnoblisseur: [{ quantite: 1000, partenaire: 'MATEL', delai: '20261201' }],
      })))).toBeNull()
      // An écru line has no dyer.
      expect(ennoblissementApresTricotage(delaiAuPlusTot(ligne({ kind: 'ecru' })))).toBeNull()
    })
  })
})
