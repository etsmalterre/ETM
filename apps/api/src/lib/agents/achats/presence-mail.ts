// Tricobot ON a purchase mail he handled (Vincent 2026-12-21: what he does on a
// BL's mail since 2026-12-15, on every purchase mail too): calm beside the mail,
// he says what he took from it and what became of it.
//
// While he waits for the person's answer he says nothing here: his question comes
// over the mail by itself (the extension's overlay.ts, from the point).
//
// The words are made here, never in the extension (flux-ennoblisseur/presence-mail.ts).
// Pure.

import { point, signe, type PresenceMail } from '../flux-ennoblisseur/presence-mail.js'
import type { VuePointAchat } from './agent.js'

function lignes(v: VuePointAchat): string[] {
  const qui = signe(v.reponduPar, v.reponduLe)
  switch (v.etat) {
    case 'enregistre':
      return [point(v.phrase), v.seul ? 'Je l’ai noté seul dans ETM.' : `C’est noté dans ETM${qui ? `, validé ${qui}` : ''}.`]
    case 'corrige':
      return [`Ce que j’y avais lu était faux : je l’ai retiré d’ETM${qui ? `, corrigé ${qui}` : ''}.`]
    case 'refuse':
    case 'laisse':
      return [`Je n’ai rien enregistré dans ETM${qui ? `, décidé ${qui}` : ''}.`]
    case 'attente':
      return []
  }
}

/** Tricobot on ONE purchase mail, from its points as the extension shows them.
 *  Null without a point, or while one waits for its answer. */
export function presenceAchat(vues: readonly VuePointAchat[]): PresenceMail | null {
  if (vues.length === 0 || vues.some((v) => v.etat === 'attente')) return null
  const archive = vues.some((v) => v.archive)
  const gere = vues.some((v) => v.etat === 'enregistre')
  return {
    etat: 'fait', pourToi: false,
    titre: gere ? 'C’est bon, j’ai géré ce mail.' : 'J’ai laissé ce mail dans la boîte.',
    lignes: [...vues.flatMap(lignes), ...(archive ? ['J’ai archivé ce mail.'] : [])],
    consigne: null,
    lien: null,
    archive,
  }
}
