// Moves the agents' Gmail labels from « ETM/… » to « Tricobot/… » (Vincent
// 2026-12-13) in every mailbox an agent labels: each Triage's (TRIAGES) and
// the BL Ennoblisseur's. A label is renamed in place (labels.patch: same id,
// every mail keeps it); when its new name already exists (created by the new
// API since its restart) its mails are moved to that label and the old one is
// deleted. Never touches a label outside « ETM » / « ETM/… ». Idempotent.
//
// Dry run by default (prints the plan); --write applies it. On the API host,
// right after the API restart, then once more a few minutes later:
//
//   node --env-file=.env --import tsx src/scripts/renommer-libelles-tricobot.ts [--write]
import { deplacerMessagesLibelle, listerLibellesUtilisateur, renommerLibelle, supprimerLibelle } from '../lib/gmail-reader.js'
import { planifierLibelles } from '../lib/agents/libelles-tricobot.js'
import { TRIAGES } from '../lib/agents/triage/constantes.js'
import { BL_ENNOBLISSEUR_BOITE } from '../lib/agents/bl-ennoblisseur.js'
import { closeMpsPg } from '../lib/mps-pg.js'

const ecrire = process.argv.includes('--write')
const boites = [...new Set([...TRIAGES.map((t) => t.boite), BL_ENNOBLISSEUR_BOITE].map((b) => b.toLowerCase()))]

console.log(ecrire ? 'Mode --write : les libellés sont modifiés.' : 'Essai (rien n’est écrit) ; --write pour appliquer.')
let erreurs = 0
for (const boite of boites) {
  const plan = planifierLibelles(await listerLibellesUtilisateur(boite))
  console.log(`\n${boite} : ${plan.length ? `${plan.length} libellé(s)` : 'rien à faire'}`)
  for (const a of plan) {
    const quoi = a.op === 'renommer' ? `renommer  « ${a.de} » -> « ${a.vers} »` : `fusionner « ${a.de} » -> « ${a.vers} » (existe déjà)`
    if (!ecrire) { console.log(`  ${quoi}`); continue }
    try {
      if (a.op === 'renommer') {
        await renommerLibelle(boite, a.id, a.vers)
        console.log(`  ${quoi} : fait`)
      } else {
        const n = await deplacerMessagesLibelle(boite, a.id, a.versId)
        await supprimerLibelle(boite, a.id)
        console.log(`  ${quoi} : ${n} mail(s) déplacé(s), ancien libellé supprimé`)
      }
    } catch (err) {
      erreurs++
      console.error(`  ${quoi} : ÉCHEC ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
await closeMpsPg()
if (erreurs) {
  console.error(`\n${erreurs} échec(s) : relancer le script (il reprend où il en est).`)
  process.exitCode = 1
}
