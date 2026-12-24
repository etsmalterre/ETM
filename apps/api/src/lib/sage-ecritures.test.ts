import { describe, expect, it } from 'vitest'
import { lectureSchema, refusLecture } from './sage-ecritures.js'

const ligne = (n: number, deb: number, cred: number) => ({ NumUnic: n, NumMvt: 1, NumLic: n, DtEc: '2026-07-03T00:00:00', CdeCpt: '627000', MtDeb: deb, MtCred: cred, DtEch: '1899-12-30T00:00:00' })
const lecture = (o: object = {}) => lectureSchema.parse({ dossier: 'Ets Malterre', attendu: 3, lignes: [ligne(1, 0.1, 0), ligne(2, 0.2, 0), ligne(3, 0, 0.3)], ...o })

describe('refusLecture', () => {
  it('accepts a complete, balanced reading, and empties Sage’s empty dates', () => {
    expect(refusLecture(lecture())).toBeNull()
    expect(lecture().lignes[0]).toMatchObject({ DtEc: '2026-07-03', DtEch: null })
  })
  it('refuses any folder that is not listed', () => {
    for (const dossier of ['LIVA Holding', 'Autre', 'constructor']) expect(refusLecture(lecture({ dossier }))?.statut).toBe(403)
  })
  it('refuses a reading cut short, doubled or unbalanced', () => {
    expect(refusLecture(lecture({ attendu: 4 }))?.statut).toBe(422)
    expect(refusLecture(lecture({ lignes: [ligne(1, 1, 0), ligne(1, 0, 1), ligne(2, 0, 0)] }))?.statut).toBe(422)
    expect(refusLecture(lecture({ lignes: [ligne(1, 1, 0), ligne(2, 0, 0), ligne(3, 0, 0)] }))?.statut).toBe(422)
  })
})
