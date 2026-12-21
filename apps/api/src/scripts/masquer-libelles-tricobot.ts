// Hides in Gmail the agents' sorting labels (Vincent 2026-12-21), in every mailbox an
// agent labels: a person sees only the labels of the mails an agent acted on
// (libelles-tricobot.ts `libelleVisible`). Nothing is removed from any mail, and the
// setting is reversible (--montrer). Never touches a label outside « Tricobot ». Idempotent.
//
// Dry run by default (prints the plan); --write applies it. On the API host, after the
// API restart (the new API creates its labels with the right setting):
//
//   node --env-file=.env --import tsx src/scripts/masquer-libelles-tricobot.ts [--montrer] [--write]
import { listerLibellesUtilisateur, reglerVisibiliteLibelle } from '../lib/gmail-reader.js'
import { ACHATS_SLUG } from '../lib/agents/achats/constantes.js'
import { libelleVisible } from '../lib/agents/libelles-tricobot.js'
import { LIBELLE_RACINE } from '../lib/agents/triage/categories.js'
import { TRIAGES } from '../lib/agents/triage/constantes.js'

const ecrire = process.argv.includes('--write')
const montrer = process.argv.includes('--montrer')

console.log(ecrire ? 'Mode --write : les libellés sont réglés.' : 'Essai (rien n’est écrit) ; --write pour appliquer.')
let erreurs = 0
for (const t of TRIAGES) {
  const siens = (await listerLibellesUtilisateur(t.boite)).filter((l) => l.nom === LIBELLE_RACINE || l.nom.startsWith(`${LIBELLE_RACINE}/`))
  console.log(`\n${t.boite} : ${siens.length} libellé(s) Tricobot`)
  for (const l of siens.sort((a, b) => a.nom.localeCompare(b.nom, 'fr'))) {
    const voulu = montrer || libelleVisible(l.nom, t.cibles.includes(ACHATS_SLUG))
    const quoi = `${voulu ? 'visible' : 'masqué '}  « ${l.nom} »`
    if (l.visible === voulu) { console.log(`  ${quoi} : déjà réglé`); continue }
    if (!ecrire) { console.log(`  ${quoi} : à régler`); continue }
    try {
      await reglerVisibiliteLibelle(t.boite, l.id, voulu)
      console.log(`  ${quoi} : fait`)
    } catch (err) {
      erreurs++
      console.error(`  ${quoi} : ÉCHEC ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
if (erreurs) {
  console.error(`\n${erreurs} échec(s) : relancer le script (il reprend où il en est).`)
  process.exitCode = 1
}
