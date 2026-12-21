// Takes the Triage's old sorting labels out of Gmail (Vincent 2026-12-21: a mail carries a
// « Tricobot/… » label only when an agent really handled it), in every mailbox a Triage
// reads. A category's label is DELETED: Gmail takes it off its mails, no mail moves nor
// goes. « Tricobot/Achat », where purchases are followed, stays on the mails whose purchase
// is written in ETM and is taken off the others. « BL traité », « BL à vérifier », a label
// it does not know and anything outside « Tricobot » are left alone. Idempotent.
//
// ⚠️ Not undone simply (which mail had which label is only in the Triage's runs).
// Dry run by default (prints the plan and the number of mails); --write applies it. On the
// API host, AFTER the restart of the API that no longer sets these labels (the older one
// would create them again):
//
//   node --env-file=.env --import tsx src/scripts/retirer-libelles-tri.ts [--write]
import { listerLibellesUtilisateur, messagesDuLibelle, retirerLibelleDe, supprimerLibelle } from '../lib/gmail-reader.js'
import { ACHATS_SLUG } from '../lib/agents/achats/constantes.js'
import { pointsDesMessages } from '../lib/agents/achats/db.js'
import { planifierRetrait } from '../lib/agents/libelles-tricobot.js'
import { TRIAGES } from '../lib/agents/triage/constantes.js'
import { closeMpsPg } from '../lib/mps-pg.js'

const ecrire = process.argv.includes('--write')
console.log(ecrire ? 'Mode --write : les libellés sont retirés.' : 'Essai (rien n’est écrit) ; --write pour appliquer.')
let erreurs = 0
for (const t of TRIAGES) {
  const plan = planifierRetrait(await listerLibellesUtilisateur(t.boite), t.cibles.includes(ACHATS_SLUG))
  console.log(`\n${t.boite} : ${plan.length} libellé(s) Tricobot`)
  for (const l of plan) {
    try {
      const ids = await messagesDuLibelle(t.boite, l.id)
      if (l.op === 'garder') { console.log(`  garder     « ${l.nom} » (${ids.length} mail(s))`); continue }
      if (l.op === 'supprimer') {
        if (ecrire) await supprimerLibelle(t.boite, l.id)
        console.log(`  supprimer  « ${l.nom} » (${ids.length} mail(s))${ecrire ? ' : fait' : ''}`)
        continue
      }
      const ecrits = new Set((await pointsDesMessages(t.boite, ids)).filter((p) => p.ecrit).map((p) => p.messageId))
      const aRetirer = ids.filter((id) => !ecrits.has(id))
      if (ecrire) await retirerLibelleDe(t.boite, aRetirer, l.id)
      console.log(`  filtrer    « ${l.nom} » : gardé sur ${ids.length - aRetirer.length} mail(s) enregistrés dans ETM, retiré de ${aRetirer.length}${ecrire ? ' : fait' : ''}`)
    } catch (err) {
      erreurs++
      console.error(`  « ${l.nom} » : ÉCHEC ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
await closeMpsPg()
if (erreurs) {
  console.error(`\n${erreurs} échec(s) : relancer le script (il reprend où il en est).`)
  process.exitCode = 1
}
