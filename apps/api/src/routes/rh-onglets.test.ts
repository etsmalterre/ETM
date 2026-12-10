// The tabs of an employee's fiche are a security boundary (lib/console-droits.ts,
// 2026-12-10): a hidden tab's routes answer 404. The store and the rights are
// stubbed; the router and its guards are the real ones.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import express from 'express'
import request from 'supertest'
import type { OngletEmploye } from '../lib/console-droits.js'

const etat = vi.hoisted(() => ({ masques: new Set<string>() }))

vi.mock('../lib/rh-acces.js', async (importActual) => {
  const actual = await importActual<typeof import('../lib/rh-acces.js')>()
  return {
    ...actual,
    requireRh: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.personneRh = { cle: 'u-test', label: 'Test' }
      req.rhOuvre = () => true
      req.rhOnglet = (s, o) => !etat.masques.has(`${s}:${o}`)
      next()
    },
  }
})

vi.mock('../lib/rh-store.js', async (importActual) => {
  const actual = await importActual<typeof import('../lib/rh-store.js')>()
  const doc = (id: number, categorie: 'contrat' | 'autre', arret: number | null) => ({
    id, libelle: `d${id}`, nomFichier: `d${id}.pdf`, typeMime: 'application/pdf', taille: 1, sha256: '', ajouteLe: '', ajoutePar: '',
    categorie, arret: arret ? { id: arret, dateDebut: '2026-01-01', dateFin: '2026-01-02' } : null,
  })
  const docs = [doc(1, 'contrat', null), doc(2, 'autre', null), doc(3, 'autre', 9)]
  return {
    ...actual,
    societeEmploye: vi.fn(async (id: number) => (id === 7 ? 'trm' : null)),
    lireEmploye: vi.fn(async (id: number) => (id === 7 ? { id: 7, societe: 'trm' } : null)),
    listerDocuments: vi.fn(async () => docs),
    rangementDocument: vi.fn(async (_id: number, did: number) => {
      const d = docs.find((x) => x.id === did)
      return d ? { categorie: d.categorie, arret: d.arret?.id ?? null } : null
    }),
    lireDocument: vi.fn(async () => ({ nomFichier: 'd.pdf', typeMime: 'application/pdf', contenu: Buffer.from('%PDF') })),
    journaliser: vi.fn(async () => {}),
    listerEvenements: vi.fn(async () => []),
    listerArrets: vi.fn(async () => []),
  }
})

const { rhRouter } = await import('./rh.js')
const app = express()
app.use(express.json())
app.use('/rh', rhRouter)

const masquer = (...o: OngletEmploye[]) => { etat.masques = new Set(o.map((x) => `trm:${x}`)) }

describe('les routes derrière un onglet masqué', () => {
  beforeEach(() => masquer())

  it('answers 404 for the Suivi and the Arrêts when their tab is hidden', async () => {
    expect((await request(app).get('/rh/employes/7/evenements')).status).toBe(200)
    masquer('suivi')
    expect((await request(app).get('/rh/employes/7/evenements')).status).toBe(404)
    expect((await request(app).get('/rh/employes/7/evenements/export.pdf')).status).toBe(404)
    expect((await request(app).get('/rh/employes/7/arrets')).status).toBe(200)
    masquer('arrets')
    expect((await request(app).get('/rh/employes/7/arrets')).status).toBe(404)
  })

  it('answers 404 for the fiche’s Entretiens when its tab is hidden', async () => {
    masquer('entretiens')
    expect((await request(app).get('/rh/employes/7/entretiens')).status).toBe(404)
  })

  it('lists and serves the documents of the tabs open only', async () => {
    masquer('contrat')
    const liste = await request(app).get('/rh/employes/7/documents')
    expect(liste.status).toBe(200)
    expect(liste.body.map((d: { id: number }) => d.id)).toEqual([2, 3])
    expect((await request(app).get('/rh/employes/7/documents/1')).status).toBe(404)
    expect((await request(app).put('/rh/employes/7/documents/1').send({ libelle: 'x' })).status).toBe(404)
    expect((await request(app).delete('/rh/employes/7/documents/1')).status).toBe(404)
    expect((await request(app).get('/rh/employes/7/documents/2')).status).toBe(200)

    // Documents hidden: the contracts still listed, an avis still read from its arrêt.
    masquer('documents')
    expect((await request(app).get('/rh/employes/7/documents')).body.map((d: { id: number }) => d.id)).toEqual([1, 3])
    expect((await request(app).get('/rh/employes/7/documents/2')).status).toBe(404)
    expect((await request(app).get('/rh/employes/7/documents/3')).status).toBe(200)
    expect((await request(app).post('/rh/employes/7/documents').attach('fichier', Buffer.from('x'), 'x.pdf')).status).toBe(404)

    masquer('contrat', 'documents')
    expect((await request(app).get('/rh/employes/7/documents')).status).toBe(404)
  })
})
