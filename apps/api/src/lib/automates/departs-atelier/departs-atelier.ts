// Tâche planifiée « Départs de l'atelier » (TRM, catalog.ts): a departure
// date typed in advance on a RH fiche takes the person out of the workshop on
// that day (Vincent 2026-12-10: « quand on archive un bonnetier, il faut qu'il
// sorte de toutes les applis »). A date already reached is applied by the save
// itself (routes/rh.ts); this pass catches the dates that arrive, every
// morning before the first shift. Rules: lib/rh-atelier.ts; writes:
// lib/rh-atelier-ecritures.ts.

import { appliquerAtelier, bonnetiersTenus, departsEnAttente } from '../../rh-atelier-ecritures.js'
import { journaliser, listerEmployes } from '../../rh-store.js'
import type { Issue } from '../catalog.js'

export const SLUG = 'departs-atelier'
export const VERSION = 1
export const VERSIONS = [
  {
    version: 1,
    date: '2026-12-10',
    note: 'Première version : chaque matin, archive le bonnetier et retire de la pointeuse les personnes dont la date de départ est arrivée.',
  },
] as const

export async function executer(mode: 'essai' | 'actif', resultat: Record<string, unknown>): Promise<Issue> {
  const partis = (await listerEmployes()).filter((e) => e.societe === 'trm' && e.archive && e.idbonnetier)
  const actifs = await departsEnAttente(partis.map((e) => ({ idbonnetier: e.idbonnetier! })))
  const aSortir = partis.filter((e) => actifs.has(e.idbonnetier!))
  resultat.aSortir = aSortir.map((e) => e.id)
  if (aSortir.length === 0) return { statut: 'inchange', resume: 'Aucun départ à appliquer.' }
  if (mode === 'essai') {
    return { statut: 'simule', resume: `${aSortir.length} départ(s) à appliquer, rien n’est écrit (essai).`, empreinte: aSortir.map((e) => e.id).join(',') }
  }
  const erreurs: string[] = []
  for (const e of aSortir) {
    try {
      const r = await appliquerAtelier({ ...e, dateEmbauche: e.dateEmbauche, dateDepart: e.dateDepart }, await bonnetiersTenus(e.id))
      if (r.changements.length > 0) await journaliser(`tache:${SLUG}`, 'atelier', `${e.id}:${r.changements.join(',')}`)
    } catch (err) {
      erreurs.push(`fiche ${e.id} : ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  resultat.erreurs = erreurs
  const faits = aSortir.length - erreurs.length
  return erreurs.length
    ? { statut: 'erreur', resume: `${faits} départ(s) appliqué(s), ${erreurs.length} en échec.` }
    : { statut: 'applique', resume: `${faits} départ(s) appliqué(s) : bonnetier archivé, retiré de la pointeuse.` }
}
