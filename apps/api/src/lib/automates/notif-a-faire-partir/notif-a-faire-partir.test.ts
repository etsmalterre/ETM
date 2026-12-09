import { describe, expect, it } from 'vitest'
import { familleDe, messageDe, regrouper, sujetDe, type DocNotifie } from './notif-a-faire-partir.js'
import { abonnementPerdu, clesVapid } from '../../web-push.js'
import { typesRetenus } from '../../../routes/push.js'

const avis = (id: number, destinataire = 'Gant Maille', commande_numero: number | null = null): DocNotifie =>
  ({ type: 'avis', id, destinataire, commande_numero })
const divers = (id: number, destinataire = 'Gant Maille'): DocNotifie => ({ type: 'avis_divers', id, destinataire, commande_numero: null })
const bon = (id: number, destinataire = 'Teinturerie X'): DocNotifie => ({ type: 'bon_transfert', id, destinataire, commande_numero: null })

describe('notif-a-faire-partir', () => {
  it('names the tab and the subject', () => {
    expect(familleDe('avis')).toBe('expeditions')
    expect(familleDe('avis_divers')).toBe('expeditions')
    expect(familleDe('bon_transfert')).toBe('transferts')
    expect(sujetDe(avis(12561))).toBe('avis:12561')
  })

  it('groups by tab and destinataire, with the ones already notified today', () => {
    const g = regrouper([avis(3), avis(5, 'Autre'), bon(9)], [avis(1), avis(7, 'Sans nouveau')])
    expect(g).toHaveLength(3)
    expect(g[0]).toMatchObject({ famille: 'expeditions', destinataire: 'Gant Maille' })
    expect(g[0].docs.map((d) => d.id)).toEqual([1, 3])
    expect(g.find((x) => x.destinataire === 'Sans nouveau')).toBeUndefined()
  })

  it('an avis and a bon to the same name never share a notification', () => {
    const g = regrouper([avis(1, 'X'), bon(2, 'X')], [])
    expect(g.map((x) => x.famille).sort()).toEqual(['expeditions', 'transferts'])
    expect(new Set(g.map((x) => messageDe(x).tag)).size).toBe(2)
  })

  it('says one avis, with its order', () => {
    const m = messageDe(regrouper([avis(12561, 'Gant Maille', 4512)], [])[0])
    expect(m.titre).toBe('Nouvel avis pour Gant Maille')
    expect(m.corps).toBe('Avis N° 12561 (commande 4512)\nÀ faire partir › Expéditions')
    expect(m.url).toBe('/a-faire-partir/expeditions')
    expect(m.tag).toBe('a-faire-partir:expeditions:Gant Maille')
  })

  it('counts several, avis and avis divers together', () => {
    const m = messageDe(regrouper([avis(12562), divers(803)], [avis(12561)])[0])
    expect(m.titre).toBe('3 nouveaux avis pour Gant Maille')
    expect(m.corps).toBe('Avis N° 12561, 12562 · Avis divers N° 803\nÀ faire partir › Expéditions')
  })

  it('says bons for the transfers', () => {
    expect(messageDe(regrouper([bon(451)], [])[0]).titre).toBe('Nouveau bon pour Teinturerie X')
    const m = messageDe(regrouper([bon(451), bon(452)], [])[0])
    expect(m.titre).toBe('2 nouveaux bons pour Teinturerie X')
    expect(m.corps).toBe('Bon N° 451, 452\nÀ faire partir › Transferts')
    expect(m.url).toBe('/a-faire-partir/transferts')
  })

  it('never prints an em dash', () => {
    const m = messageDe(regrouper([divers(1, '')], [])[0])
    expect(m.titre).toBe('Nouvel avis divers')
    expect(`${m.titre}${m.corps}`).not.toContain('—')
  })
})

describe('web-push', () => {
  it('reads the keys from the env, none without both', () => {
    expect(clesVapid({})).toBeNull()
    expect(clesVapid({ WEB_PUSH_PUBLIC_KEY: 'a' })).toBeNull()
    expect(clesVapid({ WEB_PUSH_PUBLIC_KEY: ' a ', WEB_PUSH_PRIVATE_KEY: 'b' })).toEqual({ publique: 'a', privee: 'b', sujet: 'https://www.etsmalterre.com' })
  })

  it('drops a subscription on 404 and 410 only', () => {
    expect(abonnementPerdu(410)).toBe(true)
    expect(abonnementPerdu(404)).toBe(true)
    expect(abonnementPerdu(429)).toBe(false)
    expect(abonnementPerdu(undefined)).toBe(false)
  })

  it('keeps the kinds asked that the person may receive', () => {
    const permis = [{ cle: 'a', titre: '', description: '' }, { cle: 'b', titre: '', description: '' }]
    expect(typesRetenus(['b', 'z'], permis)).toEqual(['b'])
    expect(typesRetenus([], permis)).toEqual([])
    expect(typesRetenus('a', permis)).toBeNull()
    expect(typesRetenus([1], permis)).toBeNull()
  })
})
