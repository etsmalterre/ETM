import { describe, expect, it } from 'vitest'
import { lireDefauts } from './bonification'

// Same cases as apps/api/src/lib/bonification.test.ts: the mirror must agree.
describe('lireDefauts (mirror of the API)', () => {
  it.each([
    ['1FC, aiguille/5m, 6 taches, 3 salissures', 11, 6],
    ['2 trous, 1aiguille/2m, 4 taches', 7, 2.6],
    ['5 trous, 2 fausses coutures, tirelles', 7, 0.7],
    ['barre/30cm; 2 trous', 3, 0.5],
    ['1 maille coulée/5cm', 1, 0.1],
    ['12 trous, 1maille/2,5m', 13, 3.7],
    ['74,9', 0, 0],
    ['Défauts de tricotage, +20trous', 20, 2],
    ['2J 4V 5R', 11, 1.1],
    ['2e choix 3V 4R', 7, 0.7],
    ['3*2m mal uni', 3, 6],
    ['1 salissures, 5 TB, 2*3m mal uni', 8, 6.6],
    ['cassure/10 premiers m', 1, 10],
    ['2 taches, cassure 3*2m', 5, 6.2],
    ['2 taches, barrures blanches/2m*2', 4, 4.2],
    ['2 aig sur 1m50', 2, 3],
    ['', 0, 0],
  ])('« %s »', (obs, nb, ml) => {
    expect(lireDefauts(obs)).toEqual({ nbDefauts: nb, bonificationMl: ml })
  })
})
