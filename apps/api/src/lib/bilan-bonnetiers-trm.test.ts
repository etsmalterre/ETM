import { describe, expect, it } from 'vitest'
import { calculerBilan, cibleDe, moisDe, objectifsAu, presence, type Action, type JourPointe } from './bilan-bonnetiers-trm.js'

const H = 3_600_000
const t = (h: number, m = 0) => Date.UTC(2026, 10, 2, h, m)
const jour = (id: number, debut: number, fin: number, extra: Partial<JourPointe> = {}): JourPointe => ({
  idBonnetier: id, jour: '20261102', debut, fin, pauses: [], pauseMin: 0, prevu: null, ...extra,
})
const A = { id: 1, prenom: 'A', nom: '' }
const B = { id: 2, prenom: 'B', nom: '' }

describe('presence', () => {
  it('cuts the pauses out of the day', () => {
    const j = jour(1, t(5), t(12), { pauses: [{ debut: t(9), fin: t(9, 20) }] })
    expect(presence(j)).toEqual([{ debut: t(5), fin: t(9) }, { debut: t(9, 20), fin: t(12) }])
  })
  it('an open day has no presence', () => {
    expect(presence({ ...jour(1, t(5), t(12)), fin: null })).toEqual([])
  })
})

describe('part prise', () => {
  it('owes an action to everyone clocked in at that moment', () => {
    // A 5-12, B 9-16: two actions at 10h (shared), one at 6h (A alone), one at 14h (B alone).
    const actions: Action[] = [
      { tache: 'fins', idBonnetier: 1, ms: t(10) },
      { tache: 'fins', idBonnetier: 1, ms: t(10, 30) },
      { tache: 'fins', idBonnetier: 1, ms: t(6) },
      { tache: 'fins', idBonnetier: 2, ms: t(14) },
    ]
    const r = calculerBilan([A, B], [jour(1, t(5), t(12)), jour(2, t(9), t(16))], actions, [])
    const [a, b] = r.bonnetiers
    expect(a.taches.fins).toEqual({ fait: 3, du: 2, part: 150 })
    expect(b.taches.fins).toEqual({ fait: 1, du: 2, part: 50 })
  })

  it('a pause takes the bonnetier out of the pool', () => {
    const actions: Action[] = [{ tache: 'nettoyages', idBonnetier: 2, ms: t(10, 10) }]
    const r = calculerBilan(
      [A, B],
      [jour(1, t(5), t(12), { pauses: [{ debut: t(10), fin: t(10, 20) }], pauseMin: 20 }), jour(2, t(9), t(16))],
      actions,
      [],
    )
    expect(r.bonnetiers[0].taches.nettoyages.du).toBe(0)
    expect(r.bonnetiers[1].taches.nettoyages).toEqual({ fait: 1, du: 1, part: 100 })
  })

  it('an action of someone not clocked in owes him alone; outsiders count for nobody', () => {
    const actions: Action[] = [
      { tache: 'defauts', idBonnetier: 2, ms: t(7) }, // B not clocked in yet
      { tache: 'visitages', idBonnetier: 19, ms: t(7) }, // Olivier
    ]
    const r = calculerBilan([A, B], [jour(1, t(5), t(12)), jour(2, t(9), t(16))], actions, [])
    expect(r.bonnetiers[0].taches.defauts.du).toBe(0)
    expect(r.bonnetiers[1].taches.defauts).toEqual({ fait: 1, du: 1, part: 100 })
    expect(r.horsBilan.visitages).toBe(1)
    expect(r.bonnetiers[0].taches.visitages.part).toBeNull()
  })

  it('weighs the overall part by the minutes of each task', () => {
    // Shared all day: A does 2 fins (10 min), B 2 défauts (2 min) → 12 min owed 6 each.
    const actions: Action[] = [
      { tache: 'fins', idBonnetier: 1, ms: t(10) },
      { tache: 'fins', idBonnetier: 1, ms: t(10, 5) },
      { tache: 'defauts', idBonnetier: 2, ms: t(10, 10) },
      { tache: 'defauts', idBonnetier: 2, ms: t(10, 15) },
    ]
    const r = calculerBilan([A, B], [jour(1, t(5), t(12)), jour(2, t(9), t(16))], actions, [])
    expect(r.bonnetiers[0].travail).toEqual({ faitMin: 10, duMin: 6, part: 166.7 })
    expect(r.bonnetiers[1].travail).toEqual({ faitMin: 2, duMin: 6, part: 33.3 })
  })
})

describe('pointeuse', () => {
  it('pauses: the minute counts, a day without Pause pressed is set apart, never averaged', () => {
    const js = [19, 21, 0, 20, 129, 23].map((p, k) => ({ ...jour(1, t(5) + k * 24 * H, t(12) + k * 24 * H), jour: `2026110${k + 1}`, pauseMin: p }))
    const p = calculerBilan([A], js, [], []).bonnetiers[0]
    expect(p.pauses).toEqual({
      jours: 4,
      auDela: 2,
      moyenneMin: 20.8,
      soldeMin: 3,
      sansPause: 1,
      tranches: [0, 2, 1, 1],
    })
    // A sortie between two lines (an arrangement) with no Pause pressed: ignored.
    const sortie = { ...jour(1, t(5), t(12)), pauseMin: 0, pauses: [{ debut: t(7), fin: t(9) }] }
    expect(calculerBilan([A], [sortie], [], []).bonnetiers[0].pauses.sansPause).toBe(0)
    // 20 min or less on 2 real days of 4.
    expect(p.indicateurs.pauses).toBe(50)
  })

  it('punctuality against the planning row, a swapped shift not judged', () => {
    const prevu = { debut: t(5), fin: t(12) }
    const js = [
      jour(1, t(5, 3), t(12), { prevu }), // on time (3 min within tolerance)
      jour(1, t(5, 12), t(12), { prevu }), // 12 min late
      jour(1, t(4, 40), t(11, 40), { prevu }), // early arrival, left 20 min early
      jour(1, t(8), t(15), { prevu }), // 3 h off: another shift
      jour(1, t(9), t(16)), // no planning row
    ]
    const p = calculerBilan([A], js, [], []).bonnetiers[0]
    expect(p.ponctualite).toEqual({ joursJuges: 3, aLHeure: 1, retards: 1, retardMin: 12, avances: 1, departsAnticipes: 1, horsPlanning: 1 })
    expect(p.indicateurs.ponctualite).toBe(33.3)
  })
})

describe('pièces laissées', () => {
  it('each poste leaves its pieces still unvisited at the departure, not the last 30 min', () => {
    const pieces = [
      { finMs: t(6), visiteMs: t(7) }, // visited during the poste
      { finMs: t(8), visiteMs: null }, // left
      { finMs: t(10), visiteMs: t(13) }, // visited after he left: left
      { finMs: t(11, 40), visiteMs: null }, // last 30 min: not his
      { finMs: t(4), visiteMs: null }, // before his poste
    ]
    const r = calculerBilan([A], [jour(1, t(5), t(12))], [], pieces)
    expect(r.bonnetiers[0].piecesLaissees).toEqual({ postes: 1, charges: 0, pieces: 2 })
    expect(r.bonnetiers[0].indicateurs.pieces_laissees).toBe(0)
  })

  it('a poste leaving 5 pieces or more is loaded, for each one who leaves', () => {
    const cinq = [6, 7, 8, 9, 10].map((h) => ({ finMs: t(h), visiteMs: null }))
    const jours = [jour(1, t(5), t(13, 5)), jour(2, t(5), t(13)), jour(1, t(5) + 24 * H, t(13) + 24 * H)]
    const r = calculerBilan([A, B], jours, [], cinq)
    expect(r.bonnetiers.map((b) => b.piecesLaissees)).toEqual([
      { postes: 2, charges: 1, pieces: 5 },
      { postes: 1, charges: 1, pieces: 5 },
    ])
    expect(r.bonnetiers.map((b) => b.indicateurs.pieces_laissees)).toEqual([50, 100])
  })
})

describe('objectifsAu', () => {
  it('takes the latest row dated on or before the day', () => {
    const o = objectifsAu(
      [
        { indicateur: 'pauses', valeur: 90, depuis: '2026-06-15' },
        { indicateur: 'pauses', valeur: 95, depuis: '2026-12-15' },
      ],
      '2026-12-01',
    )
    expect(o.pauses).toBe(90)
    const vide = objectifsAu(
      [
        { indicateur: 'pauses', valeur: 80, depuis: '2026-06-15' },
        { indicateur: 'pauses', valeur: null, depuis: '2026-09-01' },
      ],
      '2026-12-01',
    )
    expect(vide.pauses).toBeNull()
  })

  it('never gives a task share, punctuality or the pieces left an objective, even from an old row', () => {
    const o = objectifsAu(
      [
        { indicateur: 'travail', valeur: 90, depuis: '2026-06-15' },
        { indicateur: 'ponctualite', valeur: 90, depuis: '2026-06-15' },
        { indicateur: 'pieces_laissees', valeur: 2, depuis: '2026-06-15' },
      ],
      '2026-12-01',
    )
    expect(o.travail).toBeNull()
    expect(o.ponctualite).toBeNull()
    expect(o.pieces_laissees).toBeNull()
    expect(cibleDe('ponctualite', o)).toBe(100)
    expect(cibleDe('pieces_laissees', o)).toBeNull()
  })
})

describe('moisDe', () => {
  it('cuts the months to the period', () => {
    expect(moisDe('2026-10-08', '2026-12-08')).toEqual([
      { mois: '2026-10', du: '2026-10-08', au: '2026-10-31' },
      { mois: '2026-11', du: '2026-11-01', au: '2026-11-30' },
      { mois: '2026-12', du: '2026-12-01', au: '2026-12-08' },
    ])
    expect(moisDe('2026-12-15', '2027-01-03').map((m) => m.mois)).toEqual(['2026-12', '2027-01'])
  })
})

